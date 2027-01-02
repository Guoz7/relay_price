import type { Env } from "../env.js";
import { normalizeSubmitDomain } from "../lib/intake.js";
import { enqueueDemandEnrich, listDemandEnrichQueue } from "../lib/scheduler.js";
import { getSnapshotStationByDomain } from "../lib/snapshot.js";

// The demand scheduler retains up to 400 indexed tickets. Only the first 50 are shown.
const QUEUE_CAPACITY = 400;
const DISPLAY_LIMIT = 50;

async function requireListedDomain(env: Env, domain: string): Promise<string> {
  const host = typeof domain === "string" ? domain.trim().toLowerCase() : "";
  if (normalizeSubmitDomain(host) !== host || !/\.(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host)) {
    throw new Error("invalid_domain");
  }
  if (await getSnapshotStationByDomain(env, host)) return host;

  const station = await env.DB.prepare("SELECT 1 FROM stations WHERE domain = ?").bind(host).first();
  if (!station) throw new Error("invalid_domain");
  return host;
}

export async function collectionQueue(env: Env, domain?: string) {
  const host = domain === undefined ? undefined : await requireListedDomain(env, domain);
  if (!env.AUTH_KV) throw new Error("kv_unconfigured");

  let tickets = await listDemandEnrichQueue(env, QUEUE_CAPACITY, true);
  if (host && !tickets.some((ticket) => ticket.domain === host && ticket.fieldsNeeded.includes("iframe"))) {
    // A full index drops its lowest-ranked ticket on insertion. Keep existing tickets intact.
    if (tickets.length >= QUEUE_CAPACITY && !tickets.some(t=>t.domain===host)) throw new Error("queue_full");
    await enqueueDemandEnrich(env, {
      domain: host,
      explicit: true,
      fieldsNeeded: ["iframe"],
      strictRead: true,
      requesterHash: "collection-admin",
    });
    tickets = await listDemandEnrichQueue(env, QUEUE_CAPACITY, true);
    if (!tickets.some((ticket) => ticket.domain === host && ticket.fieldsNeeded.includes("iframe"))) throw new Error("queue_write_unconfirmed");
  }

  const iframe = tickets.filter(t=>t.fieldsNeeded.includes("iframe"));
  return {
    total: iframe.length,
    items: iframe.slice(0, DISPLAY_LIMIT).map((ticket) => ({
      domain: ticket.domain,
      priority: ticket.tier,
      requestedAt: ticket.lastRequestedAt,
    })),
  };
}
