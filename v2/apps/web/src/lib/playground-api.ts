import type {
  PlaygroundConfigResponse,
  PlaygroundRunRequest,
  PlaygroundRunResponse,
} from "@relay/shared";

const PLAYGROUND_BASE = "/api/v1/playground";

export class PlaygroundApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = "playground_error") {
    super(message);
    this.name = "PlaygroundApiError";
    this.status = status;
    this.code = code;
  }
}

interface RawErrorPayload {
  ok?: boolean;
  error?: string;
  message?: string;
}

let sessionPingInflight: Promise<void> | null = null;

async function ensureEdgeSession(): Promise<void> {
  if (!sessionPingInflight) {
    sessionPingInflight = fetch("/api/v1/session/ping", {
      method: "GET",
      credentials: "same-origin",
      headers: { "X-RP-Client": "web-v2" },
    })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        sessionPingInflight = null;
      });
  }
  return sessionPingInflight;
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function formatChineseError(status: number, data: RawErrorPayload | null): { code: string; message: string } {
  const code = (data?.error && String(data.error)) || `http_${status}`;
  const rawMsg = data?.message ? String(data.message).trim() : "";

  if (status === 429) {
    return {
      code,
      message:
        rawMsg && hasCjk(rawMsg)
          ? rawMsg
          : "本小时免费实测次数已达上限（每 IP 每小时限 3 次），请稍后再试，或立即切换「自带 Key 即时横向对比」不限次数实测。",
    };
  }

  if (status === 503) {
    if (rawMsg && hasCjk(rawMsg)) {
      return { code, message: rawMsg };
    }
    if (code === "sandbox_pool_unconfigured") {
      return {
        code,
        message:
          "平台限额体验密钥尚未绑定上线，您可一键切换至「自带 Key 即时横向对比（零存储）」体验完整多渠道实测。",
      };
    }
    if (code === "daily_budget_exhausted" || code.includes("budget")) {
      return {
        code,
        message:
          "今日平台免费体验通道预算已用完（次日 UTC 00:00 自动重置），您可切换「自带 Key 即时横向对比」立即测速。",
      };
    }
    return {
      code,
      message: "平台免费实测通道暂不可用（503），请稍后重试或切换「自带 Key 即时横向对比」。",
    };
  }

  if (status === 400) {
    if (rawMsg && hasCjk(rawMsg)) {
      return { code, message: rawMsg };
    }
    if (code.includes("turnstile")) {
      return {
        code,
        message: "人机验证未通过或已过期，请重新完成 Cloudflare Turnstile 验证后再试。",
      };
    }
    if (code.includes("ssrf") || code.includes("private") || code.includes("host")) {
      return {
        code,
        message: "安全拦截：禁止填写入内网、本机或保留地址，请填写公网可访问的 HTTPS 中转站地址。",
      };
    }
    return {
      code,
      message: "实测参数校验未通过（400），请检查测试片段长度（4–600 字）、站点地址格式（需含 https://）及 API Key 是否完整。",
    };
  }

  if (status === 403) {
    return {
      code,
      message:
        rawMsg && hasCjk(rawMsg)
          ? rawMsg
          : "请求被边缘安全策略拦截（403），请刷新当前页面后再试。",
    };
  }

  return {
    code,
    message:
      rawMsg && hasCjk(rawMsg)
        ? rawMsg
        : `实测请求失败（HTTP ${status}），请稍后重试。`,
  };
}

async function playgroundFetch<T>(url: string, init?: RequestInit, retried = false): Promise<T> {
  const headers = new Headers(init?.headers || undefined);
  if (!headers.has("X-RP-Client")) {
    headers.set("X-RP-Client", "web-v2");
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: "same-origin",
      headers,
    });
  } catch (err) {
    if (!retried && (!init?.method || init.method === "GET")) {
      await new Promise((r) => setTimeout(r, 250));
      return playgroundFetch<T>(url, init, true);
    }
    const raw = err instanceof Error ? err.message : String(err || "");
    const friendly = /failed to fetch|load failed|networkerror|network request failed/i.test(raw)
      ? "网络连接暂时中断，无法连接实测接口，请检查网络或代理后重试。"
      : raw || "网络请求失败，请稍后重试。";
    throw new PlaygroundApiError(friendly, 0, "network_error");
  }

  const data = (await res.json().catch(() => null)) as (T & RawErrorPayload) | null;

  if (
    !retried &&
    res.status === 403 &&
    data &&
    (data.error === "session_required" || data.error === "session_expired")
  ) {
    await ensureEdgeSession();
    return playgroundFetch<T>(url, init, true);
  }

  if (!res.ok || !data || data.ok === false) {
    const { code, message } = formatChineseError(res.status, data);
    throw new PlaygroundApiError(message, res.status, code);
  }

  return data;
}

/**
 * Fetches live L1 Playground configuration: flagship models, anti-abuse templates,
 * configured sandbox channels, remaining daily budgets, and Turnstile status.
 */
export function fetchPlaygroundConfig(): Promise<PlaygroundConfigResponse> {
  return playgroundFetch<PlaygroundConfigResponse>(`${PLAYGROUND_BASE}/config`, {
    method: "GET",
    headers: { "X-RP-Client": "web-v2" },
  });
}

/**
 * Executes a real parallel multi-channel comparison run in either platform_pool
 * (zero-registration free quota) or byok (zero-storage user keys) mode.
 */
export function runPlaygroundCompare(payload: PlaygroundRunRequest): Promise<PlaygroundRunResponse> {
  return playgroundFetch<PlaygroundRunResponse>(`${PLAYGROUND_BASE}/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-RP-Client": "web-v2",
    },
    body: JSON.stringify(payload),
  });
}
