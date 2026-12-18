import { MAX_CANDIDATES } from "../utils/mailboxCandidates.ts";
import { GenerateCandidates, GenerateResult } from "./generate/GenerateCandidates.tsx";
import GenerateOptions from "./generate/GenerateOptions.tsx";
import { useGenerateMailbox } from "./generate/useGenerateMailbox.ts";
import Icon from "./Icon.tsx";
import { Modal } from "./Modal.tsx";

export default function GenerateMailboxModal({ onClose }: { onClose: () => void }) {
  const state = useGenerateMailbox();

  return (
    <Modal
      title="生成邮箱"
      onClose={onClose}
      wide
      closeOnEscape={false}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button
            className="btn btn-primary"
            disabled={state.selected.size === 0 || state.isCreating || (state.isPaste && state.pasteError !== "")}
            onClick={() => { void state.confirm(); }}
          >
            <Icon name="plus" size={14} />
            {state.isCreating ? "创建中…" : `确认生成${state.selected.size > 0 ? ` (${state.selected.size})` : ""}`}
          </button>
        </>
      }
    >
      <div className="gen-modal">
        <GenerateOptions
          mode={state.mode}
          onModeChange={state.changeMode}
          domains={state.domains}
          activeDomain={state.activeDomain}
          onDomainChange={state.setDomain}
          domainStatus={state.domainStatus}
          hasDomainError={state.hasDomainError}
          length={state.length}
          onLengthChange={state.changeLength}
          count={state.count}
          onCountChange={state.changeCount}
          customLocal={state.customLocal}
          onCustomLocalChange={state.setCustomLocal}
          onSliderRelease={state.handleSliderRelease}
          pasteText={state.pasteText}
          onPasteTextChange={state.changePasteText}
          pasteSummary={state.pasteSummary}
          pasteError={state.pasteError}
        />

        <GenerateCandidates
          candidates={state.activeCandidates}
          selected={state.selected}
          emptyText={state.emptyText}
          invalidItems={state.invalidItems}
          onToggle={state.toggleCandidate}
          onSelectAll={state.selectAll}
          onInvert={state.invertSelection}
          onRefresh={state.isPaste ? undefined : state.refreshCandidates}
          refreshLabel={state.refreshLabel}
        />

        {state.result && <GenerateResult result={state.result} />}
        {(state.error || state.submitError) && (
          <div className="form-error">{state.submitError || state.error}</div>
        )}
        {state.quotaText && <div className="form-hint">{state.quotaText}</div>}
        {state.exceedsQuota && (
          <div className="form-hint">所选数量超出剩余配额，超出部分将创建失败并列出原因。</div>
        )}
        <p className="form-hint">
          {state.isPaste
            ? `每行一个或使用空白 / 中英文逗号分隔；仅接受 MAIL_DOMAIN 中的域名，自动去重，单次最多 ${MAX_CANDIDATES} 个；失败的邮箱会列出原因。`
            : `候选默认全选；拖动滑块松开后才会重新生成一批，域名/生成方式/自定义用户名变更后自动更新。点击「确认生成」后也会自动更新一批，单次最多 ${MAX_CANDIDATES} 个（与接口限制一致）。`}
        </p>
      </div>
    </Modal>
  );
}
