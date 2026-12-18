import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { api, withQuery } from "../lib/api.ts";
import type { EmailDetail, EmailListResult, EmailSummary } from "../types.ts";
import {
  AUTO_REFRESH_INTERVAL_MS,
  createPollingState,
  setPollingPaused,
  type PollingState,
} from "../utils/polling.ts";

const PAGE_LIMIT = 50;
const MAX_INCREMENTAL_BATCHES = 5;

export interface EmailsData {
  items: EmailSummary[];
  afterId: number;
  beforeId: number | null;
  hasMoreBefore: boolean;
}

export interface UseEmailsOptions {
  autoRefresh?: boolean;
}

function emptyEmailsData(): EmailsData {
  return { items: [], afterId: 0, beforeId: null, hasMoreBefore: false };
}

function dataFromLatestPage(page: EmailListResult): EmailsData {
  return {
    items: page.items,
    afterId: page.nextAfterId,
    beforeId: page.nextBeforeId,
    hasMoreBefore: page.hasMoreBefore,
  };
}

export function mergeIncremental(
  prev: EmailsData | undefined,
  page: EmailListResult,
): { data: EmailsData; hasNew: boolean } {
  if (prev === undefined) {
    return { data: dataFromLatestPage(page), hasNew: page.items.length > 0 };
  }
  if (page.items.length === 0) {
    return {
      data: { ...prev, afterId: Math.max(prev.afterId, page.nextAfterId) },
      hasNew: false,
    };
  }
  const byId = new Map<number, EmailSummary>();
  for (const item of prev.items) byId.set(item.id, item);
  for (const item of page.items) byId.set(item.id, item);
  const items = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  const lastNewId = page.items.reduce((max, item) => Math.max(max, item.id), prev.afterId);
  return {
    data: {
      ...prev,
      items,
      afterId: Math.max(prev.afterId, page.nextAfterId, lastNewId),
    },
    hasNew: true,
  };
}

export function mergeOlder(prev: EmailsData | undefined, page: EmailListResult): EmailsData {
  if (prev === undefined) return dataFromLatestPage(page);
  const byId = new Map<number, EmailSummary>();
  for (const item of page.items) byId.set(item.id, item);
  for (const item of prev.items) byId.set(item.id, item);
  return {
    items: Array.from(byId.values()).sort((a, b) => a.id - b.id),
    afterId: prev.afterId,
    beforeId: page.nextBeforeId ?? prev.beforeId,
    hasMoreBefore: page.hasMoreBefore,
  };
}

export interface UseEmailsResult {
  emails: EmailSummary[];
  isLoading: boolean;
  error: Error | null;
  hasMoreBefore: boolean;
  isLoadingOlder: boolean;
  loadOlder: () => Promise<void>;
  refresh: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
  deleteEmail: (id: number) => Promise<void>;
  clearMailbox: () => Promise<{ deletedCount: number }>;
}

export function useEmails(mailbox: string, options: UseEmailsOptions = {}): UseEmailsResult {
  const autoRefresh = options.autoRefresh === true;
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["emails", mailbox] as const, [mailbox]);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const pollStateRef = useRef<PollingState>(createPollingState());
  const timerRef = useRef<number | null>(null);
  const afterIdRef = useRef(0);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const fetchLatest = useCallback(async (): Promise<EmailsData> => {
    if (mailbox === "") return emptyEmailsData();
    const page = await api.get<EmailListResult>(withQuery("/api/emails", { mailbox, limit: PAGE_LIMIT }));
    return dataFromLatestPage(page);
  }, [mailbox]);

  const query = useQuery<EmailsData, Error>({
    queryKey,
    queryFn: fetchLatest,
    enabled: mailbox !== "",
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useEffect(() => {
    if (query.data !== undefined) afterIdRef.current = query.data.afterId;
  }, [query.data]);

  useEffect(() => {
    if (mailbox === "") return;
    const existing = queryClient.getQueryData<EmailsData>(queryKey);
    afterIdRef.current = existing?.afterId ?? 0;
    pollStateRef.current = createPollingState({ paused: document.hidden });
    let cancelled = false;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    async function runIncremental(): Promise<{ hasNew: boolean; hasMoreAfter: boolean }> {
      const afterId = afterIdRef.current;
      const page = await api.get<EmailListResult>(
        withQuery("/api/emails", {
          mailbox,
          after_id: afterId > 0 ? afterId : undefined,
          limit: PAGE_LIMIT,
        }),
      );
      if (cancelled) return { hasNew: false, hasMoreAfter: false };
      const prev = queryClient.getQueryData<EmailsData>(queryKey);
      const merged = mergeIncremental(prev, page);
      queryClient.setQueryData<EmailsData>(queryKey, merged.data);
      afterIdRef.current = merged.data.afterId;
      return { hasNew: merged.hasNew, hasMoreAfter: page.hasMoreAfter };
    }

    async function runIncrementalBatches(): Promise<void> {
      const first = await runIncremental();
      if (!first.hasMoreAfter) return;
      for (let batch = 1; batch < MAX_INCREMENTAL_BATCHES; batch += 1) {
        if (cancelled) return;
        const next = await runIncremental();
        if (!next.hasMoreAfter) return;
      }
    }

    function schedule(): void {
      clearTimer();
      if (cancelled || !autoRefresh || pollStateRef.current.paused) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void pollOnce();
      }, AUTO_REFRESH_INTERVAL_MS);
    }

    async function pollOnce(): Promise<void> {
      if (cancelled || !autoRefresh || pollStateRef.current.paused) return;
      if (queryClient.getQueryData<EmailsData>(queryKey) === undefined) {
        schedule();
        return;
      }
      try {
        await runIncrementalBatches();
      } catch {
        // 自动刷新失败时静默等待下一个周期重试。
      }
      schedule();
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        pollStateRef.current = setPollingPaused(pollStateRef.current, true);
        clearTimer();
        return;
      }
      pollStateRef.current = setPollingPaused(pollStateRef.current, false);
      if (autoRefresh) void pollOnce();
    };

    refreshRef.current = async () => {
      clearTimer();
      try {
        if (queryClient.getQueryData<EmailsData>(queryKey) === undefined) {
          const next = await queryClient.fetchQuery<EmailsData>({
            queryKey,
            queryFn: fetchLatest,
            staleTime: 0,
          });
          if (!cancelled) afterIdRef.current = next.afterId;
          return;
        }
        await runIncrementalBatches();
      } finally {
        schedule();
      }
    };

    if (autoRefresh) {
      document.addEventListener("visibilitychange", onVisibilityChange);
      const current = queryClient.getQueryData<EmailsData>(queryKey);
      if (current !== undefined && !document.hidden) void pollOnce();
      else schedule();
    }

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [mailbox, queryClient, queryKey, fetchLatest, autoRefresh]);

  const markReadMutation = useMutation<{ id: number; isRead: true }, Error, number>({
    mutationFn: (id) => api.post<{ id: number; isRead: true }>(`/api/emails/${id}/read`),
    onSuccess: (result) => {
      queryClient.setQueryData<EmailsData>(queryKey, (prev) => {
        if (prev === undefined) return prev;
        return {
          ...prev,
          items: prev.items.map((item) => (item.id === result.id ? { ...item, isRead: true } : item)),
        };
      });
      queryClient.setQueryData<EmailDetail>(["email", result.id], (prev) =>
        prev === undefined ? prev : { ...prev, isRead: true },
      );
      void queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] });
    },
  });

  const deleteMutation = useMutation<{ deleted: true }, Error, number>({
    mutationFn: (id) => api.delete<{ deleted: true }>(`/api/emails/${id}`),
    onSuccess: (_result, id) => {
      queryClient.setQueryData<EmailsData>(queryKey, (prev) => {
        if (prev === undefined) return prev;
        return { ...prev, items: prev.items.filter((item) => item.id !== id) };
      });
      queryClient.removeQueries({ queryKey: ["email", id], exact: true });
      void queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["quota"] });
    },
  });

  const clearMutation = useMutation<{ deletedCount: number }, Error, void>({
    mutationFn: () => api.delete<{ deletedCount: number }>(withQuery("/api/emails", { mailbox })),
    onSuccess: () => {
      queryClient.setQueryData<EmailsData>(queryKey, (prev) => ({
        items: [],
        afterId: prev?.afterId ?? 0,
        beforeId: null,
        hasMoreBefore: false,
      }));
      void queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["quota"] });
    },
  });

  const loadOlder = useCallback(async (): Promise<void> => {
    const current = queryClient.getQueryData<EmailsData>(queryKey);
    if (mailbox === "" || current === undefined || !current.hasMoreBefore || current.beforeId === null) return;
    setIsLoadingOlder(true);
    try {
      const page = await api.get<EmailListResult>(
        withQuery("/api/emails", { mailbox, before_id: current.beforeId, limit: PAGE_LIMIT }),
      );
      queryClient.setQueryData<EmailsData>(queryKey, (prev) => mergeOlder(prev, page));
    } finally {
      setIsLoadingOlder(false);
    }
  }, [mailbox, queryClient, queryKey]);

  return {
    emails: query.data?.items ?? [],
    isLoading: query.isLoading,
    error: query.isError ? query.error : null,
    hasMoreBefore: query.data?.hasMoreBefore ?? false,
    isLoadingOlder,
    loadOlder,
    refresh: () => refreshRef.current(),
    markRead: async (id: number) => {
      await markReadMutation.mutateAsync(id);
    },
    deleteEmail: async (id: number) => {
      await deleteMutation.mutateAsync(id);
    },
    clearMailbox: () => clearMutation.mutateAsync(),
  };
}

export function useEmailDetail(id: number | null): UseQueryResult<EmailDetail, Error> {
  return useQuery({
    queryKey: ["email", id],
    queryFn: id === null ? skipToken : () => api.get<EmailDetail>(`/api/emails/${id}`),
  });
}
