/**
 * RSS feed for nextcard's articles: credit card news, offers and guides.
 *
 * Source: https://www.nextcard.com/articles
 *
 * No query params — the feed serves the featured article and the "Latest
 * news" grid on the first page, newest first.
 *
 * nextcard publishes no feed of its own (`/articles/rss.xml` and friends fall
 * through to the articles page), and its sitemap carries no publication
 * dates, so the listing page is scraped. It is a server-rendered Next.js page:
 *
 *   - a featured hero, linking to one article, with a display date such as
 *     "Dec 13, 2026" but no `<time>` and no summary;
 *   - "Latest news": about 15 cards, each an `<a href="/articles/…">` around
 *     an `<article>` with an `<h3>` title, a truncated summary, the author,
 *     an ISO `<time dateTime>` and a cover image;
 *   - "Hotel Guides" and "Dining Guides": cards for programmatically generated
 *     city guides. Those are left out on purpose. The hotel guides' dates are
 *     restamped to midnight every day, so they would read as six new posts each
 *     morning, and both sections are reference pages that update in place
 *     rather than news. Each has its own hub page on the site.
 *
 * Cover images go through Next's `/_next/image?url=…` optimiser; the feed
 * unwraps that to the original URL so a reader can fetch it directly. Most of
 * those originals are extensionless S3 keys that serve PNG or JPEG, so the
 * handler asks S3 for each one's Content-Type (a HEAD per image, in parallel)
 * rather than let the `feed` library guess a type from the path and write
 * `type="image//cms/articles/…"`.
 */

import { Feed, type Item } from "feed";

const SITE = "https://www.nextcard.com";
const LISTING_URL = `${SITE}/articles`;

/**
 * How long a reader or CDN may reuse a response. nextcard posts a few articles
 * a day at most and feed aggregators poll at most hourly, so a 12-hour window
 * costs little in freshness and is the standard caching window across these feeds.
 */
const CACHE_SECONDS = 12 * 60 * 60;

export interface Post {
  /** Absolute article URL. */
  url: string;
  title: string;
  /** The card's summary, or "" (the featured hero has none). */
  description: string;
  /** Publication timestamp in ms, or null if missing/unparseable. */
  ts: number | null;
  author: string;
  /** Absolute cover image URL, or "" when the card has none. */
  image: string;
  /** The image's MIME type, e.g. "image/png", or "" before it is known. */
  imageType: string;
}

export default async function (req: Request): Promise<Response> {
  let posts: Post[];
  try {
    posts = await withImageTypes(extractPosts(await fetchPage()));
  } catch (err) {
    return text(502, `Failed to fetch ${LISTING_URL}: ${err}`);
  }

  return buildFeed(posts, new URL(req.url));
}

/** Pure half of the handler: posts in, RSS response out. */
export function buildFeed(posts: Post[], url: URL): Response {
  const items = [...posts].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));

  const xml = renderRss({
    title: "nextcard: Articles",
    description:
      "Credit card news, offers and guides to card benefits from nextcard.",
    siteLink: LISTING_URL,
    feedUrl: `${url.origin}${url.pathname}`,
    items,
  });

  return new Response(xml, {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      "cache-control": `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

async function fetchPage(): Promise<string> {
  const res = await fetch(LISTING_URL, {
    headers: {
      "user-agent": "nextcard-articles-rss (+https://feeds.brady.town)",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${LISTING_URL}`);
  return res.text();
}

/**
 * Fills in each post's `imageType`: from the file extension when the URL has
 * one, else from a HEAD request. A failed lookup falls back to image/jpeg
 * rather than failing the feed; readers sniff images regardless.
 */
export async function withImageTypes(
  posts: Post[],
  head: (url: string) => Promise<string | null> = headContentType,
): Promise<Post[]> {
  return Promise.all(
    posts.map(async (p) => {
      if (!p.image || p.imageType) return p;
      const type =
        typeFromExtension(p.image) ??
        (await head(p.image).catch(() => null)) ??
        "image/jpeg";
      return { ...p, imageType: type };
    }),
  );
}

async function headContentType(url: string): Promise<string | null> {
  const res = await fetch(url, { method: "HEAD" });
  await res.body?.cancel();
  if (!res.ok) return null;
  const type = res.headers.get("content-type")?.split(";")[0].trim();
  return type?.startsWith("image/") ? type : null;
}

const EXTENSION_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
};

export function typeFromExtension(url: string): string | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return (ext && EXTENSION_TYPES[ext]) || null;
}

/**
 * Reads the featured hero and the "Latest news" cards. Cards are matched by
 * shape and the sections by their headings, not by class names: the classes
 * are Tailwind utilities that change whenever the design is touched.
 */
export function extractPosts(html: string): Post[] {
  const byUrl = new Map<string, Post>();

  // Everything before the "Hotel Guides" heading: the hero and Latest news.
  // If the heading is ever renamed, fall back to the first <h2> after
  // "Latest news" so the guide sections still stay out.
  const latestAt = html.search(/<h2\b[^>]*>\s*Latest news\s*<\/h2>/i);
  let end = html.search(/<h2\b[^>]*>\s*Hotel Guides\s*<\/h2>/i);
  if (end < 0 && latestAt >= 0) {
    const next = html.slice(latestAt + 1).search(/<h2\b/);
    if (next >= 0) end = latestAt + 1 + next;
  }
  const scope = end >= 0 ? html.slice(0, end) : html;

  const hero = extractHero(latestAt >= 0 ? scope.slice(0, latestAt) : "");
  if (hero) byUrl.set(hero.url, hero);

  for (const m of scope.matchAll(
    /<a\b[^>]*\bhref="(\/articles\/[^"]+)"[^>]*>\s*(<article\b[\s\S]*?<\/article>)/g,
  )) {
    const [, href, article] = m;
    const title = decode(
      stripTags(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(article)?.[1] ?? ""),
    );
    if (!title) continue;

    const url = absolute(decode(href));
    if (byUrl.has(url)) continue;

    // The summary is the first <div> right after the title.
    const summary =
      /<\/h3>\s*<div\b[^>]*>([\s\S]*?)<\/div>/.exec(article)?.[1] ?? "";
    const datetime = /<time\b[^>]*\bdateTime="([^"]+)"/i.exec(article)?.[1];

    byUrl.set(url, {
      url,
      title,
      description: decode(stripTags(summary)),
      ts: parseDate(datetime),
      author: authorOf(article),
      image: imageOf(article),
      imageType: "",
    });
  }

  if (!byUrl.size) throw new Error("No article cards found on the page");
  return [...byUrl.values()];
}

/**
 * The featured hero: one link to an article with an `<h2>` title and a plain
 * date ("Dec 13, 2026") in a `<span>` above it.
 */
function extractHero(html: string): Post | null {
  for (const [a, href] of html.matchAll(
    /<a\b[^>]*\bhref="(\/articles\/[^"]+)"[^>]*>[\s\S]*?<\/a>/g,
  )) {
    const title = decode(
      stripTags(/<h2\b[^>]*>([\s\S]*?)<\/h2>/.exec(a)?.[1] ?? ""),
    );
    if (!title) continue;

    const date = [...a.matchAll(/<span\b[^>]*>([^<]+)<\/span>/g)]
      .map((m) => decode(m[1]).trim())
      .find((s) => /^[A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}$/.test(s));

    return {
      url: absolute(decode(href)),
      title,
      description: "",
      ts: parseDisplayDate(date),
      author: authorOf(a),
      image: imageOf(a),
      imageType: "",
    };
  }
  return null;
}

/** The byline: the text `<span>` that follows the avatar. */
function authorOf(html: string): string {
  const m =
    /data-slot="avatar"[\s\S]*?<\/span><\/span>\s*<span\b[^>]*>([^<]+)<\/span>/.exec(
      html,
    );
  return m ? decode(m[1]).trim() : "";
}

function imageOf(html: string): string {
  const src = /<img\b[^>]*\bsrc="([^"]+)"/.exec(html)?.[1];
  return src ? unwrapNextImage(absolute(decode(src))) : "";
}

/**
 * `/_next/image?url=<original>&w=…&q=…` → the original URL. Anything else is
 * returned as is.
 */
export function unwrapNextImage(src: string): string {
  try {
    const u = new URL(src);
    if (u.pathname !== "/_next/image") return src;
    const original = u.searchParams.get("url");
    return original ? new URL(original, SITE).href : src;
  } catch {
    return src;
  }
}

export function renderRss(feed: {
  title: string;
  description: string;
  siteLink: string;
  feedUrl: string;
  items: Post[];
}): string {
  const dates = feed.items
    .map((p) => p.ts)
    .filter((ts): ts is number => ts !== null);

  const out = new Feed({
    title: clean(feed.title),
    description: clean(feed.description),
    link: feed.siteLink,
    language: "en",
    updated: new Date(dates.length ? Math.max(...dates) : Date.now()),
    feedLinks: { rss: feed.feedUrl },
    generator: false,
  });

  for (const p of feed.items) {
    out.addItem({
      title: clean(p.title),
      link: p.url,
      ...(p.ts !== null ? { date: new Date(p.ts) } : {}),
      description: clean(p.description) || undefined,
      author: [{ name: clean(p.author) || "nextcard team" }],
      image: p.image
        ? {
            url: p.image,
            type: p.imageType || typeFromExtension(p.image) || "image/jpeg",
          }
        : undefined,
    } as Item);
  }

  return out.rss2();
}

export function parseDate(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const ts = Date.parse(v.trim());
  return Number.isFinite(ts) ? ts : null;
}

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/**
 * "Dec 13, 2026" → that day at 00:00 UTC. Parsed by hand: `Date.parse` of
 * this form is implementation-defined and reads it in local time.
 */
export function parseDisplayDate(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/.exec(v.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  return Date.UTC(Number(m[3]), month, Number(m[2]));
}

export function absolute(href: string): string {
  try {
    return new URL(href, SITE).href;
  } catch {
    return href;
  }
}

function stripTags(s: string): string {
  return s
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCodePoint(parseInt(h, 16)),
    )
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** Strips characters illegal in XML 1.0 (control characters). */
export function clean(s: string): string {
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
