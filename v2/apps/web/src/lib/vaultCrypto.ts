/**
 * Zero-Knowledge Client-Side Vault Cryptography (Web Crypto API)
 *
 * Security model:
 * - Login password NEVER leaves the browser in plaintext.
 * - `authProof` = PBKDF2-SHA256(password, "rp_auth:" + username) -> sent to server (which re-hashes it).
 * - `vaultKey`  = AES-256-GCM key derived from PBKDF2-SHA256(password, "rp_vault:" + vaultSalt) -> stays strictly in browser.
 * - User's used relay sites, accounts, passwords/notes, and API keys are encrypted locally with AES-256-GCM before syncing.
 */

const SS_VAULT_JWK = "rc_v2_vk_jwk";

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function generateSaltHex(byteLen = 16): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export async function deriveAuthProof(username: string, password: string): Promise<string> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(`rp_auth_v1:${username.trim().toLowerCase()}`),
      iterations: 100_000,
    },
    baseKey,
    256,
  );
  return toHex(new Uint8Array(bits));
}

export async function deriveVaultKey(password: string, vaultSaltHex: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(`rp_vault_v1:${vaultSaltHex}`),
      iterations: 120_000,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function cacheVaultKeyInSession(key: CryptoKey): Promise<void> {
  try {
    const jwk = await crypto.subtle.exportKey("jwk", key);
    sessionStorage.setItem(SS_VAULT_JWK, JSON.stringify(jwk));
  } catch {
    // ignore storage errors
  }
}

export async function loadVaultKeyFromSession(): Promise<CryptoKey | null> {
  try {
    const raw = sessionStorage.getItem(SS_VAULT_JWK);
    if (!raw) return null;
    const jwk = JSON.parse(raw) as JsonWebKey;
    return await crypto.subtle.importKey("jwk", jwk, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  } catch {
    return null;
  }
}

export function clearVaultKeyFromSession(): void {
  try {
    sessionStorage.removeItem(SS_VAULT_JWK);
  } catch {
    // ignore
  }
}

export async function encryptVaultJson(key: CryptoKey, data: unknown): Promise<{ cipher: string; iv: string }> {
  const ivBytes = new Uint8Array(12);
  crypto.getRandomValues(ivBytes);
  const plainBytes = new TextEncoder().encode(JSON.stringify(data));
  const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv: ivBytes }, key, plainBytes);
  return {
    cipher: bytesToBase64(new Uint8Array(cipherBuf)),
    iv: bytesToBase64(ivBytes),
  };
}

export async function decryptVaultJson<T>(key: CryptoKey, cipherB64: string, ivB64: string): Promise<T> {
  const ivBytes = base64ToBytes(ivB64);
  const cipherBytes = base64ToBytes(cipherB64);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes as BufferSource },
    key,
    cipherBytes as BufferSource,
  );
  const jsonStr = new TextDecoder().decode(plainBuf);
  return JSON.parse(jsonStr) as T;
}
