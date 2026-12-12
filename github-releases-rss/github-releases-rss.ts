/**
 * RSS feed of any public GitHub repository's published Releases.
 *
 *   /github-releases-rss/<owner>/<repo>
 *
 * Source: https://github.com/<owner>/<repo>/releases
 *
 * Why not GitHub's own `releases.atom`: despite the name, that feed is built
 * from the repository's git tags, so it carries an entry for every tag whether
 * or not a Release was ever published for it. A monorepo that tags each
 * package and each mobile build — karakeep-app/karakeep tags ios/*, android/*,
 * cli/*, mcp/*, sdk/* and extension/* alongside its v* releases — fills that
 * feed with empty entries the Releases page never shows. The REST endpoint
 * `GET /repos/{owner}/{repo}/releases` returns only published Releases (drafts
 * need push access, which the token below does not have), so this feed lists
 * what the Releases page lists, pre-releases included. One request.
 *
 * The `html+json` media type makes the API render each release's Markdown
 * notes to `body_html`, so the notes go into the feed as GitHub shows them.
 *
 * Authentication, optional but needed in practice:
 *
 *   GITHUB_TOKEN   any token that can read public repositories — a
 *     fine-grained token with no permissions is enough. Anonymous API calls
 *     are capped at 60 an hour per IP, and a Worker's outbound address is
 *     shared, so without one the feed fails most of the time. With one the cap
 *     is 5,000 an hour.
 *
 * Anyone who knows this URL can point it at any repository, spending that
 * token's quota. Responses are therefore kept in the Workers cache for an
 * hour per repository, so repeat requests never reach GitHub.
 *
 * PUBLISHED_AT: `published_at`, when the Release was published — the date the
 * Releases page shows. A Release published long after its tag was pushed
 * reads as new, which is what a reader of release notes wants.
 */

import { Feed, type Item } from "feed";

const API = "https://api.github.com";
const SITE = "https://github.com";

/** The API's default page; more than any reader shows, fewer than a backlog. */
const PER_PAGE = 30;

/** Releases are rare events and FreshRSS polls at most hourly. */
const CACHE_SECONDS = 60 * 60;

const TOKEN_VAR = "GITHUB_TOKEN";

/** GitHub requires a User-Agent on API requests and rejects requests without one. */
const USER_AGENT = "rss-feeds.github-releases (RSS bridge)";

/** GitHub's rules: logins are alphanumeric or single hyphens, at most 39. */
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** Repository names: letters, digits, `.`, `-`, `_`; at most 100; not `.` or `..`. */
const REPO_RE = /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

export interface Release {
  /** The Release's page on github.com — the item's identity. */
  url: string;
  tag: string;
  /** The Release title; falls back to the tag, as the Releases page does. */
  title: string;
  author: string;
  /** Release notes, rendered by GitHub. Empty when there are none. */
  bodyHtml: string;
  /** Publication time in ms. */
  publishedAt: number;
  prerelease: boolean;
}

export interface Repo {
  owner: string;
  repo: string;
}

export default async function (
  req: Request,
  env: Record<string, string | undefined> = {},
): Promise<Response> {
  const url = new URL(req.url);
  const target = parseRepo(url.pathname);
  if (!target) {
    return text(
      404,
      "Not found — use /github-releases-rss/<owner>/<repo>, e.g. /github-releases-rss/karakeep-app/karakeep",
    );
  }

  const cache = workersCache();
  const cacheKey = new Request(`${url.origin}${url.pathname}`);
  const hit = await cache?.match(cacheKey);
  if (hit) return hit;

  const res = await fetchReleases(target, env[TOKEN_VAR]?.trim());
  if (!res.ok) return upstreamError(res, target, !!env[TOKEN_VAR]?.trim());

  const out = buildFeed(extractReleases(await res.json()), target, url);
  await cache?.put(cacheKey, out.clone());
  return out;
}

/**
 * `/github-releases-rss/<owner>/<repo>`, with or without a trailing slash.
 * Anything else, including a name GitHub could not have issued, is null.
 */
export function parseRepo(pathname: string): Repo | null {
  const parts = pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length !== 3) return null;
  const [, owner, repo] = parts;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo)) return null;
  return { owner, repo };
}

/** Pure half of the handler: releases in, RSS response out. */
export function buildFeed(
  releases: Release[],
  target: Repo,
  url: URL,
): Response {
  const name = `${target.owner}/${target.repo}`;
  const xml = renderRss({
    title: `${name} releases`,
    description: `Published releases of ${name} on GitHub.`,
    siteLink: `${SITE}/${name}/releases`,
    feedUrl: `${url.origin}${url.pathname}`,
    items: releases,
  });

  return new Response(xml, {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      "cache-control": `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

function fetchReleases(target: Repo, token?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "user-agent": USER_AGENT,
    accept: "application/vnd.github.html+json",
    "x-github-api-version": "2022-11-28",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const path = `/repos/${target.owner}/${target.repo}/releases?per_page=${PER_PAGE}`;
  return fetch(`${API}${path}`, { headers });
}

/**
 * 404 means the repository does not exist or is private, and says so. A
 * rate limit is 503 with GitHub's own reset time as Retry-After, so a reader
 * backs off instead of retrying into the same wall. Anything else is 502.
 */
async function upstreamError(
  res: Response,
  target: Repo,
  hasToken: boolean,
): Promise<Response> {
  await res.body?.cancel();
  const name = `${target.owner}/${target.repo}`;

  if (res.status === 404) {
    return text(404, `No public GitHub repository ${name}`);
  }

  const limited =
    res.status === 429 ||
    (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0");
  if (limited) {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const wait = Number.isFinite(reset)
      ? Math.max(60, Math.ceil(reset - Date.now() / 1000))
      : Number(res.headers.get("retry-after")) || 3600;
    const hint = hasToken
      ? ""
      : ` — anonymous requests are capped at 60 an hour; set ${TOKEN_VAR}`;
    return text(503, `GitHub rate limit reached for ${name}${hint}`, {
      "retry-after": String(wait),
    });
  }

  return text(502, `Failed to fetch releases of ${name}: HTTP ${res.status}`);
}

/** Reads the API's array of Release objects, newest first as returned. */
export function extractReleases(payload: unknown): Release[] {
  const seen = new Set<string>();
  const releases: Release[] = [];

  for (const r of list(payload)) {
    const url = str(r.html_url);
    const tag = str(r.tag_name);
    // A draft has no public page; it only appears for tokens with push access.
    if (!url.startsWith(`${SITE}/`) || !tag || r.draft === true) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const published = Date.parse(str(r.published_at) || str(r.created_at));
    releases.push({
      url,
      tag,
      title: str(r.name) || tag,
      author: str(obj(r.author)?.login),
      bodyHtml: str(r.body_html),
      publishedAt: Number.isFinite(published) ? published : 0,
      prerelease: r.prerelease === true,
    });
  }

  return releases;
}

export function renderRss(feed: {
  title: string;
  description: string;
  siteLink: string;
  feedUrl: string;
  items: Release[];
}): string {
  const dates = feed.items.map((r) => r.publishedAt).filter(Boolean);
  const out = new Feed({
    title: clean(feed.title),
    description: clean(feed.description),
    link: feed.siteLink,
    language: "en",
    updated: new Date(dates.length ? Math.max(...dates) : Date.now()),
    feedLinks: { rss: feed.feedUrl },
    generator: false,
  });

  for (const r of feed.items) {
    out.addItem({
      title: clean(r.title),
      id: r.url,
      link: r.url,
      ...(r.publishedAt ? { date: new Date(r.publishedAt) } : {}),
      description: clean(describe(r)),
      author: r.author ? [{ name: clean(r.author) }] : undefined,
      // The Releases page badges pre-releases; a category is the feed's badge.
      category: r.prerelease ? [{ name: "Pre-release" }] : [],
    } as Item);
  }

  return out.rss2();
}

/** HTML body: the notes, then the tag, so an untitled release still says what it is. */
function describe(r: Release): string {
  const parts: string[] = [];
  if (r.bodyHtml) parts.push(r.bodyHtml);
  const label = r.prerelease ? `Pre-release ${r.tag}` : r.tag;
  parts.push(`<p><a href="${esc(r.url)}">${esc(label)} on GitHub</a></p>`);
  return parts.join("\n");
}

/**
 * The Workers cache, or null where there is none (Node, in the tests). Typed
 * loosely because `caches.default` is a Workers extension the DOM lib lacks.
 */
function workersCache(): Cache | null {
  const c = (globalThis as { caches?: { default?: Cache } }).caches;
  return c?.default ?? null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function list(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.map(obj).filter((x) => x !== null) : [];
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Strips characters illegal in XML 1.0, which the feed library passes through. */
function clean(s: string): string {
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

function text(
  status: number,
  body: string,
  extra: Record<string, string> = {},
): Response {
  return new Response(`${body}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...extra },
  });
}
