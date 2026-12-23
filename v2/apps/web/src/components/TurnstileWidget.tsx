import { useEffect, useRef, useState } from "react";
import { RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          theme?: "light" | "dark" | "auto";
          size?: "normal" | "compact" | "flexible";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TURNSTILE_SCRIPT_SELECTOR = 'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]';
let scriptLoadPromise: Promise<void> | null = null;

function loadTurnstileScript(forceReload = false): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();

  if (forceReload) {
    scriptLoadPromise = null;
    document.querySelectorAll<HTMLScriptElement>(TURNSTILE_SCRIPT_SELECTOR).forEach((el) => el.remove());
  }

  if (scriptLoadPromise) return scriptLoadPromise;

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(TURNSTILE_SCRIPT_SELECTOR);
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      if (existing.dataset.turnstileState === "loading") {
        existing.addEventListener(
          "load",
          () => {
            if (window.turnstile) {
              resolve();
            } else {
              existing.remove();
              scriptLoadPromise = null;
              reject(new Error("Turnstile script loaded without global"));
            }
          },
          { once: true },
        );
        existing.addEventListener(
          "error",
          () => {
            existing.remove();
            scriptLoadPromise = null;
            reject(new Error("Turnstile script failed"));
          },
          { once: true },
        );
        return;
      }
      // Remove stale or previously failed script tag so reload can proceed cleanly
      existing.remove();
    }

    const s = document.createElement("script");
    s.src = TURNSTILE_SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.dataset.turnstileState = "loading";
    s.onload = () => {
      if (window.turnstile) {
        s.dataset.turnstileState = "loaded";
        resolve();
      } else {
        s.remove();
        scriptLoadPromise = null;
        reject(new Error("Turnstile script loaded without global"));
      }
    };
    s.onerror = () => {
      s.remove();
      scriptLoadPromise = null;
      reject(new Error("Turnstile script load failed"));
    };
    document.head.appendChild(s);
  });

  return scriptLoadPromise;
}

interface TurnstileWidgetProps {
  sitekey: string;
  action: "signup" | "login";
  resetNonce: number;
  onToken: (token: string | null) => void;
}

export function TurnstileWidget({ sitekey, action, resetNonce, onToken }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  const [loadErr, setLoadErr] = useState(false);
  const [verified, setVerified] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [isDark, setIsDark] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );

  useEffect(() => {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadErr(false);
    setVerified(false);
    onTokenRef.current(null);

    void loadTurnstileScript(retryNonce > 0)
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        containerRef.current.innerHTML = "";
        try {
          widgetIdRef.current = window.turnstile.render(containerRef.current, {
            sitekey,
            action,
            theme: isDark ? "dark" : "light",
            size: "flexible",
            callback: (token: string) => {
              if (cancelled) return;
              setVerified(true);
              setLoadErr(false);
              onTokenRef.current(token);
            },
            "expired-callback": () => {
              if (cancelled) return;
              setVerified(false);
              onTokenRef.current(null);
            },
            "error-callback": () => {
              if (cancelled) return;
              setVerified(false);
              setLoadErr(true);
              onTokenRef.current(null);
            },
          });
        } catch {
          if (!cancelled) {
            setLoadErr(true);
            onTokenRef.current(null);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadErr(true);
          onTokenRef.current(null);
        }
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore cleanup errors
        }
      }
      widgetIdRef.current = null;
    };
  }, [sitekey, action, retryNonce, isDark]);

  // Single-use token lifecycle: reset widget after each submission attempt
  useEffect(() => {
    if (resetNonce === 0) return;
    setVerified(false);
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        setLoadErr(true);
      }
    }
  }, [resetNonce]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-600 dark:text-slate-300">人机安全验证（Cloudflare Turnstile）</span>
        {verified && (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" /> 验证通过
          </span>
        )}
      </div>
      <div
        ref={containerRef}
        className="min-h-[65px] w-full overflow-hidden rounded-xl border border-slate-200/90 bg-slate-50/70 p-1 dark:border-slate-800 dark:bg-slate-950/60"
      />
      {loadErr && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-amber-700 dark:text-amber-300"
        >
          <span className="inline-flex items-center gap-1">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            人机验证加载异常，请检查网络拦截插件后重试。
          </span>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-50 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950/60"
          >
            <RefreshCw className="h-3 w-3" />
            <span>重试加载验证</span>
          </button>
        </div>
      )}
    </div>
  );
}
