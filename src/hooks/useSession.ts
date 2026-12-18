import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { api } from "../lib/api.ts";
import type {
  LoginInput,
  MailboxSelfPasswordResponse,
  SessionData,
  SessionResponse,
} from "../types.ts";

export function useSession(): UseQueryResult<SessionResponse, Error> {
  return useQuery({
    queryKey: ["session"],
    queryFn: () => api.get<SessionResponse>("/api/session"),
  });
}

export function useLogin(): UseMutationResult<SessionData, Error, LoginInput, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => api.post<SessionData>("/api/login", input),
    onSuccess: (data) => {
      queryClient.removeQueries();
      queryClient.setQueryData<SessionResponse>(["session"], { authenticated: true, ...data });
    },
  });
}

export function useLogout(): UseMutationResult<{ loggedOut: true }, Error, void, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ loggedOut: true }>("/api/logout"),
    onSuccess: () => {
      queryClient.removeQueries();
      queryClient.setQueryData<SessionResponse>(["session"], { authenticated: false });
    },
  });
}

export interface ChangeMailboxPasswordInput {
  currentPassword: string;
  newPassword: string;
}

export function useUpdateMailboxPassword(): UseMutationResult<
  MailboxSelfPasswordResponse,
  Error,
  ChangeMailboxPasswordInput,
  unknown
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ChangeMailboxPasswordInput) =>
      api.post<MailboxSelfPasswordResponse>("/api/mailbox/password", input),
    onSuccess: (data) => {
      queryClient.setQueryData<SessionResponse>(["session"], data.session);
    },
  });
}
