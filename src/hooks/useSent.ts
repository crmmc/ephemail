import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, UseInfiniteQueryResult, UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { api, withQuery } from "../lib/api.ts";
import type {
  ResendStatusResponse,
  SendEmailInput,
  SendEmailResponse,
  SentActionResponse,
  SentDetail,
  SentListPage,
} from "../types.ts";

const PAGE_LIMIT = 50;

export function useSentEmails(mailbox: string): UseInfiniteQueryResult<
  InfiniteData<SentListPage, number | null>,
  Error
> {
  return useInfiniteQuery({
    queryKey: ["sent", mailbox],
    queryFn: ({ pageParam }) =>
      api.get<SentListPage>(withQuery("/api/sent", { mailbox, cursor: pageParam, limit: PAGE_LIMIT })),
    initialPageParam: null as number | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: mailbox !== "",
  });
}

export function useSentDetail(id: number | null): UseQueryResult<SentDetail, Error> {
  return useQuery({
    queryKey: ["sent-detail", id],
    queryFn: id === null ? skipToken : () => api.get<SentDetail>(`/api/sent/${id}`),
  });
}

export function useSendEmail(): UseMutationResult<SendEmailResponse, Error, SendEmailInput, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SendEmailInput) => api.post<SendEmailResponse>("/api/send", input),
    onSuccess: async (data) => {
      queryClient.setQueryData(["sent-detail", data.sent.id], data.sent);
      await queryClient.invalidateQueries({ queryKey: ["sent"] });
    },
  });
}

export function useDeleteSent(): UseMutationResult<{ deleted: true }, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<{ deleted: true }>(`/api/sent/${id}`),
    onSuccess: async (_data, id) => {
      queryClient.removeQueries({ queryKey: ["sent-detail", id] });
      await queryClient.invalidateQueries({ queryKey: ["sent"] });
    },
  });
}

export function useResendStatus(): UseMutationResult<ResendStatusResponse, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.get<ResendStatusResponse>(`/api/send/${id}`),
    onSuccess: (data) => {
      queryClient.setQueryData(["sent-detail", data.sent.id], data.sent);
    },
  });
}

export interface RescheduleSentVariables {
  id: number;
  scheduledAt: number;
}

export function useRescheduleSent(): UseMutationResult<SentActionResponse, Error, RescheduleSentVariables, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, scheduledAt }: RescheduleSentVariables) =>
      api.patch<SentActionResponse>(`/api/send/${id}`, { scheduledAt }),
    onSuccess: async (data) => {
      queryClient.setQueryData(["sent-detail", data.sent.id], data.sent);
      await queryClient.invalidateQueries({ queryKey: ["sent"] });
    },
  });
}

export function useCancelSent(): UseMutationResult<SentActionResponse, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<SentActionResponse>(`/api/send/${id}/cancel`),
    onSuccess: async (data) => {
      queryClient.setQueryData(["sent-detail", data.sent.id], data.sent);
      await queryClient.invalidateQueries({ queryKey: ["sent"] });
    },
  });
}
