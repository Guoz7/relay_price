import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const RELOAD_STORAGE_KEY = "rp_chunk_reload_at";
const RELOAD_COOLDOWN_MS = 15_000;

const STALE_CHUNK_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Loading chunk \d+ failed/i;

export function isStaleChunkError(err: unknown): boolean {
  if (!err) return false;
  const text =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === "string"
        ? err
        : typeof err === "object" && "message" in err
          ? String((err as { message?: unknown }).message ?? "")
          : "";
  return STALE_CHUNK_RE.test(text);
}

/**
 * Trigger a single guarded reload when an open tab references a deleted hashed asset
 * from an earlier deployment. Uses a short sessionStorage cooldown so genuine offline
 * states never infinite-loop.
 */
export function attemptChunkReloadOnce(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const now = Date.now();
    const prev = Number(window.sessionStorage.getItem(RELOAD_STORAGE_KEY) || "0");
    if (Number.isFinite(prev) && prev > 0 && now - prev < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

export function installChunkPreloadRecovery(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("vite:preloadError", (event) => {
    if (attemptChunkReloadOnce()) {
      event.preventDefault();
    }
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRecovery<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await loader();
    } catch (err) {
      if (isStaleChunkError(err) && attemptChunkReloadOnce()) {
        // Keep Suspense fallback visible while browser reloads the fresh document
        return await new Promise<{ default: T }>(() => {});
      }
      throw err;
    }
  });
}
