import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import { DEFAULT_SETTINGS, useSettings, useUpdateSettings } from "../hooks/useSettings.ts";
import { useSession } from "../hooks/useSession.ts";
import { useUiState } from "../state/UiState.tsx";
import type { Settings } from "../types.ts";

interface FieldDef {
  key: keyof Settings;
  label: string;
  unit: string;
  hint: string;
  min: number;
}

const RECEIVE_FIELDS: FieldDef[] = [
  { key: "maxMessagesPerMailbox", label: "单邮箱最多邮件数", unit: "封", hint: "邮箱达到该数量后拒收新邮件，删除或清空邮件后释放额度", min: 1 },
  { key: "maxMessageSizeKb", label: "单封邮件最大大小", unit: "KB", hint: "超过该大小直接拒收；不占 R2 存储", min: 1 },
  { key: "maxInboundPerMinute", label: "单邮箱每分钟最多收信", unit: "封 / 分钟", hint: "超出频率的邮件直接拒收", min: 1 },
  { key: "maxMailboxes", label: "全站邮箱总数上限", unit: "个", hint: "达到上限后寄给新地址的邮件被拒收且不建箱，已存在的邮箱照常收信", min: 1 },
  { key: "maxInboundPerMinuteGlobal", label: "全站每分钟最多收信", unit: "封 / 分钟", hint: "全站所有邮箱合计，超出后该分钟内剩余的邮件直接拒收", min: 1 },
];

const SEND_FIELDS: FieldDef[] = [
  { key: "maxSendPerMinutePerUser", label: "每用户每分钟发信", unit: "封 / 分钟", hint: "只约束普通用户，管理员不受限；批量发信按整批封数预扣，渠道失败的封数退还", min: 1 },
  { key: "maxSendPerDayPerUser", label: "每用户每日发信", unit: "封 / 天", hint: "按自然日（UTC）计算；删除发件记录不退还额度", min: 1 },
];

const OTHER_FIELDS: FieldDef[] = [
  { key: "apiKeyRateLimitPerMinute", label: "API Key 调用限流", unit: "次 / 分钟", hint: "每个用户每分钟最多请求次数，名下所有 API Key 共享，超出返回 429", min: 1 },
  { key: "sessionExpireDays", label: "登录会话有效期", unit: "天", hint: "管理员与普通用户登录 Cookie 的有效期", min: 1 },
];

const WINDOW_FIELDS: FieldDef[] = [
  { key: "defaultViewWindowHours", label: "默认邮箱登录查看窗口", unit: "小时", hint: "邮箱用户（单邮箱登录）可查看最近多少小时内的邮件；0 表示不限制；单个邮箱可在邮箱编辑中覆盖", min: 0 },
];

const ALL_FIELDS: FieldDef[] = [...RECEIVE_FIELDS, ...SEND_FIELDS, ...OTHER_FIELDS, ...WINDOW_FIELDS];
const REPO_URL = "https://github.com/crmmc/ephemail";

export default function SettingsPage() {
  const sessionQuery = useSession();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const isAdmin = session?.role === "admin";
  const settingsQuery = useSettings(isAdmin);
  const updateSettings = useUpdateSettings();
  const { showToast } = useUiState();
  const [draft, setDraft] = useState<Settings | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (draft === null && settingsQuery.data !== undefined) setDraft(settingsQuery.data);
  }, [draft, settingsQuery.data]);

  if (session !== null && !isAdmin) {
    return <Navigate to="/" replace />;
  }

  const current = draft ?? settingsQuery.data ?? null;
  if (current === null) {
    return (
      <div className="page-container">
        <div className="page-head"><h1>系统设置</h1></div>
        <div className="panel-box">
          <div className="table-empty">
            {settingsQuery.isError ? settingsQuery.error.message : "加载中…"}
            {settingsQuery.isError && (
              <button className="btn btn-sm" onClick={() => { void settingsQuery.refetch(); }}>重试</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const updateField = (key: keyof Settings, value: string) => {
    setError("");
    setDraft({ ...current, [key]: Number(value) });
  };

  const save = async () => {
    if (updateSettings.isPending) return;
    for (const field of ALL_FIELDS) {
      const value = current[field.key];
      if (!Number.isSafeInteger(value) || value < field.min) {
        setError(`${field.label}必须为不小于 ${field.min} 的整数`);
        return;
      }
    }
    setError("");
    try {
      const saved = await updateSettings.mutateAsync(current);
      setDraft(saved);
      showToast("系统设置已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    }
  };

  const renderFields = (fields: FieldDef[]) => (
    <div className="settings-card-body">
      {fields.map((field) => (
        <div key={field.key} className="settings-field">
          <label className="settings-field-label" htmlFor={`setting-${field.key}`}>{field.label}</label>
          <div className="settings-field-control">
            <input
              id={`setting-${field.key}`}
              className="input"
              type="number"
              min={field.min}
              value={current[field.key]}
              onChange={(event) => updateField(field.key, event.target.value)}
            />
            <span className="settings-unit">{field.unit}</span>
          </div>
          <div className="settings-hint">{field.hint}</div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="page-container">
      <div className="page-head">
        <h1>系统设置</h1>
        <div className="page-actions">
          <button
            className="btn"
            onClick={() => {
              setDraft({ ...DEFAULT_SETTINGS });
              setError("");
              showToast("已恢复默认值，记得点击保存");
            }}
          >
            恢复默认
          </button>
          <button className="btn btn-primary" onClick={() => { void save(); }} disabled={updateSettings.isPending}>
            {updateSettings.isPending ? "保存中…" : "保存设置"}
          </button>
        </div>
      </div>

      <div className="info-box">
        <div className="info-title">说明</div>
        <p>以下运营参数保存在数据库，仅管理员可修改；保存后对全体邮箱生效。发件渠道密钥与域名列表仍通过环境变量/Secret 配置。</p>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}

      <div className="settings-grid">
        <section className="panel-box settings-card">
          <div className="settings-card-head">收信限制</div>
          {renderFields(RECEIVE_FIELDS)}
        </section>
        <section className="panel-box settings-card">
          <div className="settings-card-head">API 与会话</div>
          {renderFields(OTHER_FIELDS)}
        </section>
        <section className="panel-box settings-card settings-card-wide">
          <div className="settings-card-head">发信限制</div>
          {renderFields(SEND_FIELDS)}
        </section>
        <section className="panel-box settings-card settings-card-wide">
          <div className="settings-card-head">查看窗口</div>
          {renderFields(WINDOW_FIELDS)}
        </section>
        <section className="panel-box settings-card settings-card-wide">
          <div className="settings-card-head">关于项目</div>
          <div className="about-project">
            <p>
              <strong>ephemail</strong> 是一个运行在 Cloudflare Workers 上的开源临时邮箱服务，使用 D1 存储邮件元数据、R2 保存原始 EML，支持多域名收信、验证码提取、邮箱管理、邮件转发与开放 API。
            </p>
            <div className="about-project-tags">
              <span className="badge badge-muted">Cloudflare Workers</span>
              <span className="badge badge-muted">D1</span>
              <span className="badge badge-muted">R2</span>
              <span className="badge badge-muted">Email Routing</span>
              <span className="badge badge-muted">Hono</span>
              <span className="badge badge-muted">React</span>
            </div>
            <div className="about-project-links">
              <a href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub 仓库</a>
              <a href={`${REPO_URL}/blob/main/docs/api.md`} target="_blank" rel="noopener noreferrer">API 文档</a>
              <a href={`${REPO_URL}/blob/main/docs/llm-deploy.md`} target="_blank" rel="noopener noreferrer">LLM 部署指南</a>
              <span className="about-project-meta">MIT License</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
