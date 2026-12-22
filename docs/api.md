# ephemail API 文档

面向使用 API Key 调用 ephemail `/api/v1` 接口的开发者。所有接口请求与响应体均为 UTF-8 JSON（`Content-Type: application/json`），时间字段统一为 Unix 毫秒整数。

## 基础信息

| 项目 | 说明 |
|:---|:---|
| Base URL | `https://<你的部署域名>`（本地开发为 `http://localhost:5173`） |
| 认证 | 请求头任选其一：`Authorization: Bearer <API_KEY>` 或 `X-API-Key: <API_KEY>` |
| API Key | 在管理界面「API 密钥」创建，格式以 `fm_` 开头；完整密钥仅在创建时展示一次；每个用户最多 10 个 |
| 权限范围 | Key 以创建者用户身份访问，只能操作绑定到该用户的邮箱；管理员 Key 同样没有管理接口 |
| 限流 | 按用户计，默认 120 次/分钟（管理员可在「系统设置」调整），名下所有 Key 共享；超限返回 429 并带 `Retry-After` 响应头 |
| 请求体 | 默认上限 64KB，超出返回 `400 VALIDATION_ERROR` |

- `/api/v1/*` 只接受 API Key，不接受 Cookie 会话。
- 缺少、无效或已吊销的 Key 返回 `401 UNAUTHORIZED`。
- 访问未绑定到当前用户的邮箱或邮件，与邮箱、邮件、原始 EML 不存在，统一返回 `404 NOT_FOUND`，响应体相同，不泄露资源是否存在。

## 响应格式

成功：

```json
{
  "ok": true,
  "data": {}
}
```

失败：

```json
{
  "ok": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "mailbox 参数不能为空"
  }
}
```

| HTTP 状态码 | `error.code` | 说明 |
|:---|:---|:---|
| 400 | `VALIDATION_ERROR` | 参数缺失、格式错误、越界、存在未知字段或请求体不是合法 JSON |
| 401 | `UNAUTHORIZED` | 未提供有效 API Key，或 Key 无效/已吊销 |
| 404 | `NOT_FOUND` | 邮箱、邮件、原始 EML 或接口不存在，或 Key 所属用户无权访问目标邮箱或邮件 |
| 429 | `RATE_LIMITED` | 超过每分钟限流；响应头包含 `Retry-After`（秒） |
| 500 | `INTERNAL_ERROR` | 服务器内部错误 |

> 下文所有接口都可能返回 `401 UNAUTHORIZED` 和 `429 RATE_LIMITED`，不再逐条重复。

## 公共数据结构

### EmailSummary

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `id` | integer | 邮件 ID，自增整数 |
| `mailbox` | string | 所属邮箱地址（小写归一化） |
| `sender` | string | 发件人地址 |
| `senderName` | string \| null | 发件人显示名 |
| `subject` | string | 邮件主题 |
| `preview` | string | 纯文本预览，没有则为空字符串 |
| `code` | string \| null | 提取到的验证码，没有则为 `null` |
| `receivedAt` | integer | 收信时间（Unix 毫秒） |
| `isRead` | boolean | 是否已读 |

### EmailDetail

包含 `EmailSummary` 全部字段，另加：

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `to` | string | 收件人地址 |
| `text` | string | 纯文本正文；不存在或解析失败时为空字符串 |
| `html` | string | HTML 正文；不存在时为空字符串 |
| `hasRaw` | boolean | 是否有可读取的原始 EML |

### MailboxOwn

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `id` | integer | 邮箱 ID |
| `address` | string | 邮箱地址（小写） |
| `localPart` | string | 本地部分 |
| `domain` | string | 域名 |
| `createdAt` | integer | 创建时间（Unix 毫秒） |
| `isPinned` | boolean | 是否置顶 |
| `isFavorite` | boolean | 是否收藏 |
| `canLogin` | boolean | 是否允许单邮箱登录 |
| `forwardTo` | string \| null | 邮箱级转发目标 |
| `passwordIsDefault` | boolean | 是否未设置密码；未设置密码的邮箱不能登录 |
| `viewWindowHours` | integer \| null | 单邮箱查看窗口小时数；`null` 表示跟随系统默认 |
| `messageCount` | integer | 邮件数量计数 |
| `unreadCount` | integer | 未读数量计数 |

### ClaimItem

`POST /api/v1/mailboxes` 的逐项结果：

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `address` | string | 邮箱地址（已转小写） |
| `success` | boolean | 是否成功（`status` 不为 `failed` 时为 `true`） |
| `status` | string | `created`、`claimed`、`exists`、`failed` |
| `mailboxId` | integer（可选） | 成功时返回邮箱 ID |
| `error` | string（可选） | 失败原因 |

`status` 说明：`created` 新建并绑定；`claimed` 认领已有无主邮箱并绑定（仅管理员 Key；普通用户的 Key 提交已存在的无主地址时该项为 `failed`，原因「邮箱已存在且无主，请联系管理员分配」）；`exists` 已属于当前用户（幂等成功）；`failed` 失败，例如「邮箱已属于其他用户」「邮箱数量已达上限」。

## 接口

### GET /api/v1/domains

获取可用的收信域名列表（来自部署配置，已转小写并去重）。

**响应 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `domains` | string[] | 可用域名列表 |

```json
{
  "ok": true,
  "data": { "domains": ["example.com", "mail.example.org"] }
}
```

---

### POST /api/v1/mailboxes

批量创建邮箱（管理员 Key 也可以认领无主邮箱）。单次最多 50 个；普通用户受自己的邮箱配额限制，管理员不限制。请求体必须是 JSON 对象，不能包含未知字段。

**请求体（`mode: "random"`）**

| 字段 | 类型 | 必填 | 约束 | 默认值 |
|:---|:---|:---|:---|:---|
| `mode` | string | 是 | 固定为 `random` | — |
| `count` | integer | 否 | 1 到 50 | `1` |
| `length` | integer | 否 | 6 到 20（本地部分长度） | `8` |
| `domain` | string | 否 | 必须在可用域名列表中 | 第一个可用域名 |

**请求体（`mode: "custom"`）**

| 字段 | 类型 | 必填 | 约束 | 默认值 |
|:---|:---|:---|:---|:---|
| `mode` | string | 是 | 固定为 `custom` | — |
| `locals` | string[] | 是 | 1 到 50 个合法邮箱前缀，本地部分不能包含 `.` `+` `-` | — |
| `domain` | string | 否 | 必须在可用域名列表中 | 第一个可用域名 |

```json
{ "mode": "custom", "locals": ["alice", "bob"], "domain": "example.com" }
```

**响应 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `results` | ClaimItem[] | 逐项结果 |
| `createdCount` | integer | 成功项数（`created`、`claimed`、`exists` 均计入） |
| `failedCount` | integer | 失败项数（`status: "failed"`） |

单项失败不影响整体请求，仍返回 HTTP 200，并在对应项标记 `success: false`。例如自定义模式下含 `.` `+` `-` 的前缀，或提交了已属于其他用户的邮箱，都是该项 `status: "failed"`；无主的邮箱只有管理员 Key 能认领，其他 Key 提交时同样记为失败。

```json
{
  "ok": true,
  "data": {
    "results": [
      { "address": "alice@example.com", "success": true, "status": "created", "mailboxId": 12 },
      { "address": "bob@example.com", "success": true, "status": "claimed", "mailboxId": 13 },
      { "address": "taken@example.com", "success": false, "status": "failed", "error": "邮箱已属于其他用户" }
    ],
    "createdCount": 2,
    "failedCount": 1
  }
}
```

**错误**：`400 VALIDATION_ERROR`（请求体格式、未知字段、枚举、数值越界、前缀不是合法的邮箱地址、域名不允许或未配置域名等）。

---

### GET /api/v1/mailboxes

获取当前 Key 所属用户绑定的全部邮箱，置顶优先、绑定记录倒序排列。无查询参数。

**响应 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `mailboxes` | MailboxOwn[] | 邮箱列表 |

```json
{
  "ok": true,
  "data": {
    "mailboxes": [
      {
        "id": 12,
        "address": "alice@example.com",
        "localPart": "alice",
        "domain": "example.com",
        "createdAt": 1797500000000,
        "isPinned": false,
        "isFavorite": false,
        "canLogin": false,
        "forwardTo": null,
        "passwordIsDefault": true,
        "viewWindowHours": null,
        "messageCount": 3,
        "unreadCount": 1
      }
    ]
  }
}
```

---

### DELETE /api/v1/mailboxes?address=

删除当前用户绑定的指定邮箱，同时删除该邮箱下的全部邮件、发件记录与对应 R2 原始 EML 对象。

**查询参数**

| 参数 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| `address` | string | 是 | 要删除的邮箱地址 |

**响应 `data`**：`{ "deleted": true }`

```json
{ "ok": true, "data": { "deleted": true } }
```

**错误**：`400 VALIDATION_ERROR`（`address` 缺失或格式错误）；`404 NOT_FOUND`（邮箱不存在，或未绑定到当前用户，包括无主邮箱）。

---

### GET /api/v1/emails

获取指定邮箱的邮件摘要列表；只读，不修改已读状态。API Key 对应用户身份，不受单邮箱登录查看窗口限制。

**查询参数**

| 参数 | 类型 | 必填 | 约束 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|:---|
| `mailbox` | string | 是 | 合法邮箱地址 | — | 目标邮箱 |
| `after_id` | integer | 否 | 大于等于 0 | `0` | 返回 id 大于该值的邮件（增量模式） |
| `limit` | integer | 否 | 1 到 100 | `20` | 单次最多返回条数 |

**返回 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `items` | EmailSummary[] | 邮件摘要列表，始终按 `id` 升序 |
| `nextAfterId` | integer | 下一次增量请求应传入的 `after_id`；无新数据时等于传入值 |

- `after_id` 省略或为 `0`：返回最新的一页（最多 `limit` 条），按 `id` 升序；`nextAfterId` 为本页最大 id，空邮箱时为 `0`。
- `after_id > 0`：只返回 `id > after_id` 的邮件，按 `id` 升序，最多 `limit` 条；没有新邮件时 `items: []` 且 `nextAfterId` 保持传入值。
- 增量轮询：首次不带 `after_id`（或传 `0`），之后每次把上一次的 `nextAfterId` 作为 `after_id`。

```json
{
  "ok": true,
  "data": {
    "items": [
      {
        "id": 42,
        "mailbox": "alice@example.com",
        "sender": "no-reply@service.example",
        "senderName": "Service",
        "subject": "Your verification code",
        "preview": "Your verification code is 482913.",
        "code": "482913",
        "receivedAt": 1797500123456,
        "isRead": false
      }
    ],
    "nextAfterId": 42
  }
}
```

**错误**：`400 VALIDATION_ERROR`（参数缺失、非法整数或越界）；`404 NOT_FOUND`。

### GET /api/v1/wait

长轮询等待新邮件。调用时若已有 `id > after_id` 的邮件则立即返回；否则每 2 秒查询一次，直到有新邮件或超时。

**查询参数**

| 参数 | 类型 | 必填 | 约束 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|:---|
| `mailbox` | string | 是 | 合法邮箱地址 | — | 目标邮箱 |
| `after_id` | integer | 否 | 大于等于 0 | `0` | 只等待 id 大于该值的邮件 |
| `timeout` | integer | 否 | 实际限制为 1 到 25 | `25` | 最长等待秒数；小于 1 按 1 处理，大于 25 按 25 处理 |

**返回 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `items` | EmailSummary[] | 所有 `id > after_id` 的新邮件，按 `id` 升序 |
| `nextAfterId` | integer | 最后一条新邮件的 id；没有新邮件时等于传入的 `after_id` |
| `timedOut` | boolean | 超时且无新邮件时为 `true`，其他情况为 `false` |

```json
{
  "ok": true,
  "data": {
    "items": [
      {
        "id": 43,
        "mailbox": "alice@example.com",
        "sender": "no-reply@service.example",
        "senderName": "Service",
        "subject": "Login code",
        "preview": "Code: 482913",
        "code": "482913",
        "receivedAt": 1797500150000,
        "isRead": false
      }
    ],
    "nextAfterId": 43,
    "timedOut": false
  }
}
```

超时示例：

```json
{ "ok": true, "data": { "items": [], "nextAfterId": 43, "timedOut": true } }
```

**错误**：`400 VALIDATION_ERROR`（`mailbox`、`after_id` 或 `timeout` 非法）；`404 NOT_FOUND`。

---

### GET /api/v1/emails/:id

获取单封邮件完整内容，只读，不标记已读。

**路径参数**：`id`（integer，必填，正整数邮件 ID）

**返回 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `email` | EmailDetail | 邮件详情对象 |

原始 EML 缺失时 `text`、`html` 为空字符串且 `hasRaw: false`；解析失败时 `text`、`html` 为空字符串且 `hasRaw: true`。

```json
{
  "ok": true,
  "data": {
    "email": {
      "id": 42,
      "mailbox": "alice@example.com",
      "sender": "no-reply@service.example",
      "senderName": "Service",
      "subject": "Your verification code",
      "preview": "Your verification code is 482913.",
      "code": "482913",
      "receivedAt": 1797500123456,
      "isRead": false,
      "to": "alice@example.com",
      "text": "Your verification code is 482913.\n",
      "html": "<p>Your verification code is <b>482913</b>.</p>",
      "hasRaw": true
    }
  }
}
```

**错误**：`400 VALIDATION_ERROR`（`id` 非正整数）；`404 NOT_FOUND`。

---

### GET /api/v1/emails/:id/raw

获取原始邮件 EML，以 JSON 信封返回 base64 内容（不是二进制响应）。

**路径参数**：`id`（integer，必填，正整数邮件 ID）

**返回 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `filename` | string | 建议文件名，格式 `<id>.eml` |
| `contentType` | string | 固定为 `message/rfc822` |
| `contentBase64` | string | 原始 EML 字节的 base64 字符串 |

```json
{
  "ok": true,
  "data": {
    "filename": "42.eml",
    "contentType": "message/rfc822",
    "contentBase64": "RnJvbTogU2VuZGVyIDxzZW5kZXJAZXhhbXBsZS5jb20+\n..."
  }
}
```

Node.js 解码：`Buffer.from(data.contentBase64, "base64")`。

**错误**：`400 VALIDATION_ERROR`（`id` 非正整数）；`404 NOT_FOUND`（邮件或原始 EML 不存在）。

### DELETE /api/v1/emails/:id

删除指定邮件，同时移除 D1 记录与 R2 原始 EML，并更新邮箱的邮件计数与未读计数。

**路径参数**：`id`（integer，必填，正整数邮件 ID）

**响应 `data`**：`{ "deleted": true }`

```json
{ "ok": true, "data": { "deleted": true } }
```

**错误**：`400 VALIDATION_ERROR`；`404 NOT_FOUND`；`500 INTERNAL_ERROR`（存储操作失败）。

---

### DELETE /api/v1/emails?mailbox=

清空指定邮箱下的全部邮件与 R2 原始 EML，并把邮箱的邮件计数与未读计数清零。

**查询参数**

| 参数 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| `mailbox` | string | 是 | 目标邮箱地址 |

**响应 `data`**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| `deletedCount` | integer | 本次清除的邮件数量 |

```json
{ "ok": true, "data": { "deletedCount": 5 } }
```

**错误**：`400 VALIDATION_ERROR`；`404 NOT_FOUND`。

## 调用流程示例

### 创建邮箱并等待验证码

```bash
BASE="https://your-ephemail.example.com"
KEY="fm_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"

# 1. 创建邮箱
curl -sS -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"mode":"custom","locals":["alice"],"domain":"example.com"}' \
  "$BASE/api/v1/mailboxes"

# 2. 等待新邮件（首次调用 after_id 传 0）
curl -sS -H "Authorization: Bearer $KEY" \
  "$BASE/api/v1/wait?mailbox=alice@example.com&after_id=0&timeout=25"

# 3. 读取邮件详情与原始 EML
curl -sS -H "Authorization: Bearer $KEY" "$BASE/api/v1/emails/42"
curl -sS -H "Authorization: Bearer $KEY" "$BASE/api/v1/emails/42/raw"
```

也可以用 `GET /api/v1/emails?mailbox=alice@example.com&after_id=<nextAfterId>&limit=20` 做增量轮询：每次用返回的 `nextAfterId` 作为下一次的 `after_id`，只拉取新增邮件。

```js
const BASE = "https://your-ephemail.example.com";
const headers = { Authorization: `Bearer ${process.env.EPHEMAIL_API_KEY}` };
let afterId = 0;

async function pollOnce(mailbox) {
  const url = `${BASE}/api/v1/emails?mailbox=${encodeURIComponent(mailbox)}&after_id=${afterId}&limit=20`;
  const res = await fetch(url, { headers });
  const body = await res.json();
  if (!body.ok) throw new Error(`${body.error.code}: ${body.error.message}`);
  afterId = body.data.nextAfterId;
  return body.data.items;
}

async function waitForCode(mailbox) {
  const url = `${BASE}/api/v1/wait?mailbox=${encodeURIComponent(mailbox)}&after_id=${afterId}&timeout=25`;
  const res = await fetch(url, { headers });
  const body = await res.json();
  if (!body.ok) throw new Error(`${body.error.code}: ${body.error.message}`);
  afterId = body.data.nextAfterId;
  return body.data.items;
}
```

> API Key 拥有所属用户的接口权限，请只在服务端或本地脚本中使用，不要暴露在前端、提交到仓库或写入日志。
