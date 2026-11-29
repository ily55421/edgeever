import { QueryClient } from "@tanstack/react-query";
import { isDesktopOfflineMode } from "./network-status";

export const createAppQueryClient = () => {
  // Local API requests must run even when Chromium reports no network adapters.
  const networkMode = isDesktopOfflineMode() ? "always" : "online";
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode,
        refetchOnWindowFocus: false,
        retry: 1,
        staleTime: 15_000,
      },
      mutations: { networkMode },
    },
  });
};
