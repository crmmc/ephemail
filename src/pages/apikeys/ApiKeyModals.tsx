import { useState } from "react";
import Icon from "../../components/Icon.tsx";
import { Modal } from "../../components/Modal.tsx";
import { useUiState } from "../../state/UiState.tsx";

export interface RevealedApiKey {
  name: string;
  key: string;
}

export function ApiKeyCreateModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请输入密钥名称");
      return;
    }
    if (submitting) return;
    setError("");
    setSubmitting(true);
    try {
      await onCreate(trimmed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="新建 API 密钥"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => { void submit(); }} disabled={submitting}>
            {submitting ? "创建中…" : "创建"}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="form-row">
          <label className="form-label" htmlFor="api-key-name">名称</label>
          <input
            id="api-key-name"
            className="input"
            value={name}
            onChange={(event) => { setName(event.target.value); setError(""); }}
            placeholder="例如：接码脚本"
            autoFocus
            onKeyDown={(event) => { if (event.key === "Enter") void submit(); }}
          />
        </div>
        {error && <div className="form-error">{error}</div>}
        <p className="form-hint">用于区分不同脚本或用途，可随时吊销。</p>
      </div>
    </Modal>
  );
}

export function ApiKeyRevealModal({
  revealed,
  onClose,
}: {
  revealed: RevealedApiKey;
  onClose: () => void;
}) {
  const { showToast } = useUiState();
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const copy = () => {
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) {
      showToast("复制失败，请手动复制");
      return;
    }
    clipboard.writeText(revealed.key).then(
      () => showToast("已复制 API 密钥"),
      () => showToast("复制失败，请手动复制"),
    );
  };

  return (
    <Modal
      title="API 密钥已创建"
      onClose={onClose}
      footer={<button className="btn btn-primary" onClick={onClose}>我已保存</button>}
    >
      <div className="form-grid">
        <div className="form-row">
          <span className="form-label">名称</span>
          <span className="form-static">{revealed.name}</span>
        </div>
        <div className="warn-box">完整密钥只展示这一次，关闭后无法再次查看，请立即复制保存。</div>
        <div className="key-box">{revealed.key}</div>
        <button className="btn" onClick={copy}>
          <Icon name="copy" size={14} />复制密钥
        </button>
        <div className="section-title">调用示例</div>
        <p className="form-hint">完整接口、参数与返回格式见项目仓库 docs/api.md。</p>
        <pre className="code-block">{`curl -H "Authorization: Bearer ${revealed.key}" \\
  "${origin}/api/v1/wait?mailbox=you@example.com&after_id=0&timeout=25"`}</pre>
      </div>
    </Modal>
  );
}
