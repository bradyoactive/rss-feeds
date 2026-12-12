/**
 * RSS feed for the GitHub Blog's Engineering category.
 *
 * Source: https://blog.github.com/engineering/
 *
 * No query params — the feed serves the posts on the category's first page,
 * newest first.
 *
 * GitHub publishes one feed for the whole blog (blog.github.com/feed/), which
 * mixes engineering with news, security, and product posts. The old WordPress
 * per-category feed, /engineering/feed/, now 301s to that same all-blog feed,
 * so there is no engineering-only feed left to proxy.
 *
 * The blog is a static site. The category page server-renders every card as
 * an `<article>` — a lead "Featured" card, three more featured cards, then the
 * "Latest" grid — each with the post link, title, dek (summary), authors, an
 * ISO `<time datetime>`, and a header image. The first page holds about 19
 * posts spanning several months, which is plenty for a feed. Some cards link
 * to posts filed under other categories (`/ai-and-ml/…`, `/security/…`) that
 * GitHub also tags Engineering; they are kept, as the page shows them.
 */

import { Feed, type Item } from "feed";

const SITE = "https://blog.github.com";
const CATEGORY_URL = `${SITE}/engineering/`;

/**
 * How long a reader or CDN may reuse a response. Engineering blogs publish
 * periodically and feed aggregators poll at most hourly, so a 12-hour window
 * costs nothing in freshness and is the standard caching window across these feeds.
 */
const CACHE_SECONDS = 12 * 60 * 60;

export interface Post {
  /** Absolute post URL. */
  url: string;
  title: string;
  description: string;
  /** Publication timestamp in ms, or null if missing/unparseable. */
  ts: number | null;
  authors: string[];
  /** Absolute header image URL, or "" when the card has none. */
  image: string;
}

export default async function (req: Request): Promise<Response> {
  let posts: Post[];
  try {
    posts = extractPosts(await fetchPage());
  } catch (err) {
    return text(502, `Failed to fetch ${CATEGORY_URL}: ${err}`);
  }

  return buildFeed(posts, new URL(req.url));
}

/** Pure half of the handler: posts in, RSS response out. */
export function buildFeed(posts: Post[], url: URL): Response {
  const items = [...posts].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));

  const xml = renderRss({
    title: "GitHub Blog: Engineering",
    description:
      "An inside look at how GitHub's engineers build and operate GitHub at scale.",
    siteLink: CATEGORY_URL,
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
  const res = await fetch(CATEGORY_URL, {
    headers: {
      "user-agent": "github-engineering-rss (+https://feeds.brady.town)",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${CATEGORY_URL}`);
  return res.text();
}

/**
 * Reads every post card on the category page. Cards are matched by shape —
 * an `<article>` whose `<h3>` links to the post — rather than by class name,
 * because the class names are CSS-module hashes (`_card_1d63n_1`) that change
 * with every rebuild of the site's stylesheet.
 */
export function extractPosts(html: string): Post[] {
  const byUrl = new Map<string, Post>();

  for (const [article] of html.matchAll(/<article\b[\s\S]*?<\/article>/g)) {
    const heading = /<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(article)?.[1];
    if (!heading) continue;

    const href = /<a\b[^>]*\bhref="([^"]+)"/.exec(heading)?.[1];
    const title = decode(stripTags(heading));
    if (!href || !title) continue;

    const url = absolute(decode(href));
    if (byUrl.has(url)) continue;

    const dek =
      /<(?:p|span)\b[^>]*class="[^"]*_dek_[^"]*"[^>]*>([\s\S]*?)<\/(?:p|span)>/.exec(
        article,
      )?.[1] ?? "";

    const authors = [
      ...article.matchAll(/<a\b[^>]*\bdata-author-link[^>]*>([\s\S]*?)<\/a>/g),
    ]
      .map((m) => decode(stripTags(m[1])))
      .filter(Boolean);

    const datetime = /<time\b[^>]*\bdatetime="([^"]+)"/.exec(article)?.[1];

    // The first <img> in a card is the header image; author avatars come
    // after it and sit inside the byline's author link.
    const img = /<img\b[^>]*\bsrc="([^"]+)"[^>]*>/.exec(
      article.replace(/<a\b[^>]*data-author-link[\s\S]*?<\/a>/g, ""),
    )?.[1];

    byUrl.set(url, {
      url,
      title,
      description: decode(stripTags(dek)),
      ts: parseDate(datetime),
      authors: [...new Set(authors)],
      image: img ? absolute(decode(img)) : "",
    });
  }

  if (!byUrl.size) throw new Error("No post cards found on the category page");
  return [...byUrl.values()];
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
      // One <author> element: RSS 2.0 allows only one per item.
      author: p.authors.length
        ? [{ name: clean(p.authors.join(", ")) }]
        : [{ name: "GitHub Engineering" }],
      category: categoriesOf(p.url).map((name) => ({ name })),
      image: p.image || undefined,
    } as Item);
  }

  return out.rss2();
}

/**
 * The category slugs in a post's path, e.g. `/engineering/infrastructure/x/`
 * gives ["engineering", "infrastructure"]. The cards carry no category label,
 * and the path is how the blog itself files a post.
 */
export function categoriesOf(url: string): string[] {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return [];
  }
  return path.split("/").filter(Boolean).slice(0, -1);
}

export function parseDate(v: unknown): number | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const ts = Date.parse(v.trim());
  return Number.isFinite(ts) ? ts : null;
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
