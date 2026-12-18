import { QueryClient } from "@tanstack/react-query";
import { ApiError, setUnauthorizedHandler } from "./api.ts";

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        retry: shouldRetryQuery,
      },
    },
  });
}

export const queryClient = createQueryClient();

setUnauthorizedHandler(() => {
  queryClient.clear();
  if (typeof window !== "undefined" && window.location.pathname !== "/login") {
    window.location.assign("/login");
  }
});
