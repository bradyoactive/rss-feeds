/**
 * RSS feed for James Islington's writing progress updates.
 *
 * Source: https://jamesislington.com/updates.html
 *
 * No query params. Every update on the page becomes an item, newest first.
 *
 * The site publishes no feed of its own (`/feed`, `/rss.xml`, `/atom.xml` and
 * friends all 404) and the page has no `<link rel="alternate">`, so it is
 * scraped. It is a hand-edited static page, one section per book:
 *
 *   <div id="hierarchy3" class="content-wrap …">
 *     <h3 …>Hierarchy, Book 3 - The Justice of One</h3>
 *     <h4 …>As at 12/2026</h4>
 *     <span class="lead">…the update…</span>
 *     <br /><br /><br />
 *     <h4 …>As at 09/2026</h4>
 *     …
 *
 * A few retired sections (Licanius Book 2, "Untitled Side Project") have no
 * id; those are keyed by a slug of their heading instead.
 *
 * An update is identified by its section and month, so the same quarterly
 * update posted under two books gives two items. The page gives only a month,
 * so each item is dated the 1st of that month (UTC). Hand editing leaves some
 * `<span class="lead">` unclosed, so an update's body is everything from its
 * `<h4>` to the next one (or the end of the section), not the span's contents.
 *
 * The page has no anchor per update, only per section, so the item link points
 * at the section and the guid (not a permalink) carries the month.
 */

import { Feed, type Item } from "feed";

const SITE = "https://jamesislington.com";
const PAGE_URL = `${SITE}/updates.html`;

/**
 * How long a reader or CDN may reuse a response. Updates arrive quarterly, so
 * the standard 12-hour window across these feeds costs nothing in freshness.
 */
const CACHE_SECONDS = 12 * 60 * 60;

export interface Update {
  /** The book section's id on the page, e.g. "hierarchy3". */
  section: string;
  /** The section's heading, e.g. "Hierarchy, Book 3 - The Justice of One". */
  book: string;
  /** "YYYY-MM". */
  month: string;
  /** 00:00 UTC on the 1st of that month, in ms. */
  ts: number;
  /** The update's body as HTML, with links made absolute. */
  html: string;
}

export default async function (req: Request): Promise<Response> {
  let updates: Update[];
  try {
    updates = extractUpdates(await fetchPage());
  } catch (err) {
    return text(502, `Failed to fetch ${PAGE_URL}: ${err}`);
  }
  return buildFeed(updates, new URL(req.url));
}

async function fetchPage(): Promise<string> {
  const res = await fetch(PAGE_URL, {
    headers: {
      "user-agent": "jamesislington-updates-rss (+https://feeds.brady.town)",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${PAGE_URL}`);
  return res.text();
}

/** Pure half of the handler: updates in, RSS response out. */
export function buildFeed(updates: Update[], url: URL): Response {
  // Newest first; within a month, keep page order (the stable sort does).
  const items = [...updates].sort((a, b) => b.ts - a.ts);
  const latest = items.length ? items[0].ts : Date.now();

  const feed = new Feed({
    title: "James Islington: Updates",
    description:
      "James Islington's progress updates on the Hierarchy series, Scion and other projects.",
    link: PAGE_URL,
    language: "en",
    updated: new Date(latest),
    feedLinks: { rss: `${url.origin}${url.pathname}` },
    generator: false,
  });

  for (const u of items) {
    feed.addItem({
      title: clean(`${shortBook(u.book)}: ${monthName(u.month)} update`),
      link: `${PAGE_URL}#${u.section}`,
      guid: `${PAGE_URL}#${u.section}/${u.month}`,
      date: new Date(u.ts),
      description: clean(summary(u.html)),
      content: clean(u.html),
      author: [{ name: "James Islington" }],
    } as Item);
  }

  return new Response(feed.rss2(), {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      "cache-control": `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

/**
 * Reads every "As at MM/YYYY" update in every book section. Sections are
 * found by their `content-wrap` divs and updates by their `<h4>` headings;
 * the inline styles and spacing around them vary from section to section.
 */
export function extractUpdates(html: string): Update[] {
  const starts = [
    ...html.matchAll(/<div\b[^>]*\bclass="content-wrap\b[^>]*>/g),
  ];
  const contentEnd = html.search(/<\/section>\s*<!--\s*#content end/);

  const updates: Update[] = [];
  starts.forEach((m, i) => {
    const from = m.index!;
    const to =
      starts[i + 1]?.index ?? (contentEnd >= 0 ? contentEnd : html.length);
    const body = html.slice(from, to);
    const book = decode(
      stripTags(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(body)?.[1] ?? ""),
    );
    if (!book) return;
    const section = /\bid="([^"]+)"/.exec(m[0])?.[1] ?? slugify(book);

    const heads = [
      ...body.matchAll(/<h4\b[^>]*>\s*As at (\d{1,2})\/(\d{4})\s*<\/h4>/gi),
    ];
    heads.forEach((h, j) => {
      const month = Number(h[1]);
      const year = Number(h[2]);
      if (month < 1 || month > 12) return;
      const start = h.index! + h[0].length;
      const end = heads[j + 1]?.index ?? body.length;
      updates.push({
        section,
        book,
        month: `${year}-${String(month).padStart(2, "0")}`,
        ts: Date.UTC(year, month - 1, 1),
        html: tidy(body.slice(start, end)),
      });
    });
  });

  if (!updates.length) throw new Error("No updates found on the page");
  return updates;
}

/**
 * An update's raw markup → clean HTML: drops the wrapping spans, the closing
 * divs of the section and the trailing `<br>` spacers, collapses whitespace,
 * and makes relative links absolute.
 */
export function tidy(raw: string): string {
  return raw
    .replace(/<\/?(span|div)\b[^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .replace(/^(\s|<br\s*\/?>)+|(\s|<br\s*\/?>)+$/gi, "")
    .replace(/\s*(<br\s*\/?>)\s*/gi, "$1")
    .replace(
      /\b(href|src)="([^"]*)"/gi,
      (_, attr, url) =>
        `${attr}="${absolute(decode(url)).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`,
    )
    .replace(/ & /g, " &amp; ")
    .trim();
}

/** The first paragraph, as plain text, for readers that show a summary. */
export function summary(html: string): string {
  const first = html.split(/<br\s*\/?>\s*<br\s*\/?>/i)[0];
  return decode(stripTags(first));
}

/**
 * "Hierarchy, Book 3 - The Justice of One" → "The Justice of One"; a heading
 * with no book title after a dash ("Scion", "Other Projects") is kept whole.
 */
export function shortBook(book: string): string {
  const m = /^.*?,\s*Book\s+\d+\s*[-–—]\s*(.+)$/i.exec(book);
  return m ? m[1].trim() : book;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "2026-12" → "December 2026". */
export function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export function absolute(href: string): string {
  try {
    return new URL(href, PAGE_URL).href;
  } catch {
    return href;
  }
}

/** "Untitled Side Project" → "untitled-side-project". */
export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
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
