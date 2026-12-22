import { isPrivateHost, type Env } from "../env.js";
import {
  INQUIRIES_KV_KEY,
  INQUIRY_ITEM_PREFIX,
  type BusinessInquiryRecord,
  type StoredInquiryKind,
} from "./price-shield.js";
import { dispatchIntakeSummaryWebhook } from "../routes/vault-alerts.js";

export type IntakeSource = "submit" | "inquiry";
export type SubmitStatus = "queued" | "triaged" | "applied" | "rejected";
export type InquiryStatus = "new" | "contacted" | "closed";
export type IntakeStatus = SubmitStatus | InquiryStatus;
export type IntakeEventType =
  | "created"
  | "imported"
  | "triaged"
  | "applied"
  | "rejected"
  | "reopened"
  | "contacted"
  | "closed"
  | "note";
export type OutboxStatus = "pending" | "sent" | "failed" | "unconfigured";

export const SUBMIT_KINDS = new Set([
  "收录",
  "供Key实测认证",
  "纠错",
  "实测申请",
  "广告位合作",
  "认证与合作",
  "下架",
]);

export const SUBMIT_STATUSES = new Set<SubmitStatus>(["queued", "triaged", "applied", "rejected"]);
export const INQUIRY_STATUSES = new Set<InquiryStatus>(["new", "contacted", "closed"]);
export const SECRET_LEAK_RE = /sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SUBMIT_KV_PREFIX = "submit:sub_";
const DEFAULT_OUTBOX_CHANNEL = "intake_webhook";
const BACKFILL_READ_CONCURRENCY = 6;

export interface IntakeNotification {
  id: string;
  itemId: string;
  eventId: string;
  channel: string;
  status: OutboxStatus;
  attempts: number;
  provider: string;
  httpStatus: number;
  errorCode: string;
  lastAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IntakeItem {
  id: string;
  source: IntakeSource;
  externalId: string;
  kind: string;
  domain: string;
  status: IntakeStatus;
  revision: number;
  idempotencyKey: string | null;
  contentHash: string;
  contact: string;
  organization: string;
  pricingUrl: string;
  ratioClaim: string;
  budget: string;
  invoiceType: string;
  sourcePage: string;
  note: string;
  submitterUsername: string;
  ipHash: string;
  assignee: string;
  resolutionReason: string;
  evidenceRef: string;
  legacyKvKey: string | null;
  legacyKvExpiresAt: string | null;
  importBatch: string | null;
  createdAt: string;
  updatedAt: string;
  latestNotification?: IntakeNotification | null;
}

export interface IntakeEvent {
  id: string;
  itemId: string;
  revision: number;
  eventType: IntakeEventType;
  fromStatus: string;
  toStatus: string;
  actor: string;
  reason: string;
  evidenceRef: string;
  createdAt: string;
}

export interface IntakeItemDetail {
  item: IntakeItem;
  events: IntakeEvent[];
  notifications: IntakeNotification[];
}

export interface InboxCounts {
  pendingSubmit: number;
  queuedSubmit: number;
  pendingInquiry: number;
  newInquiry: number;
  failedOutbox: number;
  unconfiguredOutbox: number;
  total: number;
}

export interface ListInboxParams {
  source?: "all" | IntakeSource;
  status?: string;
  kind?: string;
  q?: string;
  limit?: number;
  cursor?: string;
}

export interface ListInboxResult {
  items: IntakeItem[];
  counts: InboxCounts;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface SubmitStationTicketInput {
  kind?: unknown;
  domain?: unknown;
  pricing?: unknown;
  ratio?: unknown;
  contact?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
  submitterUsername?: string | null;
  ipHash?: string | null;
}

export type IntakeCreateResult =
  | {
      ok: true;
      accepted: true;
      receiptState: "queued_d1";
      deduped: boolean;
      item: IntakeItem;
      eventId: string;
      outboxId: string | null;
    }
  | {
      ok: false;
      accepted: false;
      receiptState: "rejected" | "failed";
      status: 400 | 409 | 503;
      code: string;
      error: string;
    };

export interface TransitionInboxItemInput {
  status: string;
  expectedRevision: number;
  actor: string;
  reason?: string;
  evidenceRef?: string;
  assignee?: string;
}

export type TransitionInboxItemResult =
  | {
      ok: true;
      item: IntakeItem;
      event: IntakeEvent;
      events: IntakeEvent[];
      notifications: IntakeNotification[];
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 503;
      code: string;
      error: string;
      currentRevision?: number;
    };

export type RetryInboxNotificationResult =
  | {
      ok: true;
      delivered: boolean;
      alreadySent: boolean;
      notification: IntakeNotification;
    }
  | {
      ok: false;
      status: 404 | 503;
      code: string;
      error: string;
    };

export interface BackfillAnomaly {
  source: IntakeSource;
  key: string;
  reason: string;
}

export type BackfillLegacyKvResult =
  | {
      ok: true;
      importBatch: string;
      rawSubmit: number;
      rawInquiryItems: number;
      rawInquiryList: number;
      dedupedTotal: number;
      inserted: number;
      alreadyExisted: number;
      anomalies: BackfillAnomaly[];
    }
  | {
      ok: false;
      status: 503;
      code: string;
      error: string;
    };

interface IntakeItemRow {
  id: string;
  source: IntakeSource;
  external_id: string;
  kind: string;
  domain: string;
  status: IntakeStatus;
  revision: number;
  idempotency_key: string | null;
  content_hash: string;
  contact: string;
  organization: string;
  pricing_url: string;
  ratio_claim: string;
  budget: string;
  invoice_type: string;
  source_page: string;
  note: string;
  submitter_username: string;
  ip_hash: string;
  assignee: string;
  resolution_reason: string;
  evidence_ref: string;
  legacy_kv_key: string | null;
  legacy_kv_expires_at: string | null;
  import_batch: string | null;
  created_at: string;
  updated_at: string;
}

interface IntakeEventRow {
  id: string;
  item_id: string;
  revision: number;
  event_type: IntakeEventType;
  from_status: string;
  to_status: string;
  actor: string;
  reason: string;
  evidence_ref: string;
  created_at: string;
}

interface OutboxRow {
  id: string;
  item_id: string;
  event_id: string;
  channel: string;
  status: OutboxStatus;
  attempts: number;
  provider: string;
  http_status: number;
  error_code: string;
  last_attempt_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapItemRow(r: IntakeItemRow, latestNotification?: IntakeNotification | null): IntakeItem {
  return {
    id: r.id,
    source: r.source,
    externalId: r.external_id,
    kind: r.kind,
    domain: r.domain,
    status: r.status,
    revision: Number(r.revision || 1),
    idempotencyKey: r.idempotency_key ?? null,
    contentHash: r.content_hash,
    contact: r.contact,
    organization: r.organization,
    pricingUrl: r.pricing_url,
    ratioClaim: r.ratio_claim,
    budget: r.budget,
    invoiceType: r.invoice_type,
    sourcePage: r.source_page,
    note: r.note,
    submitterUsername: r.submitter_username,
    ipHash: r.ip_hash,
    assignee: r.assignee,
    resolutionReason: r.resolution_reason,
    evidenceRef: r.evidence_ref,
    legacyKvKey: r.legacy_kv_key ?? null,
    legacyKvExpiresAt: r.legacy_kv_expires_at ?? null,
    importBatch: r.import_batch ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(latestNotification !== undefined ? { latestNotification } : {}),
  };
}

function mapEventRow(r: IntakeEventRow): IntakeEvent {
  return {
    id: r.id,
    itemId: r.item_id,
    revision: Number(r.revision || 1),
    eventType: r.event_type,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    actor: r.actor,
    reason: r.reason,
    evidenceRef: r.evidence_ref,
    createdAt: r.created_at,
  };
}

function mapOutboxRow(r: OutboxRow): IntakeNotification {
  return {
    id: r.id,
    itemId: r.item_id,
    eventId: r.event_id,
    channel: r.channel,
    status: r.status,
    attempts: Number(r.attempts || 0),
    provider: r.provider,
    httpStatus: Number(r.http_status || 0),
    errorCode: r.error_code,
    lastAttemptAt: r.last_attempt_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function makeIntakeItemId(source: IntakeSource, externalId: string): string {
  return `in_${source}_${externalId.trim()}`;
}

export function mapIntakeItemToBusinessInquiry(item: IntakeItem): BusinessInquiryRecord {
  const kind: StoredInquiryKind =
    item.kind === "enterprise" ||
    item.kind === "business" ||
    item.kind === "whitelist" ||
    item.kind === "subscription"
      ? item.kind
      : "business";
  const status: "new" | "contacted" | "closed" =
    item.status === "contacted" || item.status === "closed" ? item.status : "new";
  return {
    id: item.externalId,
    kind,
    contact: item.contact,
    organization: item.organization,
    domain: item.domain,
    ...(item.budget ? { budget: item.budget } : {}),
    ...(item.invoiceType ? { invoiceType: item.invoiceType } : {}),
    ...(item.sourcePage ? { sourcePage: item.sourcePage } : {}),
    message: item.note,
    username: item.submitterUsername || null,
    status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function cleanIntakeText(raw: unknown, maxLen: number): string {
  return String(raw ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function normalizeSubmitDomain(raw: unknown): string | null {
  let s = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!s || s.length > 253 || /\s/.test(s)) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol !== "https:" || u.username || u.password) return null;
      if (u.port && u.port !== "443") return null;
      s = u.hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    s = s.split(/[/?#]/)[0] || "";
    if (s.includes(":") || s.includes("@")) return null;
  }
  s = s.replace(/\.$/, "");
  if (!s || !s.includes(".") || isPrivateHost(s)) return null;
  const labels = s.split(".");
  if (labels.some((l) => !LABEL_RE.test(l))) return null;
  return s;
}

function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, "").trim().slice(0, 128);
  return cleaned || null;
}

function randomHex(byteLen = 4): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function computeContentHash(fields: Record<string, string>): Promise<string> {
  const keys = Object.keys(fields).sort();
  const canonical: Record<string, string> = {};
  for (const k of keys) {
    canonical[k] = fields[k] ?? "";
  }
  return sha256Hex(JSON.stringify(canonical));
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|constraint failed/i.test(msg);
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, "\\$&");
}

function failClosedStorageResult(): IntakeCreateResult {
  return {
    ok: false,
    accepted: false,
    receiptState: "failed",
    status: 503,
    code: "intake_storage_unavailable",
    error: "收件暂存服务暂不可用，未入队，请保留当前内容后重试",
  };
}

/**
 * Validates and atomically stores a station ticket (`submit`) into D1
 * (`intake_items` + `intake_events` + `notification_outbox`).
 * Fail-closed on D1 errors: returns 503 with `accepted: false, receiptState: "failed"` and never mints a fake ticketId.
 */
export async function submitStationTicket(
  env: Env,
  input: SubmitStationTicketInput,
): Promise<IntakeCreateResult> {
  const kind = String(input.kind ?? "收录").trim();
  if (!SUBMIT_KINDS.has(kind)) {
    return {
      ok: false,
      accepted: false,
      receiptState: "rejected",
      status: 400,
      code: "invalid_kind",
      error: "无效的请求类型",
    };
  }

  const dom = normalizeSubmitDomain(input.domain);
  if (!dom) {
    return {
      ok: false,
      accepted: false,
      receiptState: "rejected",
      status: 400,
      code: "invalid_domain",
      error: "请填写真实公网域名（例如 example.com，拒绝内网/IP）",
    };
  }

  const rawNote = String(input.note ?? "");
  const rawPricing = String(input.pricing ?? "");
  const rawRatio = String(input.ratio ?? "");
  const rawContact = String(input.contact ?? "");

  const note = cleanIntakeText(rawNote, 1200);
  const pricingUrl = cleanIntakeText(rawPricing, 260);
  const ratioClaim = cleanIntakeText(rawRatio, 40);
  const contact = cleanIntakeText(rawContact, 120);

  if (
    SECRET_LEAK_RE.test(rawNote) ||
    SECRET_LEAK_RE.test(rawPricing) ||
    SECRET_LEAK_RE.test(rawRatio) ||
    SECRET_LEAK_RE.test(rawContact) ||
    SECRET_LEAK_RE.test(note) ||
    SECRET_LEAK_RE.test(pricingUrl) ||
    SECRET_LEAK_RE.test(ratioClaim) ||
    SECRET_LEAK_RE.test(contact)
  ) {
    return {
      ok: false,
      accepted: false,
      receiptState: "rejected",
      status: 400,
      code: "secret_leak_blocked",
      error: "请勿在公开表单中粘贴明文 API Key（sk-...）；供 Key 实测请先提交域名，我们通过邮件对接",
    };
  }

  if (!env.DB) {
    return failClosedStorageResult();
  }

  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
  const contentHash = await computeContentHash({
    source: "submit",
    kind,
    domain: dom,
    pricingUrl,
    ratioClaim,
    contact,
    note,
  });

  try {
    if (idempotencyKey) {
      const existing = await env.DB.prepare("SELECT * FROM intake_items WHERE idempotency_key = ? LIMIT 1")
        .bind(idempotencyKey)
        .first<IntakeItemRow>();
      if (existing) {
        if (existing.content_hash !== contentHash) {
          return {
            ok: false,
            accepted: false,
            receiptState: "rejected",
            status: 409,
            code: "idempotency_conflict",
            error: "相同提交标识对应了不同工单内容，请刷新页面后重新提交",
          };
        }
        const ev = await env.DB.prepare(
          "SELECT id FROM intake_events WHERE item_id = ? ORDER BY revision ASC LIMIT 1",
        )
          .bind(existing.id)
          .first<{ id: string }>();
        return {
          ok: true,
          accepted: true,
          receiptState: "queued_d1",
          deduped: true,
          item: mapItemRow(existing),
          eventId: ev?.id || "",
          outboxId: null,
        };
      }
    }

    const nowIso = new Date().toISOString();
    const externalId = `sub_${nowIso.slice(0, 10).replace(/-/g, "")}_${randomHex(4)}`;
    const itemId = makeIntakeItemId("submit", externalId);
    const eventId = `ev_${randomHex(8)}`;
    const outboxId = `ob_${randomHex(8)}`;
    const submitterUsername = cleanIntakeText(input.submitterUsername ?? "", 80);
    const ipHash = cleanIntakeText(input.ipHash ?? "", 64);
    const actor = submitterUsername || "public-submit";

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO intake_items (
           id, source, external_id, kind, domain, status, revision,
           idempotency_key, content_hash, contact, organization, pricing_url,
           ratio_claim, budget, invoice_type, source_page, note,
           submitter_username, ip_hash, assignee, resolution_reason, evidence_ref,
           legacy_kv_key, legacy_kv_expires_at, import_batch, created_at, updated_at
         ) VALUES (?, 'submit', ?, ?, ?, 'queued', 1, ?, ?, ?, '', ?, ?, '', '', '', ?, ?, ?, '', '', '', NULL, NULL, NULL, ?, ?)`,
      ).bind(
        itemId,
        externalId,
        kind,
        dom,
        idempotencyKey,
        contentHash,
        contact,
        pricingUrl,
        ratioClaim,
        note,
        submitterUsername,
        ipHash,
        nowIso,
        nowIso,
      ),
      env.DB.prepare(
        `INSERT INTO intake_events (
           id, item_id, revision, event_type, from_status, to_status, actor, reason, evidence_ref, created_at
         ) VALUES (?, ?, 1, 'created', '', 'queued', ?, '', '', ?)`,
      ).bind(eventId, itemId, actor, nowIso),
      env.DB.prepare(
        `INSERT INTO notification_outbox (
           id, item_id, event_id, channel, status, attempts, provider, http_status, error_code, last_attempt_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'pending', 0, '', 0, '', NULL, ?, ?)`,
      ).bind(outboxId, itemId, eventId, DEFAULT_OUTBOX_CHANNEL, nowIso, nowIso),
    ]);

    const item: IntakeItem = {
      id: itemId,
      source: "submit",
      externalId,
      kind,
      domain: dom,
      status: "queued",
      revision: 1,
      idempotencyKey,
      contentHash,
      contact,
      organization: "",
      pricingUrl,
      ratioClaim,
      budget: "",
      invoiceType: "",
      sourcePage: "",
      note,
      submitterUsername,
      ipHash,
      assignee: "",
      resolutionReason: "",
      evidenceRef: "",
      legacyKvKey: null,
      legacyKvExpiresAt: null,
      importBatch: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    return {
      ok: true,
      accepted: true,
      receiptState: "queued_d1",
      deduped: false,
      item,
      eventId,
      outboxId,
    };
  } catch (err) {
    if (idempotencyKey && isUniqueConstraintError(err)) {
      try {
        const existing = await env.DB.prepare("SELECT * FROM intake_items WHERE idempotency_key = ? LIMIT 1")
          .bind(idempotencyKey)
          .first<IntakeItemRow>();
        if (existing) {
          if (existing.content_hash !== contentHash) {
            return {
              ok: false,
              accepted: false,
              receiptState: "rejected",
              status: 409,
              code: "idempotency_conflict",
              error: "相同提交标识对应了不同工单内容，请刷新页面后重新提交",
            };
          }
          const ev = await env.DB.prepare(
            "SELECT id FROM intake_events WHERE item_id = ? ORDER BY revision ASC LIMIT 1",
          )
            .bind(existing.id)
            .first<{ id: string }>();
          return {
            ok: true,
            accepted: true,
            receiptState: "queued_d1",
            deduped: true,
            item: mapItemRow(existing),
            eventId: ev?.id || "",
            outboxId: null,
          };
        }
      } catch {
        // fall through to fail-closed 503
      }
    }
    console.error(
      JSON.stringify({
        event: "intake_submit_d1_error",
        source: "submit",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return failClosedStorageResult();
  }
}

/**
 * Atomically stores a validated BusinessInquiryRecord (`inquiry`) into D1
 * (`intake_items` + `intake_events` + `notification_outbox`).
 */
export async function createInquiryIntakeItem(
  env: Env,
  record: BusinessInquiryRecord,
  ipHash: string,
  idempotencyKeyRaw?: string | null,
): Promise<IntakeCreateResult> {
  const fieldsToScan = [
    record.contact,
    record.organization,
    record.domain,
    record.budget ?? "",
    record.invoiceType ?? "",
    record.message,
  ];
  if (fieldsToScan.some((v) => SECRET_LEAK_RE.test(String(v ?? "")))) {
    return {
      ok: false,
      accepted: false,
      receiptState: "rejected",
      status: 400,
      code: "secret_leak_blocked",
      error: "请勿在咨询表单中粘贴明文 API Key 或令牌",
    };
  }

  if (!env.DB) {
    return failClosedStorageResult();
  }

  const externalId = cleanIntakeText(record.id, 80);
  if (!externalId) {
    return {
      ok: false,
      accepted: false,
      receiptState: "rejected",
      status: 400,
      code: "invalid_inquiry_id",
      error: "咨询编号无效",
    };
  }

  const kind = cleanIntakeText(record.kind, 40) || "business";
  const status: InquiryStatus =
    record.status === "contacted" || record.status === "closed" ? record.status : "new";
  const contact = cleanIntakeText(record.contact, 120);
  const organization = cleanIntakeText(record.organization, 80);
  const domain = cleanIntakeText(record.domain, 120).toLowerCase();
  const budget = cleanIntakeText(record.budget ?? "", 60);
  const invoiceType = cleanIntakeText(record.invoiceType ?? "", 60);
  const sourcePage = cleanIntakeText(record.sourcePage ?? "", 120);
  const note = cleanIntakeText(record.message, 1200);
  const submitterUsername = cleanIntakeText(record.username ?? "", 80);
  const cleanIpHash = cleanIntakeText(ipHash, 64);
  const createdAt = cleanIntakeText(record.createdAt, 40) || new Date().toISOString();
  const updatedAt = cleanIntakeText(record.updatedAt, 40) || createdAt;
  const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyRaw);

  const contentHash = await computeContentHash({
    source: "inquiry",
    kind,
    domain,
    contact,
    organization,
    budget,
    invoiceType,
    sourcePage,
    note,
  });

  try {
    if (idempotencyKey) {
      const existing = await env.DB.prepare("SELECT * FROM intake_items WHERE idempotency_key = ? LIMIT 1")
        .bind(idempotencyKey)
        .first<IntakeItemRow>();
      if (existing) {
        if (existing.content_hash !== contentHash) {
          return {
            ok: false,
            accepted: false,
            receiptState: "rejected",
            status: 409,
            code: "idempotency_conflict",
            error: "相同提交标识对应了不同咨询内容，请刷新页面后重新提交",
          };
        }
        const ev = await env.DB.prepare(
          "SELECT id FROM intake_events WHERE item_id = ? ORDER BY revision ASC LIMIT 1",
        )
          .bind(existing.id)
          .first<{ id: string }>();
        return {
          ok: true,
          accepted: true,
          receiptState: "queued_d1",
          deduped: true,
          item: mapItemRow(existing),
          eventId: ev?.id || "",
          outboxId: null,
        };
      }
    }

    const itemId = makeIntakeItemId("inquiry", externalId);
    const eventId = `ev_${randomHex(8)}`;
    const outboxId = `ob_${randomHex(8)}`;
    const actor = submitterUsername || "public-inquiry";

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO intake_items (
           id, source, external_id, kind, domain, status, revision,
           idempotency_key, content_hash, contact, organization, pricing_url,
           ratio_claim, budget, invoice_type, source_page, note,
           submitter_username, ip_hash, assignee, resolution_reason, evidence_ref,
           legacy_kv_key, legacy_kv_expires_at, import_batch, created_at, updated_at
         ) VALUES (?, 'inquiry', ?, ?, ?, ?, 1, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, '', '', '', NULL, NULL, NULL, ?, ?)`,
      ).bind(
        itemId,
        externalId,
        kind,
        domain,
        status,
        idempotencyKey,
        contentHash,
        contact,
        organization,
        budget,
        invoiceType,
        sourcePage,
        note,
        submitterUsername,
        cleanIpHash,
        createdAt,
        updatedAt,
      ),
      env.DB.prepare(
        `INSERT INTO intake_events (
           id, item_id, revision, event_type, from_status, to_status, actor, reason, evidence_ref, created_at
         ) VALUES (?, ?, 1, 'created', '', ?, ?, '', '', ?)`,
      ).bind(eventId, itemId, status, actor, createdAt),
      env.DB.prepare(
        `INSERT INTO notification_outbox (
           id, item_id, event_id, channel, status, attempts, provider, http_status, error_code, last_attempt_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'pending', 0, '', 0, '', NULL, ?, ?)`,
      ).bind(outboxId, itemId, eventId, DEFAULT_OUTBOX_CHANNEL, createdAt, updatedAt),
    ]);

    const item: IntakeItem = {
      id: itemId,
      source: "inquiry",
      externalId,
      kind,
      domain,
      status,
      revision: 1,
      idempotencyKey,
      contentHash,
      contact,
      organization,
      pricingUrl: "",
      ratioClaim: "",
      budget,
      invoiceType,
      sourcePage,
      note,
      submitterUsername,
      ipHash: cleanIpHash,
      assignee: "",
      resolutionReason: "",
      evidenceRef: "",
      legacyKvKey: null,
      legacyKvExpiresAt: null,
      importBatch: null,
      createdAt,
      updatedAt,
    };

    return {
      ok: true,
      accepted: true,
      receiptState: "queued_d1",
      deduped: false,
      item,
      eventId,
      outboxId,
    };
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "intake_inquiry_d1_error",
        source: "inquiry",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return failClosedStorageResult();
  }
}

export async function listInboxItems(env: Env, params: ListInboxParams = {}): Promise<ListInboxResult> {
  const source = params.source === "submit" || params.source === "inquiry" ? params.source : "all";
  const status = (params.status || "").trim().toLowerCase();
  const kind = (params.kind || "").trim();
  const q = (params.q || "").trim().toLowerCase();
  const limit = Math.min(100, Math.max(1, Math.floor(Number(params.limit) || 50)));
  const cursor = (params.cursor || "").trim();

  const where: string[] = [];
  const bindParams: unknown[] = [];

  if (source !== "all") {
    where.push("source = ?");
    bindParams.push(source);
  }

  if (status && status !== "all") {
    if (status === "pending") {
      where.push("status IN ('queued', 'new')");
    } else if (status === "in_progress") {
      where.push("status IN ('triaged', 'contacted')");
    } else if (status === "open") {
      where.push("status IN ('queued', 'triaged', 'new', 'contacted')");
    } else if (status === "done") {
      where.push("status IN ('applied', 'closed')");
    } else if (SUBMIT_STATUSES.has(status as SubmitStatus) || INQUIRY_STATUSES.has(status as InquiryStatus)) {
      where.push("status = ?");
      bindParams.push(status);
    }
  }

  if (kind) {
    where.push("kind = ?");
    bindParams.push(kind);
  }

  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push(
      `(LOWER(external_id) LIKE ? ESCAPE '\\' OR LOWER(domain) LIKE ? ESCAPE '\\' OR LOWER(contact) LIKE ? ESCAPE '\\' OR LOWER(organization) LIKE ? ESCAPE '\\' OR LOWER(note) LIKE ? ESCAPE '\\' OR LOWER(kind) LIKE ? ESCAPE '\\' OR LOWER(assignee) LIKE ? ESCAPE '\\' OR LOWER(evidence_ref) LIKE ? ESCAPE '\\')`,
    );
    bindParams.push(like, like, like, like, like, like, like, like);
  }

  if (cursor) {
    const sep = cursor.indexOf("|");
    if (sep > 0 && sep < cursor.length - 1) {
      const cCreatedAt = cursor.slice(0, sep);
      const cId = cursor.slice(sep + 1);
      where.push("(created_at < ? OR (created_at = ? AND id < ?))");
      bindParams.push(cCreatedAt, cCreatedAt, cId);
    }
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [rowsRes, countRow, outboxCountRow] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM intake_items ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
      .bind(...bindParams, limit + 1)
      .all<IntakeItemRow>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN source = 'submit' AND status IN ('queued', 'triaged') THEN 1 ELSE 0 END), 0) AS pending_submit,
         COALESCE(SUM(CASE WHEN source = 'submit' AND status = 'queued' THEN 1 ELSE 0 END), 0) AS queued_submit,
         COALESCE(SUM(CASE WHEN source = 'inquiry' AND status IN ('new', 'contacted') THEN 1 ELSE 0 END), 0) AS pending_inquiry,
         COALESCE(SUM(CASE WHEN source = 'inquiry' AND status = 'new' THEN 1 ELSE 0 END), 0) AS new_inquiry
       FROM intake_items`,
    ).first<{
      total: number;
      pending_submit: number;
      queued_submit: number;
      pending_inquiry: number;
      new_inquiry: number;
    }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_outbox,
         COALESCE(SUM(CASE WHEN status = 'unconfigured' THEN 1 ELSE 0 END), 0) AS unconfigured_outbox
       FROM notification_outbox`,
    ).first<{ failed_outbox: number; unconfigured_outbox: number }>(),
  ]);

  const rawRows = rowsRes.results ?? [];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;

  // Attach latest notification per returned item in a single bounded query
  const latestNotifByItem = new Map<string, IntakeNotification>();
  if (pageRows.length > 0) {
    const placeholders = pageRows.map(() => "?").join(", ");
    const outboxRes = await env.DB.prepare(
      `SELECT * FROM notification_outbox
       WHERE item_id IN (${placeholders})
       ORDER BY created_at DESC, id DESC`,
    )
      .bind(...pageRows.map((r) => r.id))
      .all<OutboxRow>();
    for (const row of outboxRes.results ?? []) {
      if (!latestNotifByItem.has(row.item_id)) {
        latestNotifByItem.set(row.item_id, mapOutboxRow(row));
      }
    }
  }

  const items = pageRows.map((r) => mapItemRow(r, latestNotifByItem.get(r.id) ?? null));
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? `${last.created_at}|${last.id}` : null;

  return {
    items,
    counts: {
      pendingSubmit: Number(countRow?.pending_submit ?? 0),
      queuedSubmit: Number(countRow?.queued_submit ?? 0),
      pendingInquiry: Number(countRow?.pending_inquiry ?? 0),
      newInquiry: Number(countRow?.new_inquiry ?? 0),
      failedOutbox: Number(outboxCountRow?.failed_outbox ?? 0),
      unconfiguredOutbox: Number(outboxCountRow?.unconfigured_outbox ?? 0),
      total: Number(countRow?.total ?? 0),
    },
    nextCursor,
    hasMore,
  };
}

export async function getInboxItemDetail(
  env: Env,
  idOrExternalId: string,
): Promise<IntakeItemDetail | null> {
  const key = idOrExternalId.trim();
  if (!key) return null;

  const row = await env.DB.prepare(
    "SELECT * FROM intake_items WHERE id = ? OR external_id = ? LIMIT 1",
  )
    .bind(key, key)
    .first<IntakeItemRow>();
  if (!row) return null;

  const [eventsRes, outboxRes] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM intake_events WHERE item_id = ? ORDER BY revision ASC, created_at ASC",
    )
      .bind(row.id)
      .all<IntakeEventRow>(),
    env.DB.prepare(
      "SELECT * FROM notification_outbox WHERE item_id = ? ORDER BY created_at DESC, id DESC",
    )
      .bind(row.id)
      .all<OutboxRow>(),
  ]);

  const events = (eventsRes.results ?? []).map(mapEventRow);
  const notifications = (outboxRes.results ?? []).map(mapOutboxRow);
  const item = mapItemRow(row, notifications[0] ?? null);
  return { item, events, notifications };
}

function resolveTransition(
  source: IntakeSource,
  fromStatus: IntakeStatus,
  toStatusRaw: string,
  reason: string,
  hasMetaChange: boolean,
):
  | { ok: true; toStatus: IntakeStatus; eventType: IntakeEventType }
  | { ok: false; code: string; error: string } {
  if (source === "submit") {
    if (!SUBMIT_STATUSES.has(toStatusRaw as SubmitStatus)) {
      return { ok: false, code: "invalid_status", error: "站长工单状态无效" };
    }
    const toStatus = toStatusRaw as SubmitStatus;
    if (fromStatus === toStatus) {
      if ((fromStatus === "queued" || fromStatus === "triaged") && hasMetaChange) {
        return { ok: true, toStatus, eventType: "note" };
      }
      return { ok: false, code: "invalid_transition", error: "当前状态无需重复切换" };
    }
    if (fromStatus === "queued") {
      if (toStatus === "triaged") return { ok: true, toStatus, eventType: "triaged" };
      if (toStatus === "applied") return { ok: true, toStatus, eventType: "applied" };
      if (toStatus === "rejected") return { ok: true, toStatus, eventType: "rejected" };
    }
    if (fromStatus === "triaged") {
      if (toStatus === "applied") return { ok: true, toStatus, eventType: "applied" };
      if (toStatus === "rejected") return { ok: true, toStatus, eventType: "rejected" };
      if (toStatus === "queued") return { ok: true, toStatus, eventType: "reopened" };
    }
    if (fromStatus === "applied" || fromStatus === "rejected") {
      if (toStatus === "triaged") {
        if (!reason) {
          return {
            ok: false,
            code: "reopen_reason_required",
            error: "重新打开已结案工单必须填写处理说明",
          };
        }
        return { ok: true, toStatus, eventType: "reopened" };
      }
      return {
        ok: false,
        code: "invalid_transition",
        error: "已生效与已驳回为互斥终态，请先填写原因重新打开为处理中",
      };
    }
    return { ok: false, code: "invalid_transition", error: "不允许的状态流转" };
  }

  // source === "inquiry"
  if (!INQUIRY_STATUSES.has(toStatusRaw as InquiryStatus)) {
    return { ok: false, code: "invalid_status", error: "企业咨询状态无效" };
  }
  const toStatus = toStatusRaw as InquiryStatus;
  if (fromStatus === toStatus) {
    if ((fromStatus === "new" || fromStatus === "contacted") && hasMetaChange) {
      return { ok: true, toStatus, eventType: "note" };
    }
    return { ok: false, code: "invalid_transition", error: "当前状态无需重复切换" };
  }
  if (fromStatus === "new") {
    if (toStatus === "contacted") return { ok: true, toStatus, eventType: "contacted" };
    if (toStatus === "closed") return { ok: true, toStatus, eventType: "closed" };
  }
  if (fromStatus === "contacted") {
    if (toStatus === "closed") return { ok: true, toStatus, eventType: "closed" };
    if (toStatus === "new") return { ok: true, toStatus, eventType: "reopened" };
  }
  if (fromStatus === "closed") {
    if (toStatus === "new" || toStatus === "contacted") {
      if (!reason) {
        return {
          ok: false,
          code: "reopen_reason_required",
          error: "重新打开已关闭咨询必须填写处理说明",
        };
      }
      return { ok: true, toStatus, eventType: "reopened" };
    }
  }
  return { ok: false, code: "invalid_transition", error: "不允许的状态流转" };
}

/**
 * Transitions an intake item with optimistic concurrency control (`WHERE id = ? AND revision = ?`).
 * On `changes === 0` returns 409 `revision_conflict` and NEVER appends an event.
 */
export async function transitionInboxItem(
  env: Env,
  idOrExternalId: string,
  input: TransitionInboxItemInput,
): Promise<TransitionInboxItemResult> {
  const expectedRevision = input.expectedRevision;
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    return {
      ok: false,
      status: 400,
      code: "expected_revision_required",
      error: "缺少有效的版本号，请刷新后重试",
    };
  }

  const key = idOrExternalId.trim();
  if (!key) {
    return { ok: false, status: 404, code: "item_not_found", error: "工单不存在" };
  }

  const existing = await env.DB.prepare(
    "SELECT * FROM intake_items WHERE id = ? OR external_id = ? LIMIT 1",
  )
    .bind(key, key)
    .first<IntakeItemRow>();
  if (!existing) {
    return { ok: false, status: 404, code: "item_not_found", error: "工单不存在" };
  }

  const targetStatusRaw = String(input.status || "").trim().toLowerCase();
  if (
    (existing.source === "submit" && !SUBMIT_STATUSES.has(targetStatusRaw as SubmitStatus)) ||
    (existing.source === "inquiry" && !INQUIRY_STATUSES.has(targetStatusRaw as InquiryStatus))
  ) {
    return { ok: false, status: 400, code: "invalid_status", error: "目标状态无效" };
  }

  // Detect stale revision before checking transition rules (so racing transitions return 409, not 400)
  if (Number(existing.revision) !== expectedRevision) {
    return {
      ok: false,
      status: 409,
      code: "revision_conflict",
      error: "工单已被其他人更新，请刷新最新状态后再操作",
      currentRevision: Number(existing.revision),
    };
  }

  const reason = cleanIntakeText(input.reason ?? "", 500);
  const evidenceRef =
    input.evidenceRef !== undefined ? cleanIntakeText(input.evidenceRef, 200) : existing.evidence_ref;
  const assignee =
    input.assignee !== undefined ? cleanIntakeText(input.assignee, 80) : existing.assignee;
  const actor = cleanIntakeText(input.actor || "admin", 80) || "admin";
  const hasMetaChange = Boolean(
    reason ||
      (input.evidenceRef !== undefined && evidenceRef !== existing.evidence_ref) ||
      (input.assignee !== undefined && assignee !== existing.assignee),
  );

  const check = resolveTransition(existing.source, existing.status, targetStatusRaw, reason, hasMetaChange);
  if (!check.ok) {
    return { ok: false, status: 400, code: check.code, error: check.error };
  }

  const nowIso = new Date().toISOString();
  const nextResolutionReason = reason || existing.resolution_reason;

  // Conditional optimistic-lock UPDATE
  const updateRes = await env.DB.prepare(
    `UPDATE intake_items
     SET status = ?, revision = revision + 1, assignee = ?, resolution_reason = ?, evidence_ref = ?, updated_at = ?
     WHERE id = ? AND revision = ?`,
  )
    .bind(
      check.toStatus,
      assignee,
      nextResolutionReason,
      evidenceRef,
      nowIso,
      existing.id,
      expectedRevision,
    )
    .run();

  if (Number(updateRes.meta?.changes ?? 0) === 0) {
    const latest = await env.DB.prepare("SELECT revision FROM intake_items WHERE id = ? LIMIT 1")
      .bind(existing.id)
      .first<{ revision: number }>();
    return {
      ok: false,
      status: 409,
      code: "revision_conflict",
      error: "工单已被其他人更新，请刷新最新状态后再操作",
      currentRevision: latest ? Number(latest.revision) : undefined,
    };
  }

  const nextRevision = expectedRevision + 1;
  const eventId = `ev_${randomHex(8)}`;
  await env.DB.prepare(
    `INSERT INTO intake_events (
       id, item_id, revision, event_type, from_status, to_status, actor, reason, evidence_ref, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      eventId,
      existing.id,
      nextRevision,
      check.eventType,
      existing.status,
      check.toStatus,
      actor,
      reason,
      input.evidenceRef !== undefined ? evidenceRef : "",
      nowIso,
    )
    .run();

  const detail = await getInboxItemDetail(env, existing.id);
  const event: IntakeEvent = {
    id: eventId,
    itemId: existing.id,
    revision: nextRevision,
    eventType: check.eventType,
    fromStatus: existing.status,
    toStatus: check.toStatus,
    actor,
    reason,
    evidenceRef: input.evidenceRef !== undefined ? evidenceRef : "",
    createdAt: nowIso,
  };

  return {
    ok: true,
    item: detail!.item,
    event,
    events: detail!.events,
    notifications: detail!.notifications,
  };
}

/**
 * Attempts webhook delivery for a single `notification_outbox` record and persists the result.
 * Preserves the same `event_id` across retries for receiver-side deduplication.
 */
export async function deliverOutboxItem(
  env: Env,
  outboxId: string,
): Promise<IntakeNotification | null> {
  const row = await env.DB.prepare(
    `SELECT
       o.*,
       i.external_id AS item_external_id,
       i.source AS item_source,
       i.kind AS item_kind,
       i.domain AS item_domain,
       i.created_at AS item_created_at
     FROM notification_outbox o
     INNER JOIN intake_items i ON i.id = o.item_id
     WHERE o.id = ?
     LIMIT 1`,
  )
    .bind(outboxId)
    .first<
      OutboxRow & {
        item_external_id: string;
        item_source: IntakeSource;
        item_kind: string;
        item_domain: string;
        item_created_at: string;
      }
    >();

  if (!row) return null;
  if (row.status === "sent") {
    return mapOutboxRow(row);
  }

  const sendRes = await dispatchIntakeSummaryWebhook(env, {
    eventId: row.event_id,
    itemId: row.item_id,
    externalId: row.item_external_id,
    source: row.item_source,
    kind: row.item_kind,
    domain: row.item_domain || undefined,
    createdAt: row.item_created_at,
  });

  const nowIso = new Date().toISOString();
  const nextStatus: OutboxStatus = sendRes.delivered
    ? "sent"
    : sendRes.provider === "unconfigured" || sendRes.error === "webhook_unconfigured"
      ? "unconfigured"
      : "failed";
  const errorCode = sendRes.delivered
    ? ""
    : cleanIntakeText(sendRes.error || "webhook_delivery_failed", 160);
  const provider = cleanIntakeText(sendRes.provider || "", 32);
  const httpStatus = Number(sendRes.httpStatus || 0);

  await env.DB.prepare(
    `UPDATE notification_outbox
     SET status = ?, attempts = attempts + 1, provider = ?, http_status = ?, error_code = ?, last_attempt_at = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(nextStatus, provider, httpStatus, errorCode, nowIso, nowIso, row.id)
    .run();

  return {
    id: row.id,
    itemId: row.item_id,
    eventId: row.event_id,
    channel: row.channel,
    status: nextStatus,
    attempts: Number(row.attempts || 0) + 1,
    provider,
    httpStatus,
    errorCode,
    lastAttemptAt: nowIso,
    createdAt: row.created_at,
    updatedAt: nowIso,
  };
}

/**
 * Retries (or initiates for a backfilled item without an outbox row) webhook delivery for an intake item.
 */
export async function retryInboxNotification(
  env: Env,
  itemIdOrExternalId: string,
  _actor: string,
): Promise<RetryInboxNotificationResult> {
  const key = itemIdOrExternalId.trim();
  if (!key) {
    return { ok: false, status: 404, code: "item_not_found", error: "工单不存在" };
  }

  const itemRow = await env.DB.prepare(
    "SELECT id, revision FROM intake_items WHERE id = ? OR external_id = ? LIMIT 1",
  )
    .bind(key, key)
    .first<{ id: string; revision: number }>();
  if (!itemRow) {
    return { ok: false, status: 404, code: "item_not_found", error: "工单不存在" };
  }

  let outbox = await env.DB.prepare(
    "SELECT * FROM notification_outbox WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
  )
    .bind(itemRow.id)
    .first<OutboxRow>();

  if (outbox && outbox.status === "sent") {
    return {
      ok: true,
      delivered: true,
      alreadySent: true,
      notification: mapOutboxRow(outbox),
    };
  }

  if (!outbox) {
    const latestEv = await env.DB.prepare(
      "SELECT id FROM intake_events WHERE item_id = ? ORDER BY revision DESC LIMIT 1",
    )
      .bind(itemRow.id)
      .first<{ id: string }>();
    const nowIso = new Date().toISOString();
    const outboxId = `ob_${randomHex(8)}`;
    const eventId = latestEv?.id || `ev_manual_${randomHex(6)}`;
    await env.DB.prepare(
      `INSERT INTO notification_outbox (
         id, item_id, event_id, channel, status, attempts, provider, http_status, error_code, last_attempt_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'pending', 0, '', 0, '', NULL, ?, ?)`,
    )
      .bind(outboxId, itemRow.id, eventId, DEFAULT_OUTBOX_CHANNEL, nowIso, nowIso)
      .run();
    outbox = {
      id: outboxId,
      item_id: itemRow.id,
      event_id: eventId,
      channel: DEFAULT_OUTBOX_CHANNEL,
      status: "pending",
      attempts: 0,
      provider: "",
      http_status: 0,
      error_code: "",
      last_attempt_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
  }

  const delivered = await deliverOutboxItem(env, outbox.id);
  if (!delivered) {
    return { ok: false, status: 503, code: "outbox_unavailable", error: "提醒队列不可用" };
  }

  return {
    ok: true,
    delivered: delivered.status === "sent",
    alreadySent: false,
    notification: delivered,
  };
}

// --- Legacy KV Reconciliation & Idempotent Backfill ---

interface KvKeyMeta {
  name: string;
  expiration?: number;
}

async function listAllKvKeys(kv: KVNamespace, prefix: string): Promise<KvKeyMeta[]> {
  const keys: KvKeyMeta[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (;;) {
    const listed = await kv.list({
      prefix,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    for (const k of listed.keys) {
      if (k?.name) {
        keys.push({ name: k.name, expiration: k.expiration });
      }
    }
    if (listed.list_complete) {
      break;
    }
    const nextCursor = "cursor" in listed && typeof listed.cursor === "string" ? listed.cursor : "";
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return keys;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;
  let nextIdx = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (nextIdx < items.length) {
        const current = nextIdx++;
        results[current] = await worker(items[current]!, current);
      }
    }),
  );
  return results;
}

interface BackfillCandidate {
  id: string;
  source: IntakeSource;
  externalId: string;
  kind: string;
  domain: string;
  status: IntakeStatus;
  contentHash: string;
  contact: string;
  organization: string;
  pricingUrl: string;
  ratioClaim: string;
  budget: string;
  invoiceType: string;
  sourcePage: string;
  note: string;
  submitterUsername: string;
  legacyKvKey: string;
  legacyKvExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function parseIsoOrFallback(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (!s) return fallback;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback;
}

function expirationToIso(expiration?: number): string | null {
  if (typeof expiration !== "number" || !Number.isFinite(expiration) || expiration <= 0) return null;
  return new Date(expiration * 1000).toISOString();
}

async function parseSubmitCandidate(
  keyMeta: KvKeyMeta,
  rawText: string | null,
  fallbackIso: string,
): Promise<{ ok: true; candidate: BackfillCandidate } | { ok: false; reason: string }> {
  if (rawText === null) return { ok: false, reason: "empty_value" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, reason: "corrupt_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid_record_shape" };
  }
  const rec = parsed as Record<string, unknown>;
  const externalId = cleanIntakeText(rec.ticketId ?? keyMeta.name.slice("submit:".length), 80);
  if (!externalId) {
    return { ok: false, reason: "missing_ticket_id" };
  }
  const kind = cleanIntakeText(rec.kind ?? "收录", 40) || "收录";
  const domain = cleanIntakeText(rec.domain ?? "", 160).toLowerCase();
  const rawStatus = cleanIntakeText(rec.status ?? "queued", 24).toLowerCase();
  const status: SubmitStatus = SUBMIT_STATUSES.has(rawStatus as SubmitStatus)
    ? (rawStatus as SubmitStatus)
    : "queued";
  const pricingUrl = cleanIntakeText(rec.pricing ?? "", 260);
  const ratioClaim = cleanIntakeText(rec.ratio ?? "", 40);
  const contact = cleanIntakeText(rec.contact ?? "", 120);
  const note = cleanIntakeText(rec.note ?? "", 1200);
  const createdAt = parseIsoOrFallback(rec.receivedAt ?? rec.createdAt, fallbackIso);
  const updatedAt = parseIsoOrFallback(rec.updatedAt, createdAt);
  const contentHash = await computeContentHash({
    source: "submit",
    kind,
    domain,
    pricingUrl,
    ratioClaim,
    contact,
    note,
  });

  return {
    ok: true,
    candidate: {
      id: makeIntakeItemId("submit", externalId),
      source: "submit",
      externalId,
      kind,
      domain,
      status,
      contentHash,
      contact,
      organization: "",
      pricingUrl,
      ratioClaim,
      budget: "",
      invoiceType: "",
      sourcePage: "",
      note,
      submitterUsername: "",
      legacyKvKey: keyMeta.name,
      legacyKvExpiresAt: expirationToIso(keyMeta.expiration),
      createdAt,
      updatedAt,
    },
  };
}

async function parseInquiryCandidate(
  legacyKvKey: string,
  expiration: number | undefined,
  rawObj: unknown,
  fallbackIso: string,
): Promise<{ ok: true; candidate: BackfillCandidate } | { ok: false; reason: string }> {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    return { ok: false, reason: "invalid_record_shape" };
  }
  const rec = rawObj as Record<string, unknown>;
  const externalId = cleanIntakeText(rec.id ?? "", 80);
  if (!externalId) {
    return { ok: false, reason: "missing_inquiry_id" };
  }
  const kind = cleanIntakeText(rec.kind ?? "business", 40) || "business";
  const rawStatus = cleanIntakeText(rec.status ?? "new", 24).toLowerCase();
  const status: InquiryStatus = INQUIRY_STATUSES.has(rawStatus as InquiryStatus)
    ? (rawStatus as InquiryStatus)
    : "new";
  const contact = cleanIntakeText(rec.contact ?? "", 120);
  const organization = cleanIntakeText(rec.organization ?? "", 80);
  const domain = cleanIntakeText(rec.domain ?? "", 120).toLowerCase();
  const budget = cleanIntakeText(rec.budget ?? "", 60);
  const invoiceType = cleanIntakeText(rec.invoiceType ?? "", 60);
  const sourcePage = cleanIntakeText(rec.sourcePage ?? "", 120);
  const note = cleanIntakeText(rec.message ?? "", 1200);
  const submitterUsername = cleanIntakeText(rec.username ?? "", 80);
  const createdAt = parseIsoOrFallback(rec.createdAt, fallbackIso);
  const updatedAt = parseIsoOrFallback(rec.updatedAt, createdAt);
  const contentHash = await computeContentHash({
    source: "inquiry",
    kind,
    domain,
    contact,
    organization,
    budget,
    invoiceType,
    sourcePage,
    note,
  });

  return {
    ok: true,
    candidate: {
      id: makeIntakeItemId("inquiry", externalId),
      source: "inquiry",
      externalId,
      kind,
      domain,
      status,
      contentHash,
      contact,
      organization,
      pricingUrl: "",
      ratioClaim: "",
      budget,
      invoiceType,
      sourcePage,
      note,
      submitterUsername,
      legacyKvKey,
      legacyKvExpiresAt: expirationToIso(expiration),
      createdAt,
      updatedAt,
    },
  };
}

/**
 * Exhaustively cursor-paginates legacy KV (`submit:sub_*`, `inq:item:v1:*`, and `inq:list:v1`)
 * and idempotently backfills into D1 (`intake_items` + `intake_events` with `event_type='imported'`).
 * - Single-item `inq:item:v1:*` always wins over `inq:list:v1` for the same ID.
 * - Distinct submissions for the same domain are NEVER merged (unique by `(source, external_id)`).
 * - Corrupt/unreadable entries are recorded in `anomalies[]` instead of aborting the batch.
 * - NEVER inserts into `notification_outbox` (zero spam for historical imports).
 */
export async function backfillLegacyKvToIntake(
  env: Env,
  actor: string,
): Promise<BackfillLegacyKvResult> {
  if (!env.AUTH_KV) {
    return {
      ok: false,
      status: 503,
      code: "kv_not_configured",
      error: "未配置历史 KV 存储，无法执行补录对账",
    };
  }
  if (!env.DB) {
    return {
      ok: false,
      status: 503,
      code: "d1_not_configured",
      error: "D1 数据库不可用，无法执行补录对账",
    };
  }

  const kv = env.AUTH_KV;
  const nowIso = new Date().toISOString();
  const importBatch = `kv_backfill_${nowIso.replace(/[-:.]/g, "").slice(0, 15)}Z`;
  const cleanActor = cleanIntakeText(actor || "admin", 80) || "admin";
  const anomalies: BackfillAnomaly[] = [];

  // 1) Exhaustively paginate submit:sub_* and inq:item:v1:* keys
  const [submitKeys, inquiryKeys] = await Promise.all([
    listAllKvKeys(kv, SUBMIT_KV_PREFIX),
    listAllKvKeys(kv, INQUIRY_ITEM_PREFIX),
  ]);

  const rawSubmit = submitKeys.length;
  const rawInquiryItems = inquiryKeys.length;

  // 2) Read submit values with bounded concurrency (<= 6)
  const submitMap = new Map<string, BackfillCandidate>();
  await mapWithConcurrency(submitKeys, BACKFILL_READ_CONCURRENCY, async (keyMeta) => {
    let rawText: string | null = null;
    try {
      rawText = await kv.get(keyMeta.name, "text");
    } catch {
      anomalies.push({ source: "submit", key: keyMeta.name, reason: "kv_read_error" });
      return;
    }
    const parsed = await parseSubmitCandidate(keyMeta, rawText, nowIso);
    if (!parsed.ok) {
      anomalies.push({ source: "submit", key: keyMeta.name, reason: parsed.reason });
      return;
    }
    submitMap.set(parsed.candidate.externalId, parsed.candidate);
  });

  // 3) Read legacy inq:list:v1 first, then overlay single-item inq:item:v1:* (single-item wins)
  const inquiryMap = new Map<string, BackfillCandidate>();
  let rawInquiryList = 0;

  try {
    const rawListText = await kv.get(INQUIRIES_KV_KEY, "text");
    if (rawListText !== null) {
      let parsedList: unknown;
      try {
        parsedList = JSON.parse(rawListText);
      } catch {
        anomalies.push({ source: "inquiry", key: INQUIRIES_KV_KEY, reason: "corrupt_json" });
        parsedList = null;
      }
      if (parsedList !== null) {
        if (!Array.isArray(parsedList)) {
          anomalies.push({ source: "inquiry", key: INQUIRIES_KV_KEY, reason: "invalid_list_shape" });
        } else {
          rawInquiryList = parsedList.length;
          for (let idx = 0; idx < parsedList.length; idx++) {
            const parsed = await parseInquiryCandidate(INQUIRIES_KV_KEY, undefined, parsedList[idx], nowIso);
            if (!parsed.ok) {
              anomalies.push({
                source: "inquiry",
                key: `${INQUIRIES_KV_KEY}[${idx}]`,
                reason: parsed.reason,
              });
              continue;
            }
            inquiryMap.set(parsed.candidate.externalId, parsed.candidate);
          }
        }
      }
    }
  } catch {
    anomalies.push({ source: "inquiry", key: INQUIRIES_KV_KEY, reason: "kv_read_error" });
  }

  // Read single-item inquiry records with bounded concurrency (<= 6) and let them override list entries
  await mapWithConcurrency(inquiryKeys, BACKFILL_READ_CONCURRENCY, async (keyMeta) => {
    let rawText: string | null = null;
    try {
      rawText = await kv.get(keyMeta.name, "text");
    } catch {
      anomalies.push({ source: "inquiry", key: keyMeta.name, reason: "kv_read_error" });
      return;
    }
    if (rawText === null) {
      anomalies.push({ source: "inquiry", key: keyMeta.name, reason: "empty_value" });
      return;
    }
    let parsedObj: unknown;
    try {
      parsedObj = JSON.parse(rawText);
    } catch {
      anomalies.push({ source: "inquiry", key: keyMeta.name, reason: "corrupt_json" });
      return;
    }
    const parsed = await parseInquiryCandidate(keyMeta.name, keyMeta.expiration, parsedObj, nowIso);
    if (!parsed.ok) {
      anomalies.push({ source: "inquiry", key: keyMeta.name, reason: parsed.reason });
      return;
    }
    inquiryMap.set(parsed.candidate.externalId, parsed.candidate);
  });

  const allCandidates: BackfillCandidate[] = [
    ...Array.from(submitMap.values()),
    ...Array.from(inquiryMap.values()),
  ];
  const dedupedTotal = allCandidates.length;

  let inserted = 0;
  let alreadyExisted = 0;

  // 4) Idempotently INSERT OR IGNORE into intake_items + intake_events (NEVER notification_outbox!)
  const CHUNK_SIZE = 25;
  for (let i = 0; i < allCandidates.length; i += CHUNK_SIZE) {
    const chunk = allCandidates.slice(i, i + CHUNK_SIZE);
    const itemStmts = chunk.map((c) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO intake_items (
           id, source, external_id, kind, domain, status, revision,
           idempotency_key, content_hash, contact, organization, pricing_url,
           ratio_claim, budget, invoice_type, source_page, note,
           submitter_username, ip_hash, assignee, resolution_reason, evidence_ref,
           legacy_kv_key, legacy_kv_expires_at, import_batch, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', ?, ?, ?, ?, ?)`,
      ).bind(
        c.id,
        c.source,
        c.externalId,
        c.kind,
        c.domain,
        c.status,
        c.contentHash,
        c.contact,
        c.organization,
        c.pricingUrl,
        c.ratioClaim,
        c.budget,
        c.invoiceType,
        c.sourcePage,
        c.note,
        c.submitterUsername,
        c.legacyKvKey,
        c.legacyKvExpiresAt,
        importBatch,
        c.createdAt,
        c.updatedAt,
      ),
    );

    const results = await env.DB.batch(itemStmts);
    const eventStmts: D1PreparedStatement[] = [];

    for (let j = 0; j < chunk.length; j++) {
      const c = chunk[j]!;
      const changes = Number(results[j]?.meta?.changes ?? 0);
      if (changes > 0) {
        inserted++;
        eventStmts.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO intake_events (
               id, item_id, revision, event_type, from_status, to_status, actor, reason, evidence_ref, created_at
             ) VALUES (?, ?, 1, 'imported', '', ?, ?, ?, '', ?)`,
          ).bind(
            `ev_imp_${randomHex(8)}`,
            c.id,
            c.status,
            cleanActor,
            `历史 KV 补录对账（${importBatch}）`,
            nowIso,
          ),
        );
      } else {
        alreadyExisted++;
      }
    }

    if (eventStmts.length > 0) {
      await env.DB.batch(eventStmts);
    }
  }

  return {
    ok: true,
    importBatch,
    rawSubmit,
    rawInquiryItems,
    rawInquiryList,
    dedupedTotal,
    inserted,
    alreadyExisted,
    anomalies,
  };
}
