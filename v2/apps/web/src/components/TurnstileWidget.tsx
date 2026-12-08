import { useEffect, useRef, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";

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
let scriptLoadPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptLoadPromise) return scriptLoadPromise;

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]`);
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Turnstile script failed")), { once: true });
      return;
    }

    const s = document.createElement("script");
    s.src = TURNSTILE_SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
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

  useEffect(() => {
    let cancelled = false;
    setLoadErr(false);
    setVerified(false);
    onTokenRef.current(null);

    void loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        containerRef.current.innerHTML = "";
        const isDark = document.documentElement.classList.contains("dark");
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
  }, [sitekey, action]);

  // Single-use token lifecycle: reset widget after each submission attempt
  useEffect(() => {
    if (resetNonce === 0) return;
    setVerified(false);
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore reset error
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
        <p className="flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          人机验证组件加载异常，请检查网络拦截插件后刷新重试。
        </p>
      )}
    </div>
  );
}
