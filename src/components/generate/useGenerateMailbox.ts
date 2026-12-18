import { useEffect, useMemo, useRef, useState } from "react";
import { useCreateMailboxes, useDomains, useMyMailboxes, useQuota } from "../../hooks/useMailboxes.ts";
import { useUiState } from "../../state/UiState.tsx";
import { generateCandidates } from "../../utils/mailboxCandidates.ts";
import { mergeKnownAddresses, parsePastedAddresses } from "../../utils/mailboxInput.ts";
import type { CreateResult, FailedItem } from "./GenerateCandidates.tsx";
import type { GenerateMode } from "./GenerateOptions.tsx";

const DEFAULT_COUNT = 6;
const DEFAULT_LENGTH = 8;

export function useGenerateMailbox() {
  const domainsQuery = useDomains();
  const mailboxesQuery = useMyMailboxes("");
  const quotaQuery = useQuota();
  const createMailboxes = useCreateMailboxes();
  const { showToast } = useUiState();
  const domains = useMemo(() => domainsQuery.data ?? [], [domainsQuery.data]);
  const [domain, setDomain] = useState("");
  const [length, setLength] = useState(DEFAULT_LENGTH);
  const [count, setCount] = useState(DEFAULT_COUNT);
  const [mode, setMode] = useState<GenerateMode>("random");
  const [customLocal, setCustomLocal] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [candidates, setCandidates] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [result, setResult] = useState<CreateResult | null>(null);
  const createdRef = useRef<Set<string>>(new Set());
  const sliderDirty = useRef(false);

  const activeDomain = domains.includes(domain) ? domain : (domains[0] ?? "");
  const isPaste = mode === "paste";
  const pasteParsed = useMemo(() => parsePastedAddresses(pasteText, { domains }), [pasteText, domains]);
  const pasteSignature = pasteParsed.addresses.join("\n");
  const activeCandidates = isPaste ? pasteParsed.addresses : candidates;
  const invalidItems = isPaste ? pasteParsed.invalid : [];

  const collectExisting = (): Set<string> => {
    const fetched = (mailboxesQuery.data?.pages ?? []).flatMap((page) =>
      page.items.map((mailbox) => mailbox.address),
    );
    return mergeKnownAddresses(createdRef.current, fetched);
  };

  const runGenerate = (clearResult = true) => {
    if (mode === "paste") return;
    if (clearResult) setResult(null);
    setSubmitError("");
    if (activeDomain === "") {
      setCandidates([]);
      setSelected(new Set());
      setError("");
      return;
    }
    const next = generateCandidates({
      domain: activeDomain,
      mode,
      length,
      count,
      customLocal,
      existing: collectExisting(),
    });
    setCandidates(next.list);
    setSelected(new Set(next.list));
    setError(next.error);
  };

  useEffect(() => {
    if (mode === "paste") {
      setError("");
      return;
    }
    if (activeDomain === "") {
      setCandidates([]);
      setSelected(new Set());
      setError("");
      return;
    }
    runGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDomain, mode, customLocal]);

  useEffect(() => {
    if (mode !== "paste") return;
    setSelected(new Set(pasteParsed.addresses));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, pasteSignature]);

  const handleSliderRelease = () => {
    if (!sliderDirty.current) return;
    sliderDirty.current = false;
    runGenerate();
  };

  const changeLength = (value: number) => {
    setLength(value);
    sliderDirty.current = true;
  };

  const changeCount = (value: number) => {
    setCount(value);
    sliderDirty.current = true;
  };

  const changeMode = (next: GenerateMode) => {
    setMode(next);
    setResult(null);
    setSubmitError("");
  };

  const changePasteText = (value: string) => {
    setPasteText(value);
    setResult(null);
    setSubmitError("");
  };

  const toggleCandidate = (address: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(address)) next.delete(address);
      else next.add(address);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(activeCandidates));

  const invertSelection = () => {
    setSelected((prev) => new Set(activeCandidates.filter((address) => !prev.has(address))));
  };

  const confirm = async () => {
    if (selected.size === 0 || createMailboxes.isPending) return;
    if (isPaste && pasteParsed.error !== "") return;
    const targets = activeCandidates.filter((address) => selected.has(address));
    if (targets.length === 0) return;
    setSubmitError("");
    try {
      const response = await createMailboxes.mutateAsync(targets);
      const created = response.results.filter((item) => item.success).map((item) => item.address);
      const failed: FailedItem[] = response.results
        .filter((item) => !item.success)
        .map((item) => ({ address: item.address, reason: item.reason ?? "创建失败" }));
      for (const address of created) createdRef.current.add(address.toLowerCase());
      setResult({ created: created.length, failed });
      if (created.length > 0) {
        if (failed.length > 0) showToast(`已创建 ${created.length} 个，失败 ${failed.length} 个`);
        else showToast(`已创建 ${created.length} 个邮箱`);
        if (isPaste) {
          const createdSet = new Set(created.map((address) => address.toLowerCase()));
          const remaining = pasteParsed.items.filter(
            (item) => !(item.valid && createdSet.has(item.address)),
          );
          setPasteText(remaining.map((item) => item.raw).join("\n"));
        } else {
          runGenerate(false);
        }
      } else {
        showToast(failed.length > 0 ? `创建失败 ${failed.length} 个` : "创建失败");
      }
    } catch (err) {
      setResult(null);
      setSubmitError(err instanceof Error ? err.message : "创建失败");
    }
  };

  const domainStatus = domainsQuery.isPending
    ? "域名加载中…"
    : domainsQuery.isError
      ? domainsQuery.error.message
      : domains.length === 0
        ? "尚未配置邮箱域名"
        : "";
  const hasDomainError = domainsQuery.isError || (!domainsQuery.isPending && domains.length === 0);
  const pasteSummary = pasteParsed.total === 0
    ? ""
    : `共识别 ${pasteParsed.total} 个地址：有效 ${pasteParsed.addresses.length} 个` +
      (pasteParsed.invalid.length > 0 ? `，无效 ${pasteParsed.invalid.length} 个` : "") +
      (pasteParsed.duplicates > 0 ? `，已去重 ${pasteParsed.duplicates} 个` : "");
  const quota = quotaQuery.data;
  const quotaText = quota === undefined
    ? ""
    : quota.limit === null
      ? `当前邮箱配额：已绑定 ${quota.used} 个（不限）`
      : `当前邮箱配额：已绑定 ${quota.used} / ${quota.limit}（剩余 ${Math.max(0, quota.limit - quota.used)} 个）`;
  const exceedsQuota = quota !== undefined && quota.limit !== null &&
    selected.size > Math.max(0, quota.limit - quota.used);
  const emptyText = isPaste
    ? (pasteText.trim() === "" ? "粘贴完整邮箱地址后会自动显示候选项。" : "没有可用的邮箱地址，请检查格式与域名。")
    : "调整上方设置会自动生成候选，也可以点击「换一批」手动刷新。";

  return {
    domains,
    domain,
    setDomain,
    activeDomain,
    mode,
    changeMode,
    length,
    changeLength,
    count,
    changeCount,
    customLocal,
    setCustomLocal,
    pasteText,
    changePasteText,
    domainStatus,
    hasDomainError,
    pasteSummary,
    pasteError: pasteParsed.error,
    selected,
    activeCandidates,
    invalidItems,
    isPaste,
    error,
    submitError,
    result,
    quotaText,
    exceedsQuota,
    emptyText,
    isCreating: createMailboxes.isPending,
    handleSliderRelease,
    toggleCandidate,
    selectAll,
    invertSelection,
    confirm,
    refreshCandidates: () => runGenerate(),
    refreshLabel: candidates.length > 0 ? "换一批" : "生成候选",
  };
}
