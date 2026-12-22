import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  InfiniteData,
  QueryClient,
  UseInfiniteQueryResult,
  UseMutationResult,
  UseQueryResult,
} from "@tanstack/react-query";
import { api, withQuery } from "../lib/api.ts";
import type {
  AdminStats,
  AssignMailboxesResponse,
  CreateUserInput,
  UpdateUserInput,
  UserResponse,
  UsersListPage,
} from "../types.ts";

const PAGE_LIMIT = 50;

async function invalidateUserData(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["users"] }),
    queryClient.invalidateQueries({ queryKey: ["admin-stats"] }),
  ]);
}

async function invalidateAssignmentData(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    invalidateUserData(queryClient),
    queryClient.invalidateQueries({ queryKey: ["mailboxes"] }),
    queryClient.invalidateQueries({ queryKey: ["my-mailboxes"] }),
    queryClient.invalidateQueries({ queryKey: ["quota"] }),
  ]);
}

export function useUsers(query: string, enabled = true): UseInfiniteQueryResult<
  InfiniteData<UsersListPage, number | null>,
  Error
> {
  return useInfiniteQuery({
    queryKey: ["users", query],
    queryFn: ({ pageParam }) =>
      api.get<UsersListPage>(withQuery("/api/users", { query, cursor: pageParam, limit: PAGE_LIMIT })),
    initialPageParam: null as number | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled,
  });
}

export function useAdminStats(enabled = true): UseQueryResult<AdminStats, Error> {
  return useQuery({
    queryKey: ["admin-stats"],
    queryFn: () => api.get<AdminStats>("/api/admin/stats"),
    enabled,
  });
}

export function useCreateUser(): UseMutationResult<UserResponse, Error, CreateUserInput, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateUserInput) => api.post<UserResponse>("/api/users", input),
    onSuccess: async () => {
      await invalidateUserData(queryClient);
    },
  });
}

export interface UpdateUserVariables {
  id: number;
  patch: UpdateUserInput;
}

export function useUpdateUser(): UseMutationResult<UserResponse, Error, UpdateUserVariables, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: UpdateUserVariables) => api.patch<UserResponse>(`/api/users/${id}`, patch),
    // 改密会让后端删掉该用户的全部 API 密钥，列表要跟着重拉。
    onSuccess: async (_data, { patch }) => {
      await invalidateUserData(queryClient);
      if (patch.password !== undefined) await queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });
}

export function useDeleteUser(): UseMutationResult<{ deleted: true }, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<{ deleted: true }>(`/api/users/${id}`),
    onSuccess: async () => {
      await Promise.all([
        invalidateAssignmentData(queryClient),
        queryClient.invalidateQueries({ queryKey: ["api-keys"] }),
      ]);
    },
  });
}

export interface AssignUserMailboxesVariables {
  userId: number;
  addresses: string[];
}

export function useAssignUserMailboxes(): UseMutationResult<
  AssignMailboxesResponse,
  Error,
  AssignUserMailboxesVariables,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, addresses }: AssignUserMailboxesVariables) =>
      api.post<AssignMailboxesResponse>(`/api/users/${userId}/mailboxes`, { addresses }),
    onSuccess: async () => {
      await invalidateAssignmentData(queryClient);
    },
  });
}

export interface UnbindUserMailboxVariables {
  userId: number;
  mailboxId: number;
}

export function useUnbindUserMailbox(): UseMutationResult<
  { unbound: true },
  Error,
  UnbindUserMailboxVariables,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, mailboxId }: UnbindUserMailboxVariables) =>
      api.delete<{ unbound: true }>(`/api/users/${userId}/mailboxes/${mailboxId}`),
    onSuccess: async () => {
      await invalidateAssignmentData(queryClient);
    },
  });
}
