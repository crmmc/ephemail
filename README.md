<div align="center">

# ephemail

**基于 Cloudflare Workers 的临时邮箱服务 | 多域名收信 · 邮箱管理 · 邮件发送 · 开放 API**

<div>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License"></a>
  <a href="https://github.com/crmmc/ephemail/actions/workflows/ci.yml"><img src="https://github.com/crmmc/ephemail/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers">
  <img src="https://img.shields.io/badge/Hono-5-E36002" alt="Hono">
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=083344" alt="React">
  <img src="https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Node.js-26%2B-5FA04E" alt="Node.js">
</div>

<br>

<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/crmmc/ephemail"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>

<br>

<img src="./doc/screenshots/main.png" width="760">

<sub>工作台 · 多邮箱切换 · 验证码提取 · 安全阅读</sub>

</div>

---

ephemail 是运行在 Cloudflare Workers 上的临时邮箱服务。项目通过 Cloudflare Email Routing 接收邮件，使用 D1 保存邮件元数据与业务数据、R2 保存原始 EML，前端基于 React 构建管理界面，为管理员、普通用户与单邮箱用户提供工作台、邮箱管理、用户管理、API 密钥、系统设置和开放 API。

## 特性亮点

| 特性 | 说明 |
|:---|:---|
| 多域名收信 | 通过 `MAIL_DOMAIN` 配置多个域名，各域名 catch-all 指向同一 Worker；不在列表中的收件域名直接拒收且不创建邮箱 |
| 别名归一化与自动建箱 | 入站先按原地址精确投递，未命中时把本地部分的 `.` `+` `-` 视为分隔符并取最后一个分隔符后的部分；不存在的地址自动创建无主邮箱，无主邮箱由管理员分配 |
| 安全阅读 | HTML 邮件在 `sandbox=""` iframe 中渲染，清洗危险标签与属性，阻断脚本与邮件自带 CSS，远程图片默认阻止、按需显示 |
| 验证码与预览 | 自动提取邮件验证码并在列表与阅读页高亮展示；列表展示发件人、主题、预览文本与相对时间 |
| 邮件转发 | 邮箱上单独设置的转发地址优先，其次按 `FORWARD_RULES` 前缀匹配，支持 `*` 兜底与 JSON / 键值对两种写法 |
| 邮箱生成 | 支持随机字符、随机人名、自定义、粘贴批量四种方式，支持长度与数量滑块、候选全选/反选/换一批；自定义用户名只可用小写字母、数字和下划线，粘贴的地址不能包含 `.` `+` `-` |
| 邮箱管理 | 搜索与多维筛选，批量放行/禁止登录、收藏、转发、绑定/解绑，行内编辑、改密、重置、置顶、删除；放行登录前必须先设置密码 |
| 发送邮件 | 支持 Resend、SendFlare、Cyberpersons 三渠道按发件域名自动路由，单发与批量发送并记录发件箱；Resend 支持查询、改期与取消 |
| 用户与权限 | 管理员 / 普通用户 / 单邮箱登录三种身份；发件权限按用户开关，邮箱配额与查看窗口，改密或禁用后旧会话立即失效，改密同时吊销 API 密钥；邮箱转移、解绑或删除用户会清除邮箱密码、关闭登录并取消转发 |
| 开放 API | `/api/v1` 使用 API Key（`Authorization: Bearer` 或 `X-API-Key`），支持域名查询、批量建箱、邮件列表/详情/等待新邮件；限流按用户计，名下 Key 共享 |
| 系统设置 | 收信数量、单封大小、收信频率、全站邮箱上限、全站收信频率、发信限流与日配额、API Key 限流、默认查看窗口与会话有效期保存在数据库，保存后即时生效 |

## 开放 API

使用「API 密钥」页面创建的密钥调用 `/api/v1` 接口（`Authorization: Bearer <key>` 或 `X-API-Key: <key>`）。支持域名查询、批量创建邮箱（认领无主邮箱仅限管理员的 Key）、增量拉取邮件与验证码、长轮询等待新邮件、读取邮件详情与原始 EML、删除邮件与邮箱。

完整认证方式、限流规则、错误码与公共数据结构，以及每个接口的请求参数、返回字段和请求/响应示例，见：[docs/api.md](./docs/api.md)。

## 界面展示

### 生成邮箱

<img src="./doc/screenshots/generate.png" width="800">

> 多域名选择 · 随机字符/随机人名/自定义/粘贴批量 · 长度与数量滑块 · 候选全选/反选/换一批

### 邮箱管理

<img src="./doc/screenshots/mailboxes.png" width="800">

> 搜索与多维筛选 · 所属用户 · 登录权限 · 转发地址 · 置顶/收藏 · 批量与行内操作

### 用户管理

<img src="./doc/screenshots/admin.png" width="800">

> 用户统计卡片 · 邮箱配额与发件权限 · 查看邮箱抽屉 · 创建/编辑/删除用户

### 系统设置

<img src="./doc/screenshots/settings.png" width="800">

> 收信限制 · API 与会话 · 发信限制 · 默认邮箱登录查看窗口 · 关于项目

## 安装

### 从源码运行

需要 [Node.js 26+](https://nodejs.org/)。

```bash
npm install
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars：至少填写 ADMIN_PASSWORD 与 JWT_TOKEN，按需填写发件渠道密钥
MAIL_DOMAIN=example.test npm run dev
```

首次使用时，在另一个终端初始化本地 D1 表结构（可重复执行）：

```bash
npx cf d1 raw "TEMP_MAIL_DB-ephemail" --local --sql="$(cat d1-init.sql)"
```

打开 `http://localhost:5173`，使用用户名 `admin` 与 `.dev.vars` 中的 `ADMIN_PASSWORD` 登录（首次登录自动创建管理员）。`MAIL_DOMAIN` 支持逗号或空白分隔多个域名；需要转发规则时可同时传入 `FORWARD_RULES`。单邮箱登录需要先在「邮箱管理」给邮箱设置密码，再放行登录。

本地模拟收信可向 `POST http://localhost:5173/cdn-cgi/local/email?from=<发件人>&to=<收件人>&format=json` 提交带 `Message-ID` 头的原始 EML（Miniflare 本地端点）。

### 开发命令

```bash
npm run dev           # 启动本地开发服务
npm run typecheck     # 生成 Worker 绑定类型 + TypeScript 类型检查
npm run lint          # oxlint 静态检查（--deny-warnings）
npm test              # 运行单元与集成测试
npm run test:coverage # 运行测试并校验核心逻辑行覆盖率（不低于 95%）
npm run typegen       # 仅生成 Worker 绑定类型到 .cloudflare/types
npm run check         # 类型生成 + 类型检查 + 构建校验（提交前跑这个）
npm run build         # 类型生成 + 构建产物
npm run deploy        # 构建并部署到 Cloudflare
```

`.cloudflare/` 是生成目录（已被 git 忽略），克隆后首次执行 `npm run check` 或 `npm run build` 会自动生成绑定类型。

## 配置

部署级配置通过 `cloudflare.config.ts`、环境变量与 Secret 提供；运营参数保存在 D1 `settings` 表，可在「系统设置」页面即时修改。

| 变量 | 类型 | 说明 |
|:---|:---|:---|
| `MAIL_DOMAIN` | 文本绑定（环境变量） | 收信域名列表，逗号或空白分隔，自动转小写并去重；未设置时为空 |
| `FORWARD_RULES` | 文本绑定（环境变量） | 转发规则，支持 JSON 数组 `[{"prefix":"vip","email":"vip@example.com"}]` 或 `prefix=email,...`；`*` 为兜底 |
| `ADMIN_NAME` | 文本绑定 | 管理员用户名，在 `cloudflare.config.ts` 中固定为 `admin` |
| `ADMIN_PASSWORD` | Secret | 首次创建管理员账号时使用的初始密码 |
| `JWT_TOKEN` | Secret | 会话 JWT 的 HS256 签名密钥 |
| `RESEND_API_KEY` | Secret | Resend 发件密钥 |
| `SENDFLARE_API_KEY` | Secret | SendFlare 发件密钥 |
| `CYBERPERSONS_API_KEY` | Secret | Cyberpersons 发件密钥 |

- 发件渠道密钥支持三种格式：单密钥、`domain=key,...`、JSON 对象 `{"domain":"key"}`。配置了多域名映射时优先按发件人域名匹配，单密钥对所有域名兜底；同时配置多个渠道时，按 SendFlare → Resend → Cyberpersons 的顺序选择。
- 本地开发时 Secret 写入 `.dev.vars`（已 git 忽略，模板见 `.dev.vars.example`）；纯文本绑定 `MAIL_DOMAIN` / `FORWARD_RULES` 通过环境变量传入，不从 `.dev.vars` 读取。

## 部署到 Cloudflare

项目使用 `cf` CLI（`cf` 1.x）与 `cloudflare.config.ts`，不使用 Wrangler 配置文件。部署前先执行 `npx cf auth login` 完成认证。若希望由 LLM 或自动化 Agent 按步骤部署，见 [docs/llm-deploy.md](./docs/llm-deploy.md)。

1. 创建与 `cloudflare.config.ts` 中绑定同名的 D1 数据库与 R2 存储桶：

```bash
npx cf d1 create --name ephemail-db
npx cf r2 buckets create --name ephemail-eml
```

2. 初始化远端 D1 表结构（把 `<database-id>` 替换为 `cf d1 create` 返回的数据库 ID）：

```bash
npx cf d1 raw <database-id> --sql="$(cat d1-init.sql)"
```

3. 按 `.dev.vars.example` 准备本地 `.dev.vars`（不要提交），填入 `ADMIN_PASSWORD`、`JWT_TOKEN` 与发件渠道密钥。五个键的行都要保留：不用的发件渠道留空，首次部署时缺少任何一个都会失败。

4. 部署 Worker 并上传 secrets；域名为逗号或空白分隔的列表：

```bash
MAIL_DOMAIN="example.com,mail.example.com" \
FORWARD_RULES="vip=vip@example.com,*=all@example.com" \
npx cf deploy --secrets-file .dev.vars
```

未设置 `FORWARD_RULES` 时不启用转发规则。后续更新单个 Secret 可使用 `npx cf workers secrets update <变量名> --worker ephemail --type secret_text`（或在 Cloudflare 控制台修改）。

5. 在 Cloudflare Email Routing 中为 `MAIL_DOMAIN` 中的每个域名开启邮件路由，并把 catch-all 规则指向 `ephemail` Worker。若使用 `cloudflare.config.ts` 注释中的 `triggers.email()`，按接入域名补充对应声明。

部署完成后访问 Worker 地址，使用用户名 `admin` 与 `ADMIN_PASSWORD` 首次登录，系统会自动创建管理员账号。

## 升级已有部署

拉取新代码并重新部署后，对已有的 D1 数据库再执行一次初始化脚本。脚本可以重复执行，不会覆盖你在「系统设置」里改过的值；新增的表和默认设置都靠这一步补上：

```bash
npx cf d1 raw <database-id> --sql="$(cat d1-init.sql)"
```

这一步不能省。本次升级新增了配额表：漏掉时收信照常（收信配额不生效），发信会返回 503（`发信配额未启用，请先重新执行 d1-init.sql`），Worker 日志里会出现 `usage_counters_unavailable`。

从 2026-12-22 之前的版本（提交 `2e90afa` 及更早）升级时，还有这些变化：

- 所有已登录的用户和邮箱需要重新登录一次。
- 升级前没有设置密码、用邮箱地址当密码登录的邮箱不能再登录。脚本会关闭这些邮箱的登录；要恢复，先给邮箱设置密码，再放行登录。
- 无主邮箱只能由管理员分配，普通用户不能再认领（包括通过开放 API）。
- 每个用户最多创建 10 个 API 密钥；限流按用户计，名下所有密钥共享；修改用户密码会吊销该用户的全部密钥。
- 开放 API 对无权访问的邮箱与邮件统一返回 404；`GET /api/v1/wait` 改为每 2 秒查询一次。
- 收信先按原地址精确投递，未命中时才做别名归一化；此前总是先归一化。
- 自定义与粘贴的邮箱地址不能再包含 `.` `+` `-`。
- 新增限制：批量操作一次最多 200 个邮箱；打开邮件详情每个账号每分钟最多 120 次。
- 「系统设置」新增 4 个设置项：全站邮箱总数上限、全站每分钟收信上限、每个用户每分钟发信上限、每个用户每天发信上限。

## 技术栈

| 组件 | 技术 |
|:---|:---|
| 运行时 | Cloudflare Workers（Email Routing `email()` + Workers Assets） |
| 存储 | Cloudflare D1（SQLite）+ R2（原始 EML） |
| 后端框架 | Hono 5 |
| 邮件处理 | postal-mime、Resend、SendFlare、Cyberpersons |
| 前端 | React 19 + React Router 8 + TanStack Query 5 + Vite 8 |
| 语言与工具 | TypeScript 7、Node.js 26 内置 `node:test` 与 `node:sqlite`、`cf` CLI |

## 项目边界

- 本项目不是 Cloudflare 或任何发件渠道的官方产品，与上述服务官方无任何关联。
- 不提供域名管理后台：收信域名仅由部署配置 `MAIL_DOMAIN` 决定，修改后需要重新部署；域名接入、DNS 与 Email Routing 需要自行在 Cloudflare 配置。
- 不包含访客模式、公开注册、附件预览等功能。
- 发件能力依赖第三方渠道 API 与账号状态，渠道接口或策略变更可能影响可用性。
- 不要把 `.dev.vars`、登录密码、JWT 签名密钥或渠道 API Key 提交到仓库；仓库中的 `.dev.vars.example` 仅包含占位符。

## 许可证

[MIT](./LICENSE)

## 免责声明

本项目为个人学习与技术研究目的开发。本软件按「现状」提供，不提供任何明示或暗示的保证；开发者不对因使用本软件导致的任何直接或间接损失承担责任，包括但不限于数据丢失、服务中断或账号异常。使用者应自行承担使用本软件的全部风险，并遵守相关服务条款及法律法规。

---

<div align="center">
由 ephemail contributors 维护
</div>
