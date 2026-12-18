import { useState } from "react";
import Icon from "../components/Icon.tsx";
import { ConfirmDialog } from "../components/Modal.tsx";
import { API_ENDPOINTS } from "../constants/apiEndpoints.ts";
import { useApiKeys, useCreateApiKey, useRevokeApiKey } from "../hooks/useApiKeys.ts";
import { useSession } from "../hooks/useSession.ts";
import { DEFAULT_SETTINGS, useSettings } from "../hooks/useSettings.ts";
import { useUiState } from "../state/UiState.tsx";
import type { ApiKey } from "../types.ts";
import { formatDateTime } from "../utils/format.ts";
import { ApiKeyCreateModal, ApiKeyRevealModal, type RevealedApiKey } from "./apikeys/ApiKeyModals.tsx";

export default function ApiKeysPage() {
  const sessionQuery = useSession();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const isAdmin = session?.role === "admin";
  const { showToast } = useUiState();
  const keysQuery = useApiKeys();
  const settingsQuery = useSettings(isAdmin);
  const createMutation = useCreateApiKey();
  const revokeMutation = useRevokeApiKey();
  const [createOpen, setCreateOpen] = useState(false);
  const [revealed, setRevealed] = useState<RevealedApiKey | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);

  const keys = keysQuery.data ?? [];
  const emptyText = keysQuery.isPending
    ? "加载中…"
    : keysQuery.isError
      ? keysQuery.error.message
      : "还没有 API 密钥";
  const rateNote = isAdmin && settingsQuery.data !== undefined
    ? `每 Key 限流 ${settingsQuery.data.apiKeyRateLimitPerMinute} 次/分钟，超出返回 429。`
    : `每 Key 默认限流 ${DEFAULT_SETTINGS.apiKeyRateLimitPerMinute} 次/分钟，超出返回 429。`;

  const createKey = async (name: string) => {
    const created = await createMutation.mutateAsync(name);
    setCreateOpen(false);
    setRevealed({ name: created.name, key: created.key });
  };

  const revoke = async (target: ApiKey) => {
    try {
      await revokeMutation.mutateAsync(target.id);
      showToast("API 密钥已吊销");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "吊销失败");
    }
  };

  return (
    <div className="page-container">
      <div className="page-head">
        <h1>API 密钥</h1>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={14} />新建 API 密钥
          </button>
        </div>
      </div>

      <div className="info-box">
        <div className="info-title">接码接口认证方式</div>
        <p>
          请求头携带 <code>Authorization: Bearer &lt;key&gt;</code> 或 <code>X-API-Key: &lt;key&gt;</code>。
          密钥归属创建它的用户，权限与邮箱配额跟随该用户；完整密钥仅在创建时展示一次。
          接口统一返回 <code>{`{ ok: true, data }`}</code> 或 <code>{`{ ok: false, error: { code, message } }`}</code>，{rateNote}
        </p>
      </div>

      <div className="panel-box">
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>名称</th>
                {isAdmin && <th>所属用户</th>}
                <th>前缀</th>
                <th>创建时间</th>
                <th>最近使用</th>
                <th className="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 && (
                <tr><td colSpan={isAdmin ? 6 : 5} className="table-empty">{emptyText}</td></tr>
              )}
              {keys.map((key) => (
                <tr key={key.id}>
                  <td><strong>{key.name}</strong></td>
                  {isAdmin && <td>{key.ownerUsername}</td>}
                  <td><code className="inline-code">{key.prefix}…</code></td>
                  <td className="muted">{formatDateTime(key.createdAt)}</td>
                  <td className="muted">{key.lastUsedAt === null ? "—" : formatDateTime(key.lastUsedAt)}</td>
                  <td className="col-actions">
                    <button className="btn btn-sm btn-danger-ghost" onClick={() => setRevokeTarget(key)}>吊销</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section-block">
        <div className="section-title">接码接口速查</div>
        <div className="panel-box">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>方法</th><th>路径</th><th>说明</th></tr>
              </thead>
              <tbody>
                {API_ENDPOINTS.map(([method, path, description]) => (
                  <tr key={`${method}-${path}`}>
                    <td><span className={`badge badge-method method-${method.toLowerCase()}`}>{method}</span></td>
                    <td><code className="inline-code">{path}</code></td>
                    <td className="muted">{description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {createOpen && (
        <ApiKeyCreateModal onClose={() => setCreateOpen(false)} onCreate={createKey} />
      )}
      {revealed && (
        <ApiKeyRevealModal revealed={revealed} onClose={() => setRevealed(null)} />
      )}
      {revokeTarget && (
        <ConfirmDialog
          title="吊销 API 密钥"
          message={`确定吊销「${revokeTarget.name}」？使用该密钥的脚本将立即无法访问接码接口。`}
          confirmText="吊销"
          onConfirm={() => {
            const target = revokeTarget;
            if (target !== null) void revoke(target);
          }}
          onClose={() => setRevokeTarget(null)}
        />
      )}
    </div>
  );
}
