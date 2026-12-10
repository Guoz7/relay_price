import type { ReportSignatureBlock, VerifyReportV2 } from "@relay/shared";
import { type Env, timingSafeEqual } from "../env.js";

const textEncoder = new TextEncoder();

const SIGNING_KEY_CANDIDATES: ReadonlyArray<{ envKey: keyof Env; keyId: string }> = [
  { envKey: "RADAR_RECEIPT_SECRET", keyId: "radar-receipt-v2" },
  { envKey: "SHIELD_SECRET", keyId: "shield-v2" },
  { envKey: "INGEST_SECRET", keyId: "ingest-v2" },
  { envKey: "ADMIN_SECRET", keyId: "admin-v2" },
];

const SIG_PREFIX_LEN = 12;

/**
 * Resolves the active HMAC signing secret from Worker bindings in strict priority order.
 * Never throws when unconfigured; callers fall back to `alg: "none"`.
 */
export function resolveSigningSecret(env: Env): { secret: string; keyId: string } {
  for (const candidate of SIGNING_KEY_CANDIDATES) {
    const raw = env[candidate.envKey];
    if (typeof raw === "string") {
      const secret = raw.trim();
      if (secret.length > 0) {
        return { secret, keyId: candidate.keyId };
      }
    }
  }
  return { secret: "", keyId: "none" };
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(String(text)));
  return bytesToHex(new Uint8Array(digest));
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeValue(item)));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  const keys = Object.keys(record).sort();
  for (const key of keys) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

/**
 * Produces a deterministic, key-order-independent JSON string for a verification report
 * excluding the `signature` block.
 */
export function canonicalReportPayload(report: Omit<VerifyReportV2, "signature">): string {
  const shallowCopy: Record<string, unknown> = { ...(report as Record<string, unknown>) };
  delete shallowCopy.signature;
  return JSON.stringify(canonicalizeValue(shallowCopy));
}

async function computeHmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

export async function signVerifyReport(
  reportWithoutSig: Omit<VerifyReportV2, "signature">,
  env: Env,
): Promise<ReportSignatureBlock> {
  const { secret, keyId } = resolveSigningSecret(env);
  if (!secret) {
    return {
      alg: "none",
      keyId: "none",
      sigPrefix: "",
      value: "",
    };
  }

  const payload = canonicalReportPayload(reportWithoutSig);
  const value = await computeHmacHex(secret, payload);
  return {
    alg: "hmac-sha256",
    keyId,
    sigPrefix: value.slice(0, SIG_PREFIX_LEN),
    value,
  };
}

export async function verifyReportSignature(
  report: VerifyReportV2,
  env: Env,
): Promise<{ verified: boolean; reason: string }> {
  const sig = report?.signature;
  if (!sig || sig.alg === "none" || !sig.value) {
    return { verified: false, reason: "unsigned_or_missing_secret" };
  }
  if (sig.alg !== "hmac-sha256") {
    return { verified: false, reason: `unsupported_algorithm:${sig.alg}` };
  }

  const { secret, keyId } = resolveSigningSecret(env);
  if (!secret) {
    return { verified: false, reason: "unsigned_or_missing_secret" };
  }

  if (sig.keyId && sig.keyId !== keyId) {
    return { verified: false, reason: "key_id_mismatch" };
  }

  const { signature: _ignored, ...withoutSig } = report;
  const payload = canonicalReportPayload(withoutSig);
  const expected = await computeHmacHex(secret, payload);

  const valueMatches = await timingSafeEqual(sig.value, expected);
  if (!valueMatches) {
    return { verified: false, reason: "signature_mismatch" };
  }

  const expectedPrefix = expected.slice(0, SIG_PREFIX_LEN);
  if (sig.sigPrefix && !(await timingSafeEqual(sig.sigPrefix, expectedPrefix))) {
    return { verified: false, reason: "signature_prefix_mismatch" };
  }

  return { verified: true, reason: "valid_hmac_sha256" };
}
