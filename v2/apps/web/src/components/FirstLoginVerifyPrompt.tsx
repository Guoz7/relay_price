import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { X } from "lucide-react";
import { appStore, useAppStore } from "../lib/store";

const STORAGE_PREFIX = "rp_first_login_prompt_v1:";
const COOLDOWN_MS = 14 * 24 * 3600 * 1000;
const SHOW_DELAY_MS = 400;
const LOGIN_COMPLETED_EVENT = "rp:login-completed";
const DISPOSABLE_VERIFY_HREF = "/verify?mode=disposable";

const BLOCKED_ROUTE_PREFIXES = [
  "/admin",
  "/submit",
  "/business",
  "/merchant",
  "/verify",
  "/advertise",
  "/playground",
] as const;

export interface FirstLoginPromptPref {
  permanentDismiss?: boolean;
  contributed?: boolean;
  lastDismissedAt?: number;
  lastShownAt?: number;
  shownCount?: number;
}

interface LoginCompletedDetail {
  username?: string;
  isRegister?: boolean;
}

const memoryFallbackPrefs = new Map<string, FirstLoginPromptPref>();

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function getStorageKey(username: string): string {
  return `${STORAGE_PREFIX}${fnv1aHash(username.trim().toLowerCase())}`;
}

function readPromptPref(username: string): FirstLoginPromptPref {
  const key = getStorageKey(username);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return memoryFallbackPrefs.get(key) ?? {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as FirstLoginPromptPref;
    }
  } catch {
    return memoryFallbackPrefs.get(key) ?? {};
  }
  return {};
}

function writePromptPref(username: string, patch: Partial<FirstLoginPromptPref>): void {
  const key = getStorageKey(username);
  const next: FirstLoginPromptPref = { ...readPromptPref(username), ...patch };
  memoryFallbackPrefs.set(key, next);
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Ignore private-mode / quota errors; in-memory map still prevents repeat prompts in this session.
  }
}

function isBlockedRoute(pathname: string): boolean {
  const clean = pathname.trim().toLowerCase().replace(/\/+$/, "") || "/";
  return BLOCKED_ROUTE_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

function canShowPromptForUser(expectedUsername?: string): string | null {
  if (typeof window === "undefined") return null;
  const snap = appStore.getSnapshot();
  const activeUsername = (snap.authUser?.username || "").trim().toLowerCase();
  if (!snap.authToken || !activeUsername) return null;

  const cleanExpected = (expectedUsername || "").trim().toLowerCase();
  if (cleanExpected && cleanExpected !== activeUsername) return null;

  if (snap.authUser?.isAdmin || activeUsername.startsWith("admin")) return null;
  if (isBlockedRoute(window.location.pathname)) return null;
  if (
    snap.inquiryModalOpen ||
    snap.configModalOpen ||
    snap.authModalOpen ||
    snap.cmdOpen ||
    snap.workspaceOpen ||
    snap.keyTester !== null ||
    snap.realShowcase !== null ||
    snap.extInstallModalOpen ||
    snap.pendingAuthAction !== null
  ) {
    return null;
  }

  const pref = readPromptPref(activeUsername);
  const now = Date.now();
  if (pref.permanentDismiss === true) return null;
  if (pref.contributed === true) return null;
  if (typeof pref.lastDismissedAt === "number" && now - pref.lastDismissedAt < COOLDOWN_MS) {
    return null;
  }
  if (
    typeof pref.shownCount === "number" &&
    pref.shownCount >= 1 &&
    (typeof pref.lastShownAt !== "number" || now - pref.lastShownAt < COOLDOWN_MS)
  ) {
    return null;
  }

  return activeUsername;
}

export function FirstLoginVerifyPrompt() {
  const [location, setLocation] = useLocation();
  const {
    authToken,
    authUser,
    inquiryModalOpen,
    configModalOpen,
    authModalOpen,
    cmdOpen,
    workspaceOpen,
    keyTester,
    realShowcase,
    extInstallModalOpen,
  } = useAppStore();

  const [visible, setVisible] = useState(false);
  const [entered, setEntered] = useState(false);
  const [promptOwner, setPromptOwner] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const delayTimerRef = useRef<number | null>(null);
  const pendingOwnerRef = useRef<string | null>(null);

  const clearPendingTimer = useCallback(() => {
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
    pendingOwnerRef.current = null;
  }, []);

  const restoreFocus = useCallback(() => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected && typeof prev.focus === "function") {
      prev.focus();
    }
  }, []);

  const hidePrompt = useCallback(
    (shouldRestoreFocus: boolean) => {
      clearPendingTimer();
      setVisible(false);
      setEntered(false);
      setPromptOwner(null);
      if (shouldRestoreFocus) {
        restoreFocus();
      } else {
        previousFocusRef.current = null;
      }
    },
    [clearPendingTimer, restoreFocus],
  );

  const handleDismissCooldown = useCallback(() => {
    if (promptOwner) {
      writePromptPref(promptOwner, { lastDismissedAt: Date.now() });
    }
    hidePrompt(true);
  }, [hidePrompt, promptOwner]);

  const handlePermanentDismiss = useCallback(() => {
    if (promptOwner) {
      writePromptPref(promptOwner, {
        permanentDismiss: true,
        lastDismissedAt: Date.now(),
      });
    }
    hidePrompt(true);
  }, [hidePrompt, promptOwner]);

  const handleOpenDisposable = useCallback(() => {
    if (promptOwner) {
      writePromptPref(promptOwner, { lastDismissedAt: Date.now() });
    }
    hidePrompt(false);
    setLocation(DISPOSABLE_VERIFY_HREF);
  }, [hidePrompt, promptOwner, setLocation]);

  // Listen for decoupled login completion events dispatched after AuthModal closes.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const onLoginCompleted = (ev: Event) => {
      const detail = (ev as CustomEvent<LoginCompletedDetail>).detail;
      const eligibleUser = canShowPromptForUser(detail?.username);
      if (!eligibleUser) return;

      clearPendingTimer();
      pendingOwnerRef.current = eligibleUser;
      delayTimerRef.current = window.setTimeout(() => {
        delayTimerRef.current = null;
        pendingOwnerRef.current = null;

        const verifiedUser = canShowPromptForUser(eligibleUser);
        if (!verifiedUser) return;

        const pref = readPromptPref(verifiedUser);
        const now = Date.now();
        writePromptPref(verifiedUser, {
          shownCount: (pref.shownCount ?? 0) + 1,
          lastShownAt: now,
        });

        previousFocusRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setPromptOwner(verifiedUser);
        setEntered(false);
        setVisible(true);
      }, SHOW_DELAY_MS);
    };

    window.addEventListener(LOGIN_COMPLETED_EVENT, onLoginCompleted);
    return () => {
      window.removeEventListener(LOGIN_COMPLETED_EVENT, onLoginCompleted);
      clearPendingTimer();
    };
  }, [clearPendingTimer]);

  // Smooth slide-in + initial focus for keyboard accessibility (without blocking clicks).
  useEffect(() => {
    if (!visible) return;
    const rafId = window.requestAnimationFrame(() => {
      setEntered(true);
      dialogRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [visible]);

  // Escape closes cleanly and restores previous focus.
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleDismissCooldown();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, handleDismissCooldown]);

  // Immediately hide and cancel timers on logout, account switch, blocked route, or modal open.
  useEffect(() => {
    const activeUsername = authToken && authUser?.username ? authUser.username.trim().toLowerCase() : null;
    const blocked =
      !activeUsername ||
      isBlockedRoute(location) ||
      inquiryModalOpen ||
      configModalOpen ||
      authModalOpen ||
      cmdOpen ||
      workspaceOpen ||
      keyTester !== null ||
      realShowcase !== null ||
      extInstallModalOpen;

    if (pendingOwnerRef.current && (blocked || activeUsername !== pendingOwnerRef.current)) {
      clearPendingTimer();
    }
    if (visible && (blocked || !promptOwner || activeUsername !== promptOwner)) {
      hidePrompt(false);
    }
  }, [
    authToken,
    authUser?.username,
    location,
    inquiryModalOpen,
    configModalOpen,
    authModalOpen,
    cmdOpen,
    workspaceOpen,
    keyTester,
    realShowcase,
    extInstallModalOpen,
    visible,
    promptOwner,
    clearPendingTimer,
    hidePrompt,
  ]);

  if (!visible || !promptOwner) return null;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-label="一次性脱敏测 Key 提示"
      aria-modal="false"
      tabIndex={-1}
      className={`fixed bottom-4 right-4 left-4 z-[55] max-w-[360px] rounded-xl border border-slate-200/90 bg-white/95 p-4 shadow-lg backdrop-blur-md outline-none transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none motion-reduce:translate-y-0 motion-reduce:opacity-100 sm:left-auto dark:border-slate-800 dark:bg-slate-900/95 ${
        entered ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0"
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <h3 className="text-[13px] font-semibold leading-snug text-slate-900 dark:text-white">
          试试一次性脱敏测 Key（不存密码本）
        </h3>
        <button
          type="button"
          onClick={handleDismissCooldown}
          aria-label="关闭提示"
          className="-mr-1 -mt-1 shrink-0 rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
        测完立即可看首字耗时与状态；如愿匿名共享本次脱敏指标，可与近 7 天社区观察对比。
      </p>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={handleOpenDisposable}
          className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1 dark:focus-visible:ring-offset-slate-900"
        >
          打开一次性沙箱
        </button>
        <button
          type="button"
          onClick={handlePermanentDismiss}
          className="inline-flex items-center justify-center rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          不再提示
        </button>
      </div>
    </div>
  );
}
