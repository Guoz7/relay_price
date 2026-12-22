import { Hono, type MiddlewareHandler } from "hono";
import { timingSafeEqual, type Env } from "../env.js";
import {
  backfillLegacyKvToIntake,
  getInboxItemDetail,
  listInboxItems,
  retryInboxNotification,
  transitionInboxItem,
  type IntakeSource,
} from "../lib/intake.js";
import { isAdminUsername } from "../lib/rate-overrides.js";
import { getAuthenticatedUsername, isAllowedOrigin } from "../lib/shield.js";

export const inboxRoutes = new Hono<{ Bindings: Env }>();

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const adminActorByRequest = new WeakMap<Request, string>();

const adminInboxAuthMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  c.header("Cache-Control", "no-store");

  const secret = (c.env.ADMIN_SECRET || c.env.INGEST_SECRET || "").trim();
  const authHeader = (c.req.header("Authorization") || "").trim();
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
  const hasBearerHeader = Boolean(bearerMatch?.[1]);

  let actor: string | null = null;
  if (secret && bearerMatch?.[1] && (await timingSafeEqual(bearerMatch[1].trim(), secret))) {
    actor = "admin-token";
  } else {
    const username = await getAuthenticatedUsername(c);
    if (username && isAdminUsername(username, c.env)) {
      actor = username;
    }
  }

  if (!actor) {
    if (!secret) {
      return c.json({ ok: false, error: "admin_secret_not_configured" }, 503);
    }
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }

  // Reject cross-origin mutating requests that do not carry an explicit Bearer header.
  if (MUTATING_METHODS.has(c.req.method.toUpperCase()) && !hasBearerHeader) {
    const secFetchSite = (c.req.header("sec-fetch-site") || "").trim().toLowerCase();
    if (secFetchSite === "cross-site") {
      return c.json({ ok: false, error: "cross_origin_forbidden" }, 403);
    }
    const origin = (c.req.header("origin") || "").trim();
    if (origin && !isAllowedOrigin(origin, c.env)) {
      return c.json({ ok: false, error: "cross_origin_forbidden" }, 403);
    }
    if (!origin) {
      const referer = (c.req.header("referer") || "").trim();
      if (referer) {
        try {
          const refOrigin = new URL(referer).origin;
          if (!isAllowedOrigin(refOrigin, c.env)) {
            return c.json({ ok: false, error: "cross_origin_forbidden" }, 403);
          }
        } catch {
          return c.json({ ok: false, error: "cross_origin_forbidden" }, 403);
        }
      }
    }
  }

  adminActorByRequest.set(c.req.raw, actor);
  await next();
};

inboxRoutes.use("/admin/inbox", adminInboxAuthMiddleware);
inboxRoutes.use("/admin/inbox/*", adminInboxAuthMiddleware);

function getAdminActor(req: Request): string {
  return adminActorByRequest.get(req) || "admin";
}

function isStorageUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /no such table|D1_ERROR|exceeded.*limit|quota|7500/i.test(msg);
}

/**
 * GET /api/v1/admin/inbox
 * Unified paginated list for station submissions (`submit`) and business inquiries (`inquiry`).
 */
inboxRoutes.get("/admin/inbox", async (c) => {
  const rawSource = (c.req.query("source") || "all").trim().toLowerCase();
  const source: "all" | IntakeSource =
    rawSource === "submit" || rawSource === "inquiry" ? rawSource : "all";
  const status = (c.req.query("status") || "").trim();
  const kind = (c.req.query("kind") || "").trim();
  const q = (c.req.query("q") || "").trim();
  const cursor = (c.req.query("cursor") || "").trim();
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number(limitRaw) : 50;

  try {
    const result = await listInboxItems(c.env, {
      source,
      status: status || undefined,
      kind: kind || undefined,
      q: q || undefined,
      limit: Number.isFinite(limit) ? limit : 50,
      cursor: cursor || undefined,
    });
    return c.json({ ok: true as const, ...result });
  } catch (err) {
    if (isStorageUnavailableError(err)) {
      return c.json({ ok: false, error: "inbox_storage_unavailable", message: "收件箱存储暂不可用" }, 503);
    }
    throw err;
  }
});

/**
 * POST /api/v1/admin/inbox/backfill-kv
 * Exhaustively cursor-paginates legacy KV tickets & inquiries and backfills them into D1 with zero outbox notifications.
 */
inboxRoutes.post("/admin/inbox/backfill-kv", async (c) => {
  const actor = getAdminActor(c.req.raw);
  try {
    const res = await backfillLegacyKvToIntake(c.env, actor);
    if (!res.ok) {
      return c.json({ ok: false, error: res.code, message: res.error }, res.status);
    }
    return c.json(res);
  } catch (err) {
    if (isStorageUnavailableError(err)) {
      return c.json({ ok: false, error: "inbox_storage_unavailable", message: "收件箱存储暂不可用" }, 503);
    }
    throw err;
  }
});

/**
 * GET /api/v1/admin/inbox/:id
 * Returns full intake item detail, ordered audit events, and notification outbox records.
 */
inboxRoutes.get("/admin/inbox/:id", async (c) => {
  const id = decodeURIComponent(c.req.param("id")).trim();
  if (!id) {
    return c.json({ ok: false, error: "invalid_id" }, 400);
  }
  try {
    const detail = await getInboxItemDetail(c.env, id);
    if (!detail) {
      return c.json({ ok: false, error: "item_not_found" }, 404);
    }
    return c.json({ ok: true as const, ...detail });
  } catch (err) {
    if (isStorageUnavailableError(err)) {
      return c.json({ ok: false, error: "inbox_storage_unavailable", message: "收件箱存储暂不可用" }, 503);
    }
    throw err;
  }
});

/**
 * PATCH /api/v1/admin/inbox/:id
 * Transitions status with optimistic concurrency (`expectedRevision`), appending an audit event only when the update commits.
 */
inboxRoutes.patch("/admin/inbox/:id", async (c) => {
  const id = decodeURIComponent(c.req.param("id")).trim();
  if (!id) {
    return c.json({ ok: false, error: "invalid_id" }, 400);
  }
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  const expectedRevision = body.expectedRevision;
  if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
    return c.json(
      { ok: false, error: "expected_revision_required", message: "缺少有效的版本号，请刷新后重试" },
      400,
    );
  }
  const status = typeof body.status === "string" ? body.status.trim() : "";
  if (!status) {
    return c.json({ ok: false, error: "status_required", message: "缺少目标状态" }, 400);
  }

  const actor = getAdminActor(c.req.raw);
  try {
    const res = await transitionInboxItem(c.env, id, {
      status,
      expectedRevision,
      actor,
      reason: typeof body.reason === "string" ? body.reason : undefined,
      evidenceRef: typeof body.evidenceRef === "string" ? body.evidenceRef : undefined,
      assignee: typeof body.assignee === "string" ? body.assignee : undefined,
    });
    if (!res.ok) {
      return c.json(
        {
          ok: false as const,
          error: res.code,
          message: res.error,
          ...(res.currentRevision !== undefined ? { currentRevision: res.currentRevision } : {}),
        },
        res.status,
      );
    }
    return c.json({
      ok: true as const,
      item: res.item,
      event: res.event,
      events: res.events,
      notifications: res.notifications,
    });
  } catch (err) {
    if (isStorageUnavailableError(err)) {
      return c.json({ ok: false, error: "inbox_storage_unavailable", message: "收件箱存储暂不可用" }, 503);
    }
    throw err;
  }
});

/**
 * POST /api/v1/admin/inbox/:id/retry-notify
 * Retries (or triggers) safe-summary webhook delivery for an intake item.
 */
inboxRoutes.post("/admin/inbox/:id/retry-notify", async (c) => {
  const id = decodeURIComponent(c.req.param("id")).trim();
  if (!id) {
    return c.json({ ok: false, error: "invalid_id" }, 400);
  }
  const actor = getAdminActor(c.req.raw);
  try {
    const res = await retryInboxNotification(c.env, id, actor);
    if (!res.ok) {
      return c.json({ ok: false, error: res.code, message: res.error }, res.status);
    }
    return c.json({
      ok: true as const,
      delivered: res.delivered,
      alreadySent: res.alreadySent,
      notification: res.notification,
    });
  } catch (err) {
    if (isStorageUnavailableError(err)) {
      return c.json({ ok: false, error: "inbox_storage_unavailable", message: "收件箱存储暂不可用" }, 503);
    }
    throw err;
  }
});
