import Icon from "../Icon.tsx";
import type { PastedAddressItem } from "../../utils/mailboxInput.ts";

interface CandidatesProps {
  candidates: string[];
  selected: Set<string>;
  emptyText: string;
  invalidItems: PastedAddressItem[];
  onToggle: (address: string) => void;
  onSelectAll: () => void;
  onInvert: () => void;
  onRefresh?: () => void;
  refreshLabel: string;
}

export function GenerateCandidates({
  candidates,
  selected,
  emptyText,
  invalidItems,
  onToggle,
  onSelectAll,
  onInvert,
  onRefresh,
  refreshLabel,
}: CandidatesProps) {
  return (
    <>
      <div className="gen-candidate-head">
        <div className="gen-candidate-tools">
          <span className="gen-field-label">候选项</span>
          {candidates.length > 0 && (
            <>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onSelectAll}>全选</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onInvert}>反选</button>
            </>
          )}
        </div>
        {onRefresh && (
          <button type="button" className="btn btn-sm" onClick={onRefresh}>
            <Icon name="refresh" size={13} />{refreshLabel}
          </button>
        )}
      </div>

      {candidates.length === 0 ? (
        <div className="gen-candidate-empty">{emptyText}</div>
      ) : (
        <div className="gen-candidates">
          {candidates.map((address) => (
            <button
              key={address}
              type="button"
              className={`gen-candidate${selected.has(address) ? " selected" : ""}`}
              onClick={() => onToggle(address)}
              aria-pressed={selected.has(address)}
            >
              <span className="gen-check" aria-hidden="true" />
              <code>{address}</code>
            </button>
          ))}
        </div>
      )}

      {invalidItems.length > 0 && (
        <div className="gen-result gen-result-warn">
          <div className="gen-result-title">{invalidItems.length} 个地址无效</div>
          <ul className="gen-result-failed">
            {invalidItems.map((item) => (
              <li key={item.address}>
                <code>{item.raw}</code>
                <span>{item.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export interface FailedItem {
  address: string;
  reason: string;
}

export interface CreateResult {
  created: number;
  failed: FailedItem[];
}

export function GenerateResult({ result }: { result: CreateResult }) {
  const title = result.failed.length === 0
    ? `成功创建 ${result.created} 个邮箱`
    : result.created > 0
      ? `成功创建 ${result.created} 个，以下 ${result.failed.length} 个创建失败`
      : `创建失败，共 ${result.failed.length} 项`;
  return (
    <div className={`gen-result${result.failed.length > 0 ? " gen-result-warn" : " gen-result-ok"}`}>
      <div className="gen-result-title">{title}</div>
      {result.failed.length > 0 && (
        <ul className="gen-result-failed">
          {result.failed.map((item) => (
            <li key={item.address}>
              <code>{item.address}</code>
              <span>{item.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
