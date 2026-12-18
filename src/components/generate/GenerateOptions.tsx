import {
  MAX_CANDIDATES,
  MAX_LOCAL_LENGTH,
  MIN_LOCAL_LENGTH,
  type CandidateMode,
} from "../../utils/mailboxCandidates.ts";

export type GenerateMode = CandidateMode | "paste";

interface Props {
  mode: GenerateMode;
  onModeChange: (mode: GenerateMode) => void;
  domains: readonly string[];
  activeDomain: string;
  onDomainChange: (domain: string) => void;
  domainStatus: string;
  hasDomainError: boolean;
  length: number;
  onLengthChange: (length: number) => void;
  count: number;
  onCountChange: (count: number) => void;
  customLocal: string;
  onCustomLocalChange: (value: string) => void;
  onSliderRelease: () => void;
  pasteText: string;
  onPasteTextChange: (value: string) => void;
  pasteSummary: string;
  pasteError: string;
}

export default function GenerateOptions({
  mode,
  onModeChange,
  domains,
  activeDomain,
  onDomainChange,
  domainStatus,
  hasDomainError,
  length,
  onLengthChange,
  count,
  onCountChange,
  customLocal,
  onCustomLocalChange,
  onSliderRelease,
  pasteText,
  onPasteTextChange,
  pasteSummary,
  pasteError,
}: Props) {
  const showSliders = mode === "random" || mode === "name";

  return (
    <>
      <div className="gen-modal-grid">
        {mode !== "paste" && (
          <div className="gen-field">
            <label className="gen-field-label" htmlFor="gen-modal-domain">邮箱域名</label>
            <select
              id="gen-modal-domain"
              className="select"
              value={activeDomain}
              onChange={(event) => onDomainChange(event.target.value)}
              disabled={domains.length === 0}
            >
              {domains.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </div>
        )}
        <div className={`gen-field${mode === "paste" ? " gen-field-full" : ""}`}>
          <span className="gen-field-label">生成方式</span>
          <div className="seg gen-seg">
            <button type="button" className={mode === "random" ? "active" : ""} onClick={() => onModeChange("random")}>随机字符</button>
            <button type="button" className={mode === "name" ? "active" : ""} onClick={() => onModeChange("name")}>随机人名</button>
            <button type="button" className={mode === "custom" ? "active" : ""} onClick={() => onModeChange("custom")}>自定义</button>
            <button type="button" className={mode === "paste" ? "active" : ""} onClick={() => onModeChange("paste")}>粘贴批量</button>
          </div>
        </div>
      </div>
      {domainStatus && <div className={hasDomainError ? "form-error" : "form-hint"}>{domainStatus}</div>}

      {mode === "custom" && (
        <div className="gen-field">
          <label className="gen-field-label" htmlFor="gen-modal-custom">自定义用户名</label>
          <input
            id="gen-modal-custom"
            className="input"
            value={customLocal}
            onChange={(event) => onCustomLocalChange(event.target.value)}
            placeholder="字母 / 数字 / . _ -"
          />
        </div>
      )}

      {mode === "paste" && (
        <div className="gen-field">
          <label className="gen-field-label" htmlFor="gen-modal-paste">粘贴邮箱地址</label>
          <textarea
            id="gen-modal-paste"
            className="textarea"
            rows={5}
            value={pasteText}
            onChange={(event) => onPasteTextChange(event.target.value)}
            placeholder={"name@example.com\nname2@example.com"}
          />
          {pasteError
            ? <div className="form-error">{pasteError}</div>
            : pasteSummary
              ? <div className="form-hint">{pasteSummary}</div>
              : null}
        </div>
      )}

      {showSliders && (
        <div className="gen-modal-grid">
          {mode === "random" && (
            <div className="gen-field">
              <label className="gen-field-label" htmlFor="gen-modal-length">
                用户名长度 <span className="gen-len-val">{length}</span>
              </label>
              <input
                id="gen-modal-length"
                type="range"
                min={MIN_LOCAL_LENGTH}
                max={MAX_LOCAL_LENGTH}
                value={length}
                onChange={(event) => onLengthChange(Number(event.target.value))}
                onPointerUp={onSliderRelease}
                onKeyUp={onSliderRelease}
                onBlur={onSliderRelease}
              />
            </div>
          )}
          <div className={`gen-field${mode === "name" ? " gen-field-full" : ""}`}>
            <label className="gen-field-label" htmlFor="gen-modal-count">
              <span>生成数量 <span className="faint small">最多 {MAX_CANDIDATES}</span></span>
              <span className="gen-len-val">{count}</span>
            </label>
            <input
              id="gen-modal-count"
              type="range"
              min={1}
              max={MAX_CANDIDATES}
              value={count}
              onChange={(event) => onCountChange(Number(event.target.value))}
              onPointerUp={onSliderRelease}
              onKeyUp={onSliderRelease}
              onBlur={onSliderRelease}
            />
          </div>
        </div>
      )}
    </>
  );
}
