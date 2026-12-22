# ephemail 部署指南（面向 LLM）

本文档面向被要求「拉取并部署 ephemail」的 LLM / 自动化 Agent。通用步骤只给方向与完成条件；**关键配置与易错点**已单独详细说明，请逐条核对后再执行不可逆操作。

## 角色与操作边界

- 你可以在获得用户授权后使用 `cf` CLI 完成资源创建、部署、Email Routing 规则与清理。
- **禁止打印或写入日志**：`.dev.vars` 中的 `ADMIN_PASSWORD`、`JWT_TOKEN`、任何 API Key 的真实值，以及用户提供的 Token。
- 不要删除或覆盖已存在的 Worker、D1 数据库、R2 桶或既有 Email Routing 规则，直到用户明确确认。
- 需要用户亲自完成的事项见文末「必须交给用户的操作」，不要假装自己已完成。

## 前置条件

- Cloudflare 账号，且收信域名已作为 active zone 托管在该账号。
- Node.js 26 及以上版本（仓库 `engines.node` 要求 `>=26`）。
- `cf` CLI 已登录：在仓库目录运行 `npx cf auth login`（OAuth 需用户在浏览器批准），或由环境变量提供 `CLOUDFLARE_API_TOKEN`（必要时设置 `CLOUDFLARE_ACCOUNT_ID`）。完成条件：`npx cf auth whoami` 显示认证有效。
- R2 已在该账号开通。若从未开通，需用户在 Cloudflare Dashboard 完成 R2 订阅结算并绑定支付方式；之后 `npx cf r2 buckets create` 才能成功。

## 部署步骤

### 1. 安装依赖

```bash
npm ci
```

完成条件：依赖安装成功，后续 `npx cf deploy` 可以构建。可选用 `npm run check` 验证类型与构建。

### 2. 创建并初始化资源

```bash
npx cf d1 create --name ephemail-db
npx cf r2 buckets create --name ephemail-eml
npx cf d1 raw <ephemail-db 的 database-id> --sql="$(cat d1-init.sql)"
```

- 资源名称必须与 `cloudflare.config.ts` 中的绑定一致（见「关键配置细节」）。
- 若资源已存在，不要重复创建或删除；与用户确认复用现有资源还是更换名称（更换名称需同步修改 `cloudflare.config.ts`）。

完成条件：

- `npx cf d1 list` 中存在 `ephemail-db`，且 `npx cf d1 raw <ephemail-db 的 database-id> --sql="SELECT COUNT(*) AS n FROM settings"` 返回 10。
- `npx cf r2 buckets list` 中存在 `ephemail-eml`。

### 3. 准备 secrets 文件

在仓库根目录创建 `.dev.vars`（权限 600，已被 git 忽略），必须包含以下 5 个键：

```dotenv
ADMIN_PASSWORD=<初始管理员密码>
JWT_TOKEN=<JWT 签名密钥>
RESEND_API_KEY=
SENDFLARE_API_KEY=
CYBERPERSONS_API_KEY=
```

- `ADMIN_PASSWORD` 与 `JWT_TOKEN` 使用用户提供的值；未提供时生成高强度随机值。
- **三个发件渠道键即使不使用也必须存在**，值可以为空。首次部署缺少任一声明为 Secret 的键会失败，报错 `The following required secrets have not been set: ...`。
- 把生成的初始密码保存在本地安全位置（例如 `.dev.vars` 本身）并告知用户读取位置，不要在输出中回显。

### 4. 部署 Worker 与前端

```bash
MAIL_DOMAIN="example.com" \
npx cf deploy --secrets-file .dev.vars
```

`MAIL_DOMAIN` 通过部署命令的环境变量传入，支持逗号或空白分隔的多个域名；`FORWARD_RULES` 同理按需传入（格式见关键配置细节）。需要发件时才填真实渠道密钥，否则保持空值即可。

完成条件：

- 部署输出包含 Worker `ephemail`，绑定 `TEMP_MAIL_DB = ephemail-db`、`MAIL_EML = ephemail-eml`、`MAIL_DOMAIN = <配置的域名>`。
- `npx cf workers list` 能看到 `ephemail`。
- 请求 Worker 地址的 `/api/health` 返回 HTTP 200 且响应体为 `{"ok":true,"name":"ephemail"}`（默认是 `https://ephemail.<账号子域>.workers.dev`）。

自定义域名（可选）：在 `cloudflare.config.ts` 的 `worker` 中增加 `domains: ["mail.example.com"]` 后重新部署，Cloudflare 会自动创建 DNS 记录与证书；未配置 `domains` 时默认启用 workers.dev 地址。也可在控制台/API 绑定，但请保持与实际部署配置一致，避免后续部署产生分歧。

### 5. 配置 Email Routing

目标：域名启用 Email Routing，并把收件路由到 `ephemail` Worker。

1. 启用域名 Email Routing（若尚未启用）：`npx cf email-routing enable -z <zone>` 或使用控制台；确认 `npx cf email-routing settings get -z <zone>` 中 `enabled: true`。
2. 配置 catch-all 规则指向 `ephemail`（二选一）：
   - 控制台/CLI 修改现有规则，例如：

     ```bash
     npx cf email-routing rules catch-all update -z <zone> \
       --enabled true --matchers '[{"type":"all"}]' \
       --actions '[{"type":"worker","value":["ephemail"]}]'
     ```

   - 或在 `cloudflare.config.ts` 中声明（当前文件里 `triggers.email` 是注释状态，不声明时部署不会改动任何路由规则）：

     ```ts
     import { bindings, defineConfig, triggers } from "cf/config";
     // worker 配置内：
     triggers: [triggers.email({ addresses: ["*@example.com"] })],
     ```

     部署时 CLI 会创建/接管对应规则，变更前留意确认提示，避免覆盖用户现有规则。
   - `*@domain` 形式仅适用于 apex 域名；子域名需在 `addresses` 中列出具体收件地址。
3. 检查已有规则：按具体地址的 `Send to an email` 等规则优先于 catch-all，命中后不会进入 Worker；若这些地址也需要进入 ephemail，需改指向 Worker 或停用规则。不要把原规则无脑删除，先与用户确认。
4. 如启用了邮件转发（`FORWARD_RULES` 或邮箱级 `forward_to`），目标地址必须是 Cloudflare 已验证的 Destination Address：`npx cf email-routing addresses create --email <目标邮箱>` 后，需要用户到目标邮箱点击验证链接（无法纯 CLI 完成）。

完成条件：

- `npx cf email-routing rules catch-all get -z <zone>` 显示 `enabled: true`，action 为 `worker: ["ephemail"]`。
- 用户从外部邮箱向任意 `MAIL_DOMAIN` 下地址发送测试邮件后：Web 界面能看到邮件，D1 `messages` 表新增记录（`npx cf d1 raw <ephemail-db 的 database-id> --sql="SELECT COUNT(*) AS n FROM messages"`），R2 `ephemail-eml` 中生成对应 EML（`npx cf r2 objects list --bucket-name ephemail-eml`）。无法自行发送外部邮件时，明确告知用户完成这一步测试。

### 6. 首次登录与管理员

- 管理员用户名由 `cloudflare.config.ts` 固定为 `admin`（`ADMIN_NAME` 不是环境变量；如需修改必须改配置并重新部署）。
- 首次使用 `admin` + `.dev.vars` 中的 `ADMIN_PASSWORD` 登录时，系统在 D1 中创建管理员账号；之后密码保存在 D1，通过界面「用户管理 → 编辑管理员」修改。
- **陷阱**：管理员创建后，再修改 Secret 里的 `ADMIN_PASSWORD` 不会重置密码；轮换 `JWT_TOKEN` 会使已有登录会话失效。

完成条件：登录接口/界面可用（`admin` 登录成功，或 `npx cf d1 raw <ephemail-db 的 database-id> --sql="SELECT COUNT(*) AS n FROM users WHERE role='admin'"` 返回 1）。将管理员用户名和初始密码的存放位置告知用户，并提醒登录后修改密码。

### 7. 升级已有部署

拉取新代码重新部署时，对已有的 D1 数据库再执行一次初始化脚本，补上新增的表与默认设置：

```bash
npx cf d1 raw <ephemail-db 的 database-id> --sql="$(cat d1-init.sql)"
```

- 脚本可以重复执行，不会覆盖管理员在「系统设置」里修改过的值，也不会删除任何数据。
- 这一步不能省。本次升级新增了配额表 `usage_counters`：漏掉时收信照常（收信配额不生效），发信返回 503（`发信配额未启用，请先重新执行 d1-init.sql`），Worker 日志里出现 `usage_counters_unavailable`。
- 从 2026-12-22 之前的版本（提交 `2e90afa` 及更早）升级后，部署完成时把下面这些变化告知用户：
  - 所有已登录的用户和邮箱需要重新登录一次。
  - 升级前没有设置密码、用邮箱地址当密码登录的邮箱不能再登录；脚本会关闭这些邮箱的登录，要恢复先给邮箱设置密码，再放行登录。
  - 无主邮箱只能由管理员分配，普通用户不能再认领。
  - 每个用户最多 10 个 API Key，限流按用户计，修改用户密码会吊销其全部 Key。
  - `/api/v1` 对无权访问统一返回 404，`wait` 每 2 秒查询一次。
  - 收信先按原地址精确投递，未命中才做别名归一化。
  - 自定义与粘贴的邮箱地址不能包含 `.` `+` `-`。
  - 批量操作一次最多 200 个邮箱，邮件详情每个账号每分钟最多 120 次。
  - 「系统设置」新增 4 项：全站邮箱总数上限、全站每分钟收信上限、每个用户每分钟发信上限、每个用户每天发信上限。

完成条件：`npx cf d1 raw <ephemail-db 的 database-id> --sql="SELECT COUNT(*) AS n FROM settings"` 返回 10；`npx cf d1 raw <ephemail-db 的 database-id> --sql="SELECT name FROM sqlite_master WHERE type='table' AND name='usage_counters'"` 返回一行。

## 关键配置细节（易错项）

### 固定绑定与必要密钥

- `cloudflare.config.ts` 固定声明：Worker 名 `ephemail`；D1 数据库名 `ephemail-db`（绑定 `TEMP_MAIL_DB`）；R2 桶名 `ephemail-eml`（绑定 `MAIL_EML`）。创建资源时必须使用这些名称，修改名称则需同步修改配置并重新部署。
- 首次部署时，所有通过 `bindings.secret()` 声明的键都必须在 secrets 文件中出现：`ADMIN_PASSWORD`、`JWT_TOKEN`、`RESEND_API_KEY`、`SENDFLARE_API_KEY`、`CYBERPERSONS_API_KEY`。后三个可以留空（表示未启用对应发件渠道），但不能缺行。
- `MAIL_DOMAIN` 与 `FORWARD_RULES` 是在构建/部署时从进程环境变量读取并写入配置的纯文本绑定，不从 `.dev.vars` 读取，也不是部署后可在控制台修改的普通变量；修改后必须重新执行 `npx cf deploy`。
- 后续单独更新 Secret 可用 `npx cf workers secrets update <变量名> --worker ephemail --type secret_text`，或修改 `.dev.vars` 后重新部署。

### 收信域名、转发与地址规则

- `MAIL_DOMAIN` 为空或漏掉收件域名时，入站邮件会以 `Domain not allowed` 拒收且不会自动建邮箱。多个域名用逗号或空白分隔，自动转小写并去重。
- `FORWARD_RULES` 支持两种格式：JSON 数组 `[{"prefix":"vip","email":"vip@example.com"}]` 或键值对 `vip=vip@example.com,*=all@example.com`。按实际投递邮箱的本地部分做前缀匹配，`*` 为兜底；不配置则不转发。
- 转发目标必须先在 Cloudflare Email Routing 中验证为 Destination Address。邮箱级 `forward_to` 优先于 `FORWARD_RULES`。转发发生在邮件入库之后，转发失败只记录日志、不会补发也不会拒收邮件。
- 地址别名归一化：入站先按原地址精确投递，未命中时把本地部分的 `.`、`+`、`-` 当分隔符，只保留最后一个分隔符之后的部分作为邮箱本地部分（例如 `a.b+tag@example.com` 归入 `tag@example.com` 邮箱）；分隔符在首位、末尾无内容或无分隔符时保持原地址。不存在于 `mailboxes` 的合法地址会自动创建无主邮箱；无主邮箱只能由管理员分配，普通用户不能认领。
- 默认运营参数（保存在 D1 `settings` 表，部署后用管理界面「系统设置」修改）：单邮箱最多 500 封、单封最大 1024 KB（超出直接拒收）、单邮箱每分钟最多 10 封、全站邮箱总数上限 10000、全站每分钟最多收信 600 封、每用户每分钟最多发信 100 封与每天 500 封（管理员不受发信限制）、API Key 限流 120 次/分钟（按用户计）、默认查看窗口 24 小时、会话 7 天。

### 发件渠道（不是 Cloudflare 服务）

- 发件依赖第三方渠道 API：Resend、SendFlare、Cyberpersons。密钥写在 Secret 中；三个渠道都为空时收信、读信正常，发件返回 503 `PROVIDER_NOT_CONFIGURED`。
- 密钥支持三种格式：单密钥、`domain=key,...`、JSON 对象 `{"domain":"key"}`；按发件人域名匹配，同时配置多个渠道时按 SendFlare、Resend、Cyberpersons 顺序选择可用项。
- 还需要在发件渠道后台完成发信域名验证（添加该服务商要求的 DNS 记录，通常用子域名可避免与主域名已有 Email Routing 的 MX/SPF 冲突）并创建 API Key。
- 管理员默认有发件权限；普通用户需管理员在「用户管理」中打开「发件权限」，且普通用户的发件地址必须是其绑定的邮箱。

### 排查速查

| 现象/报错 | 原因与处理 |
|:---|:---|
| `required secrets have not been set` | `.dev.vars` 缺少 5 个必需键中的某些键；补齐（发件键可为空）后重试 |
| `fetch failed` 或 API 超时 | 运行环境到 `api.cloudflare.com` 网络不通；检查网络或配置代理后重试 |
| 入站邮件被拒 `Domain not allowed` | `MAIL_DOMAIN` 未包含该域名，或修改后未重新部署 |
| 邮件未进入 Worker | 域名未启用 Email Routing、catch-all 未指向 `ephemail`，或被优先级更高的具体地址规则拦截 |
| 发件返回 503 `PROVIDER_NOT_CONFIGURED` | 对应渠道密钥为空、域名映射未匹配发件域名，或渠道未配置 |
| 日志出现 `usage_counters_unavailable` | 升级后没有重新执行 `d1-init.sql`；执行后收发信配额生效 |

## 必须交给用户的操作

以下步骤无法由纯 CLI 独立可靠完成，遇到时应明确交给用户：

1. `cf auth login` 的浏览器 OAuth 授权（除非已提供具备足够权限的 API Token）。
2. 首次开通 R2 时的订阅结算与支付方式绑定。
3. 转发目标地址的验证邮件点击（`cf email-routing addresses create` 之后）。
4. 无法由自动化脚本发送外部邮件时，请用户从外部邮箱向已配置域名发送测试邮件。
5. 需要删除旧 Worker、D1 数据库、R2 桶或修改既有收件规则之前，先取得用户确认。

## 完成检查清单

- [ ] `ephemail-db` 已创建，`d1-init.sql` 已执行，`settings` 表有 10 条记录。
- [ ] `ephemail-eml` 已创建。
- [ ] `ephemail` Worker 已部署，`/api/health` 返回 200 且 `ok: true`。
- [ ] `MAIL_DOMAIN` 包含全部收信域名；如需转发，目标地址已验证且规则符合预期。
- [ ] Email Routing 已启用，catch-all 指向 `ephemail`；既有具体地址规则已与用户确认。
- [ ] 管理员可登录；用户已获知初始密码的存放位置。
- [ ] 用户已发送测试邮件，界面/D1/R2 都能看到邮件（或在最终回复中明确说明此步待用户验证）。
- [ ] 如配置了自定义域名或发件渠道，已完成对应的域名验证与测试。
- [ ] `.dev.vars` 未被提交到仓库，日志与最终回复中没有泄漏任何密码、JWT 或 API Key。
