import type { Env } from "../env.js";

export interface VaultSiteCipherRecord {
  domain: string;
  cipher: string;
  iv: string;
  hasCookies: boolean;
  hasKey: boolean;
  updatedAt: string;
}

const MAX_ITEM_CIPHER_CHARS = 65_000;
const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{1,252}[a-z0-9]$/;

let ddlEnsured = false;

export function normalizeVaultDomain(raw: string): string {
  const clean = String(raw || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  return DOMAIN_RE.test(clean) && clean.includes(".") ? clean : "";
}

export async function ensureVaultSiteItemsTable(env: Env): Promise<void> {
  if (ddlEnsured) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS vault_site_items (
      owner_key TEXT NOT NULL,
      domain TEXT NOT NULL,
      cipher TEXT NOT NULL,
      iv TEXT NOT NULL,
      has_cookies INTEGER NOT NULL DEFAULT 0,
      has_key INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_key, domain)
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE INDEX IF NOT EXISTS idx_vault_site_items_owner ON vault_site_items(owner_key)`,
  ).run();
  ddlEnsured = true;
}

export async function getVaultSiteItem(
  env: Env,
  ownerKey: string,
  rawDomain: string,
): Promise<VaultSiteCipherRecord | null> {
  const dom = normalizeVaultDomain(rawDomain);
  if (!dom) return null;
  await ensureVaultSiteItemsTable(env);
  const row = await env.DB.prepare(
    `SELECT domain, cipher, iv, has_cookies, has_key, updated_at
     FROM vault_site_items
     WHERE owner_key = ? AND domain = ?
     LIMIT 1`,
  )
    .bind(ownerKey, dom)
    .first<{
      domain: string;
      cipher: string;
      iv: string;
      has_cookies: number;
      has_key: number;
      updated_at: string;
    }>();
  if (!row) return null;
  return {
    domain: row.domain,
    cipher: row.cipher,
    iv: row.iv,
    hasCookies: Number(row.has_cookies) === 1,
    hasKey: Number(row.has_key) === 1,
    updatedAt: row.updated_at,
  };
}

export async function upsertVaultSiteItem(
  env: Env,
  ownerKey: string,
  item: { domain: string; cipher: string; iv: string; hasCookies?: boolean; hasKey?: boolean },
): Promise<{ ok: boolean; error?: string; updatedAt?: string }> {
  const dom = normalizeVaultDomain(item.domain);
  if (!dom) return { ok: false, error: "invalid_domain" };
  const cipher = typeof item.cipher === "string" ? item.cipher.trim() : "";
  const iv = typeof item.iv === "string" ? item.iv.trim() : "";
  if (cipher.length < 16 || cipher.length > MAX_ITEM_CIPHER_CHARS) {
    return { ok: false, error: "invalid_cipher_length" };
  }
  if (iv.length < 8 || iv.length > 64) {
    return { ok: false, error: "invalid_iv" };
  }
  await ensureVaultSiteItemsTable(env);
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO vault_site_items (owner_key, domain, cipher, iv, has_cookies, has_key, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_key, domain) DO UPDATE SET
       cipher = excluded.cipher,
       iv = excluded.iv,
       has_cookies = excluded.has_cookies,
       has_key = excluded.has_key,
       updated_at = excluded.updated_at`,
  )
    .bind(ownerKey, dom, cipher, iv, item.hasCookies ? 1 : 0, item.hasKey ? 1 : 0, nowIso)
    .run();
  return { ok: true, updatedAt: nowIso };
}

export async function batchUpsertVaultSiteItems(
  env: Env,
  ownerKey: string,
  items: Array<{ domain: string; cipher: string; iv: string; hasCookies?: boolean; hasKey?: boolean }>,
): Promise<{ ok: boolean; written: number; skipped: number }> {
  await ensureVaultSiteItemsTable(env);
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  let skipped = 0;

  for (const raw of items.slice(0, 120)) {
    const dom = normalizeVaultDomain(raw.domain);
    const cipher = typeof raw.cipher === "string" ? raw.cipher.trim() : "";
    const iv = typeof raw.iv === "string" ? raw.iv.trim() : "";
    if (!dom || cipher.length < 16 || cipher.length > MAX_ITEM_CIPHER_CHARS || iv.length < 8 || iv.length > 64) {
      skipped += 1;
      continue;
    }
    stmts.push(
      env.DB.prepare(
        `INSERT INTO vault_site_items (owner_key, domain, cipher, iv, has_cookies, has_key, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_key, domain) DO UPDATE SET
           cipher = excluded.cipher,
           iv = excluded.iv,
           has_cookies = excluded.has_cookies,
           has_key = excluded.has_key,
           updated_at = excluded.updated_at`,
      ).bind(ownerKey, dom, cipher, iv, raw.hasCookies ? 1 : 0, raw.hasKey ? 1 : 0, nowIso),
    );
  }

  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }
  return { ok: true, written: stmts.length, skipped };
}

export async function deleteVaultSiteItem(env: Env, ownerKey: string, rawDomain: string): Promise<boolean> {
  const dom = normalizeVaultDomain(rawDomain);
  if (!dom) return false;
  await ensureVaultSiteItemsTable(env);
  await env.DB.prepare(`DELETE FROM vault_site_items WHERE owner_key = ? AND domain = ?`)
    .bind(ownerKey, dom)
    .run();
  return true;
}

export async function getVaultSummary(
  env: Env,
  ownerKey: string,
): Promise<{ total: number; withCookies: number; withKey: number; updatedAt: string | null }> {
  await ensureVaultSiteItemsTable(env);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(has_cookies), 0) AS with_cookies,
            COALESCE(SUM(has_key), 0) AS with_key,
            MAX(updated_at) AS updated_at
     FROM vault_site_items
     WHERE owner_key = ?`,
  )
    .bind(ownerKey)
    .first<{ total: number; with_cookies: number; with_key: number; updated_at: string | null }>();
  return {
    total: Number(row?.total || 0),
    withCookies: Number(row?.with_cookies || 0),
    withKey: Number(row?.with_key || 0),
    updatedAt: row?.updated_at || null,
  };
}
