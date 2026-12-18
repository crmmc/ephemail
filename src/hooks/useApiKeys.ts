import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { api } from "../lib/api.ts";
import type { ApiKey, ApiKeysResponse, CreatedApiKey } from "../types.ts";

export function useApiKeys(): UseQueryResult<ApiKey[], Error> {
  return useQuery({
    queryKey: ["api-keys"],
    queryFn: async () => {
      const data = await api.get<ApiKeysResponse>("/api/api-keys");
      return data.items;
    },
  });
}

export function useCreateApiKey(): UseMutationResult<CreatedApiKey, Error, string, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.post<CreatedApiKey>("/api/api-keys", { name }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });
}

export function useRevokeApiKey(): UseMutationResult<{ deleted: true }, Error, number, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<{ deleted: true }>(`/api/api-keys/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });
}
