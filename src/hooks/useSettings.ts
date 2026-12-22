import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { api } from "../lib/api.ts";
import type { Settings, SettingsPatch } from "../types.ts";

export const DEFAULT_SETTINGS: Settings = {
  maxMessagesPerMailbox: 500,
  maxMessageSizeKb: 1024,
  maxInboundPerMinute: 10,
  apiKeyRateLimitPerMinute: 120,
  defaultViewWindowHours: 24,
  sessionExpireDays: 7,
  maxMailboxes: 10000,
  maxInboundPerMinuteGlobal: 600,
  maxSendPerMinutePerUser: 100,
  maxSendPerDayPerUser: 500,
};

export function useSettings(enabled = true): UseQueryResult<Settings, Error> {
  return useQuery({
    queryKey: ["settings"],
    queryFn: () => api.get<Settings>("/api/settings"),
    enabled,
  });
}

export function useUpdateSettings(): UseMutationResult<Settings, Error, SettingsPatch, unknown> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsPatch) => api.patch<Settings>("/api/settings", patch),
    onSuccess: (settings) => {
      queryClient.setQueryData(["settings"], settings);
    },
  });
}
