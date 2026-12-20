import { useEffect } from "react";

export interface PageSeoOptions {
  title: string;
  description?: string;
  canonicalPath?: string;
  noindex?: boolean;
  ogType?: string;
}

const CLAIM_ATTR = "data-rp-seo-path";

function canUseDom(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined" && Boolean(document.head);
}

/**
 * Normalize a route/canonical path for SPA head tags:
 * - strips query strings & hashes (`?site=`, `?detail=`, `?sort=`, `?page=` never pollute canonical)
 * - collapses duplicate slashes
 * - removes trailing slashes (except for `/`)
 * - accepts either a relative path or an absolute URL (keeps only its pathname)
 */
export function normalizeCanonicalPath(raw?: string): string {
  const fallback = typeof window !== "undefined" && window.location ? window.location.pathname : "/";
  let value = (raw ?? fallback ?? "").trim();
  if (!value) value = "/";
  if (/^https?:\/\//i.test(value)) {
    try {
      value = new URL(value).pathname || "/";
    } catch {
      value = "/";
    }
  }
  const withoutQuery = value.split(/[?#]/, 1)[0] || "/";
  let normalized = withoutQuery.replace(/\/{2,}/g, "/");
  if (!normalized.startsWith("/")) normalized = `/${normalized}`;
  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, "");
  return normalized || "/";
}

function upsertMeta(attr: "name" | "property", key: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertCanonical(href: string): void {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", "canonical");
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

function markClaimedPath(): void {
  if (!canUseDom()) return;
  const current = normalizeCanonicalPath(window.location.pathname);
  document.documentElement.setAttribute(CLAIM_ATTR, current);
}

/** True when a page-level `usePageSeo` already synchronized the current pathname in this commit. */
export function isPageSeoClaimed(pathname: string): boolean {
  if (!canUseDom()) return false;
  return document.documentElement.getAttribute(CLAIM_ATTR) === normalizeCanonicalPath(pathname);
}

/** Imperatively synchronize SPA head tags (safe to call from effects or fallback route sync). */
export function applyPageSeo(options: PageSeoOptions): void {
  if (!canUseDom()) return;
  const { title, description, canonicalPath, noindex = false, ogType = "website" } = options;
  const origin =
    window.location.origin && window.location.origin !== "null" ? window.location.origin : "";
  const canonicalUrl = `${origin}${normalizeCanonicalPath(canonicalPath)}`;
  const desc = description?.trim();

  document.title = title;
  if (desc) {
    upsertMeta("name", "description", desc);
  }
  upsertCanonical(canonicalUrl);
  upsertMeta("name", "robots", noindex ? "noindex, nofollow" : "index, follow");
  upsertMeta("property", "og:title", title);
  if (desc) {
    upsertMeta("property", "og:description", desc);
    upsertMeta("name", "twitter:description", desc);
  }
  upsertMeta("property", "og:url", canonicalUrl);
  upsertMeta("property", "og:type", ogType);
  upsertMeta("name", "twitter:title", title);
  markClaimedPath();
}

/**
 * Synchronize route-level SEO head tags on SPA navigation.
 * Never restores a stale previous title on unmount: the next route writes its own head.
 */
export function usePageSeo(options: PageSeoOptions): void {
  const { title, description, canonicalPath, noindex = false, ogType = "website" } = options;

  useEffect(() => {
    applyPageSeo({ title, description, canonicalPath, noindex, ogType });
  }, [title, description, canonicalPath, noindex, ogType]);
}
