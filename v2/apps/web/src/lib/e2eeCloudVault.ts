/**
 * Unified Zero-Knowledge Per-Domain Cloud E2EE Vault Client.
 *
 * Works identically for:
 * - Admin Procurement Vault (key derived seamlessly from verified admin secret, salt = "admin_procurement_v1")
 * - Regular User Vault (reuses user's existing PBKDF2 AES-256-GCM vaultKey from sessionStorage)
 *
 * Server (Cloudflare D1 `vault_site_items`) stores ciphertext + IV only; plaintext never leaves the browser.
 */
import {
  decryptVaultJson,
  deriveVaultKey,
  encryptVaultJson,
  loadVaultKeyFromSession,
} from "./vaultCrypto";

export interface E2eeCookieItem {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  expires?: number;
}

export interface E2eeSitePayload {
  domain: string;
  username?: string;
  email?: string;
  password?: string;
  apiKey?: string;
  keys?: Array<{ label?: string; apiKey: string; groupName?: string }>;
  cookies?: E2eeCookieItem[];
  notes?: string;
  updatedAt?: string;
}

const API_BASE =
  (typeof import.meta !== "undefined" && (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE) ||
  "/api/v1";

const ADMIN_SALT = "admin_procurement_v1";

// Strictly volatile in-memory admin E2EE handle (never written to localStorage)
let adminBearerMem: string | null = null;
let adminCustomKeyMem: CryptoKey | null = null;
let adminCustomKeyPromise: Promise<CryptoKey | null> | null = null;

export function setAdminBearerToken(bearer: string): void {
  const clean = (bearer || "").trim();
  if (clean) adminBearerMem = clean;
}

export function unlockAdminE2eeVault(passphrase: string, bearer?: string): Promise<CryptoKey | null> {
  if (bearer && bearer.trim()) adminBearerMem = bearer.trim();
  const clean = (passphrase || "").trim();
  if (!clean) return Promise.resolve(null);
  adminCustomKeyMem = null;
  adminCustomKeyPromise = deriveVaultKey(clean, ADMIN_SALT)
    .then((key) => {
      adminCustomKeyMem = key;
      return key;
    })
    .catch(() => null);
  return adminCustomKeyPromise;
}

export function clearAdminE2eeVault(): void {
  adminBearerMem = null;
  adminCustomKeyMem = null;
  adminCustomKeyPromise = null;
}

export function isAdminE2eeUnlocked(): boolean {
  return Boolean(adminBearerMem);
}

async function resolveAdminCtx(fallbackBearer: string | null): Promise<{ bearer: string; keys: CryptoKey[] } | null> {
  const bearer = adminBearerMem || fallbackBearer;
  if (!bearer) return null;
  const keys: CryptoKey[] = [];
  const customKey = adminCustomKeyMem || (adminCustomKeyPromise ? await adminCustomKeyPromise : null);
  if (customKey) keys.push(customKey);
  const sessionVaultKey = await loadVaultKeyFromSession();
  if (sessionVaultKey) keys.push(sessionVaultKey);
  if (keys.length === 0) return null;
  return { bearer, keys };
}

export async function fetchDecryptedSiteBundle(
  domain: string,
  userAuthToken: string | null,
): Promise<{ payload: E2eeSitePayload; source: "admin_e2ee" | "user_e2ee" } | null> {
  const cleanDom = (domain || "").trim().toLowerCase();
  if (!cleanDom || !cleanDom.includes(".")) return null;

  // 1. Try authenticated user's own unified per-domain E2EE Vault first (works for regular users AND admin@agentied.work!)
  if (userAuthToken) {
    const userKey = await loadVaultKeyFromSession();
    if (userKey) {
      try {
        const resp = await fetch(`${API_BASE}/auth/vault/site/${encodeURIComponent(cleanDom)}`, {
          headers: { Authorization: `Bearer ${userAuthToken}`, Accept: "application/json" },
        });
        if (resp.ok) {
          const doc = (await resp.json()) as {
            ok?: boolean;
            item?: { cipher?: string; iv?: string } | null;
          };
          if (doc?.ok && doc.item?.cipher && doc.item?.iv) {
            const payload = await decryptVaultJson<E2eeSitePayload>(userKey, doc.item.cipher, doc.item.iv);
            if (payload && typeof payload === "object") {
              return { payload, source: "user_e2ee" };
            }
          }
        }
      } catch {
        // fall through to admin procurement E2EE vault
      }
    }
  }

  // 2. Try Admin Procurement E2EE Vault (using Authorization: Bearer)
  const adminCtx = await resolveAdminCtx(userAuthToken);
  if (adminCtx) {
    try {
      const resp = await fetch(`${API_BASE}/admin/e2ee-vault/site/${encodeURIComponent(cleanDom)}`, {
        headers: { Authorization: `Bearer ${adminCtx.bearer}`, Accept: "application/json" },
      });
      if (resp.ok) {
        const doc = (await resp.json()) as {
          ok?: boolean;
          item?: { cipher?: string; iv?: string } | null;
        };
        if (doc?.ok && doc.item?.cipher && doc.item?.iv) {
          for (const key of adminCtx.keys) {
            try {
              const payload = await decryptVaultJson<E2eeSitePayload>(key, doc.item.cipher, doc.item.iv);
              if (payload && typeof payload === "object") {
                return { payload, source: "admin_e2ee" };
              }
            } catch {
              // try next key
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return null;
}

export async function saveEncryptedSiteBundle(
  domain: string,
  payload: E2eeSitePayload,
  userAuthToken: string | null,
): Promise<{ ok: boolean; target?: "admin_e2ee" | "user_e2ee"; error?: string }> {
  const cleanDom = (domain || "").trim().toLowerCase();
  if (!cleanDom || !cleanDom.includes(".")) return { ok: false, error: "invalid_domain" };

  const bodyPayload: E2eeSitePayload = {
    ...payload,
    domain: cleanDom,
    updatedAt: new Date().toISOString(),
  };
  const hasCookies = Array.isArray(bodyPayload.cookies) && bodyPayload.cookies.length > 0;
  const hasKey = Boolean(bodyPayload.apiKey || (Array.isArray(bodyPayload.keys) && bodyPayload.keys.length > 0));

  // Prefer saving to user's own unified per-domain E2EE Vault when logged in & unlocked
  if (userAuthToken) {
    const userKey = await loadVaultKeyFromSession();
    if (userKey) {
      try {
        const { cipher, iv } = await encryptVaultJson(userKey, bodyPayload);
        const resp = await fetch(`${API_BASE}/auth/vault/site/${encodeURIComponent(cleanDom)}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAuthToken}`,
          },
          body: JSON.stringify({ cipher, iv, hasCookies, hasKey }),
        });
        if (resp.ok) return { ok: true, target: "user_e2ee" };
      } catch {
        // fall through
      }
    }
  }

  const adminCtx = await resolveAdminCtx(userAuthToken);
  if (adminCtx && adminCtx.keys[0]) {
    try {
      const { cipher, iv } = await encryptVaultJson(adminCtx.keys[0], bodyPayload);
      const resp = await fetch(`${API_BASE}/admin/e2ee-vault/site/${encodeURIComponent(cleanDom)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminCtx.bearer}`,
        },
        body: JSON.stringify({ cipher, iv, hasCookies, hasKey }),
      });
      if (resp.ok) return { ok: true, target: "admin_e2ee" };
    } catch {
      return { ok: false, error: "network_error" };
    }
  }

  return { ok: false, error: "vault_not_unlocked" };
}

export interface AdminE2eeSummary {
  total: number;
  withCookies: number;
  withKey: number;
  latestUpdatedAt: string | null;
}

export async function fetchAdminE2eeSummary(bearer: string): Promise<AdminE2eeSummary | null> {
  const clean = (bearer || "").trim();
  if (!clean) return null;
  try {
    const resp = await fetch(`${API_BASE}/admin/e2ee-vault/summary`, {
      headers: { Authorization: `Bearer ${clean}`, Accept: "application/json" },
    });
    if (!resp.ok) return null;
    const doc = (await resp.json()) as {
      ok?: boolean;
      total?: number;
      withCookies?: number;
      withKey?: number;
      latestUpdatedAt?: string | null;
    };
    if (!doc?.ok) return null;
    return {
      total: Number(doc.total || 0),
      withCookies: Number(doc.withCookies || 0),
      withKey: Number(doc.withKey || 0),
      latestUpdatedAt: doc.latestUpdatedAt || null,
    };
  } catch {
    return null;
  }
}

export async function batchEncryptAndUploadAdminVault(
  bearer: string,
  items: E2eeSitePayload[],
  onProgress?: (done: number, total: number, written: number) => void,
  batchSize = 80,
): Promise<{ ok: boolean; written: number; skipped: number; failedBatches: number; error?: string }> {
  const clean = (bearer || "").trim();
  if (!clean) return { ok: false, written: 0, skipped: 0, failedBatches: 0, error: "missing_admin_bearer" };

  // Prefer the admin account's permanent E2EE Vault key from sessionStorage (zero extra password!)
  let key = await loadVaultKeyFromSession();
  if (!key) {
    key = adminCustomKeyMem || (adminCustomKeyPromise ? await adminCustomKeyPromise : null);
  }
  if (!key) {
    return {
      ok: false,
      written: 0,
      skipped: 0,
      failedBatches: 0,
      error: "vault_key_locked",
    };
  }

  let written = 0;
  let skipped = 0;
  let failedBatches = 0;
  const total = items.length;

  for (let i = 0; i < total; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const encChunk = await Promise.all(
      slice.map(async (raw) => {
        const cleanDom = (raw.domain || "").trim().toLowerCase();
        if (!cleanDom || !cleanDom.includes(".")) return null;
        const payload: E2eeSitePayload = {
          ...raw,
          domain: cleanDom,
          updatedAt: raw.updatedAt || new Date().toISOString(),
        };
        let { cipher, iv } = await encryptVaultJson(key, payload);
        if (cipher.length > 64_000 && Array.isArray(payload.cookies) && payload.cookies.length > 8) {
          payload.cookies = payload.cookies.slice(0, 8);
          ({ cipher, iv } = await encryptVaultJson(key, payload));
        }
        return {
          domain: cleanDom,
          cipher,
          iv,
          hasCookies: Array.isArray(payload.cookies) && payload.cookies.length > 0,
          hasKey: Boolean(payload.apiKey || (Array.isArray(payload.keys) && payload.keys.length > 0)),
        };
      }),
    );
    const validChunk = encChunk.filter((x): x is NonNullable<typeof x> => Boolean(x));
    if (validChunk.length > 0) {
      let batchOk = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const resp = await fetch(`${API_BASE}/admin/e2ee-vault/batch`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${clean}`,
            },
            body: JSON.stringify({ items: validChunk }),
          });
          if (resp.ok) {
            const doc = (await resp.json()) as { ok?: boolean; written?: number; skipped?: number };
            if (doc?.ok) {
              written += Number(doc.written || 0);
              skipped += Number(doc.skipped || 0);
              batchOk = true;
              break;
            }
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
      if (!batchOk) failedBatches += 1;
    }
    onProgress?.(Math.min(i + batchSize, total), total, written);
  }

  return { ok: failedBatches === 0, written, skipped, failedBatches };
}
