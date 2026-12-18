import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, QueryClient, UseInfiniteQueryResult, UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { api, withQuery } from "../lib/api.ts";
import type {
  DomainsResponse,
  MailboxBatchInput,
  MailboxBatchResult,
  MailboxBindingPatch,
  MailboxBindingResponse,
  MailboxCreateResponse,
  MailboxMetadataPatch,
  MailboxPasswordResponse,
  ManagedMailbox,
  ManagedMailboxesPage,
  ManagedMailboxFilters,
  MyMailboxesPage,
  Quota,
} from "../types.ts";

const PAGE_LIMIT = 50;

async function invalidateMailboxData(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] }),
    queryClient.invalidateQueries({ queryKey: ["mailboxes"] }),
    queryClient.invalidateQueries({ queryKey: ["quota"] }),
    queryClient.invalidateQueries({ queryKey: ["admin-stats"] }),
  ]);
}

export function useDomains(): UseQueryResult<string[], Error> {
  return useQuery({
    queryKey: ["domains"],
    queryFn: async () => {
      const data = await api.get<DomainsResponse>("/api/domains");
      return data.domains;
    },
  });
}

export function useQuota(): UseQueryResult<Quota, Error> {
  return useQuery({
    queryKey: ["quota"],
    queryFn: () => api.get<Quota>("/api/me/quota"),
  });
}

export function useMyMailboxes(query: string): UseInfiniteQueryResult<
  InfiniteData<MyMailboxesPage, string | null>,
  Error
> {
  return useInfiniteQuery({
    queryKey: ["my-mailboxes", query],
    queryFn: ({ pageParam }) =>
      api.get<MyMailboxesPage>(withQuery("/api/my/mailboxes", { query, cursor: pageParam, limit: PAGE_LIMIT })),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export function useManagedMailboxes(filters: ManagedMailboxFilters): UseInfiniteQueryResult<
  InfiniteData<ManagedMailboxesPage, number | null>,
  Error
> {
  return useInfiniteQuery({
    queryKey: ["mailboxes", filters],
    queryFn: ({ pageParam }) =>
      api.get<ManagedMailboxesPage>(
        withQuery("/api/mailboxes", {
          query: filters.query,
          userFilter: filters.userFilter,
          domain: filters.domain,
          loginFilter: filters.loginFilter,
          favoriteFilter: filters.favoriteFilter,
          forwardFilter: filters.forwardFilter,
          cursor: pageParam,
          limit: PAGE_LIMIT,
        }),
      ),
    initialPageParam: null as number | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export function useCreateMailboxes(): UseMutationResult<MailboxCreateResponse, Error, string[], unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (addresses: string[]) => api.post<MailboxCreateResponse>("/api/mailboxes", { addresses }),
    onSuccess: async () => {
      await Promise.all([
        invalidateMailboxData(queryClient),
        queryClient.invalidateQueries({ queryKey: ["users"] }),
      ]);
    },
  });
}

export interface UpdateMailboxVariables {
  id: number;
  patch: MailboxMetadataPatch;
}

export function useUpdateMailbox(): UseMutationResult<ManagedMailbox, Error, UpdateMailboxVariables, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: UpdateMailboxVariables) =>
      api.patch<ManagedMailbox>(`/api/mailboxes/${id}`, patch),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] }),
        queryClient.invalidateQueries({ queryKey: ["mailboxes"] }),
      ]);
    },
  });
}

export interface SetMailboxPasswordVariables {
  id: number;
  password: string;
}

export function useSetMailboxPassword(): UseMutationResult<
  MailboxPasswordResponse,
  Error,
  SetMailboxPasswordVariables,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, password }: SetMailboxPasswordVariables) =>
      api.post<MailboxPasswordResponse>(`/api/mailboxes/${id}/password`, { password }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] }),
        queryClient.invalidateQueries({ queryKey: ["mailboxes"] }),
      ]);
    },
  });
}

export function useResetMailboxPassword(): UseMutationResult<MailboxPasswordResponse, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<MailboxPasswordResponse>(`/api/mailboxes/${id}/reset-password`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] }),
        queryClient.invalidateQueries({ queryKey: ["mailboxes"] }),
      ]);
    },
  });
}

export interface UpdateMailboxBindingVariables {
  id: number;
  patch: MailboxBindingPatch;
}

export function useUpdateMailboxBinding(): UseMutationResult<
  MailboxBindingResponse,
  Error,
  UpdateMailboxBindingVariables,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: UpdateMailboxBindingVariables) =>
      api.patch<MailboxBindingResponse>(`/api/my/mailboxes/${id}/binding`, patch),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] }),
        queryClient.invalidateQueries({ queryKey: ["mailboxes"] }),
      ]);
    },
  });
}

export function useDeleteMailbox(): UseMutationResult<{ deleted: true }, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<{ deleted: true }>(`/api/mailboxes/${id}`),
    onSuccess: async () => {
      await Promise.all([
        invalidateMailboxData(queryClient),
        queryClient.invalidateQueries({ queryKey: ["users"] }),
        queryClient.invalidateQueries({ queryKey: ["emails"] }),
        queryClient.invalidateQueries({ queryKey: ["email"] }),
        queryClient.invalidateQueries({ queryKey: ["sent"] }),
        queryClient.invalidateQueries({ queryKey: ["sent-detail"] }),
      ]);
    },
  });
}

export function useBatchMailboxes(): UseMutationResult<MailboxBatchResult, Error, MailboxBatchInput, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: MailboxBatchInput) => api.post<MailboxBatchResult>("/api/mailboxes/batch", input),
    onSuccess: async () => {
      await Promise.all([
        invalidateMailboxData(queryClient),
        queryClient.invalidateQueries({ queryKey: ["users"] }),
        queryClient.invalidateQueries({ queryKey: ["emails"] }),
        queryClient.invalidateQueries({ queryKey: ["sent"] }),
      ]);
    },
  });
}
