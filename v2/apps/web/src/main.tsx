import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { installChunkPreloadRecovery } from "./lib/chunkRecovery";
import "./index.css";

installChunkPreloadRecovery();

// Separate pointer vs keyboard focus: pointerdown marks pointer input (no ring);
// keyboard navigation keys clear it so :focus-visible rings appear.
if (typeof document !== "undefined" && typeof window !== "undefined") {
  document.documentElement.dataset.input = "pointer";

  window.addEventListener(
    "pointerdown",
    () => {
      document.documentElement.dataset.input = "pointer";
    },
    { capture: true, passive: true },
  );

  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.key === "Tab" ||
        e.key.startsWith("Arrow") ||
        e.key === "Enter" ||
        e.key === " " ||
        e.key === "Spacebar" ||
        e.key === "Escape"
      ) {
        delete document.documentElement.dataset.input;
      }
    },
    true,
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const rootEl = document.getElementById("root")!;
const isSearchCrawler =
  typeof navigator !== "undefined" &&
  /(?:googlebot|bingbot|baiduspider|yandexbot|duckduckbot|slurp)/i.test(navigator.userAgent || "");
const hasPreRenderedSsr = Boolean(rootEl.querySelector("#rp-ssr-guide, #rp-ssr-hub"));

// Preserve SSR guide/hub markup for search-engine WRS bots (their /api/v1/* fetches are blocked by anti-scraping).
if (!(isSearchCrawler && hasPreRenderedSsr)) {
  createRoot(rootEl).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}
