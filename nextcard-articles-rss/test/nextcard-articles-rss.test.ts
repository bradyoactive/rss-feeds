/**
 * Offline tests for the nextcard articles feed. The fixture is a capture of
 * the articles page with its <script> tags removed (they are Next.js runtime
 * payload the feed never reads, and half the page's weight). Refresh with:
 *
 *   curl -s -H "User-Agent: nextcard-articles-rss (+https://feeds.brady.town)" \
 *     -H "Accept: text/html,application/xhtml+xml" \
 *     "https://www.nextcard.com/articles" \
 *     | perl -0pe 's/<script\b.*?<\/script>//gs' \
 *     > test/nextcard-articles.html
 *
 * Run: node --test test/nextcard-articles-rss.test.ts
 */

import { test } from "node:test";
import { XMLParser } from "fast-xml-parser";
import {
  buildFeed,
  extractPosts,
  parseDisplayDate,
  typeFromExtension,
  unwrapNextImage,
  withImageTypes,
} from "../nextcard-articles-rss.ts";
import { assert, assertEquals } from "../../common/assert.ts";
import { fixture } from "../../common/linkcheck.ts";

const html = await fixture(import.meta, "nextcard-articles.html");
const posts = extractPosts(html);
const byPath = (path: string) =>
  posts.find((p) => p.url === `https://www.nextcard.com/articles/${path}`);

test("extracts the featured article and every Latest news card", () => {
  assertEquals(posts.length, 16, "post count");
  assertEquals(new Set(posts.map((p) => p.url)).size, 16, "urls are unique");
  assert(
    posts.every((p) => p.url.startsWith("https://www.nextcard.com/articles/")),
    "every url is an absolute article url",
  );
  assert(
    posts.every((p) => p.title && typeof p.ts === "number"),
    "every post has a title and a date",
  );
  assert(
    posts.every((p) => p.author === "nextcard team"),
    "every post has the byline",
  );
});

test("leaves out the generated hotel and dining guides and the hub links", () => {
  for (const path of [
    "chase-edit-hotels-in-miami",
    "inkind-restaurants-detroit",
    "sapphire-reserve-dining-restaurants-in-portland-me",
    "hotel-guides",
    "dining-guides",
    "page/2",
  ]) {
    assert(!byPath(path), `${path} is not an item`);
  }
});

test("reads the featured hero, which has a display date and no summary", () => {
  const p = byPath("atmos-for-business-guide")!;
  assert(p, "hero exists");
  assertEquals(
    p.title,
    "Atmos for Business Guide: Earn 10x With the Atmos Card",
    "title",
  );
  assertEquals(p.ts, Date.UTC(2026, 11, 13), "date");
  assertEquals(p.description, "", "description");
  assertEquals(
    p.image,
    "https://nextcard-static.s3.us-east-1.amazonaws.com/cms/articles/v1/media/m577vhphj5vb0t5er26p2c4m4x8ksxnf/2eda00a6-a2ac-4d59-9f14-a0af7531ea2a",
    "image is unwrapped from /_next/image",
  );
});

test("reads a Latest news card and decodes its entities", () => {
  const p = byPath("bilt-lufthansa")!;
  assert(p, "post exists");
  assertEquals(
    p.title,
    "Bilt Adds Lufthansa Miles & More as 1:1 Transfer Partner",
    "title",
  );
  assertEquals(p.ts, Date.parse("2026-12-10T14:31:24.764Z"), "date");
  assert(p.description.startsWith("Starting today 12/10/2026"), "summary");

  const hertz = byPath(
    "whats-the-hertz-presidents-circle-benefit-on-the-venture-x",
  )!;
  assertEquals(
    hertz.title,
    "Hertz President's Circle on Venture X (Feb 2026)",
    "numeric entity decoded",
  );
});

test("parseDisplayDate reads the hero's date as UTC midnight", () => {
  assertEquals(parseDisplayDate("Dec 13, 2026"), Date.UTC(2026, 11, 13));
  assertEquals(parseDisplayDate("September 1, 2026"), Date.UTC(2026, 8, 1));
  assertEquals(parseDisplayDate("3d ago"), null);
  assertEquals(parseDisplayDate(undefined), null);
});

test("unwrapNextImage returns the optimiser's source url", () => {
  assertEquals(
    unwrapNextImage(
      "https://www.nextcard.com/_next/image?url=https%3A%2F%2Fx.test%2Fa.png&w=640&q=75",
    ),
    "https://x.test/a.png",
  );
  assertEquals(
    unwrapNextImage(
      "https://www.nextcard.com/_next/image?url=%2Fresearch%2Frome.jpg&w=640",
    ),
    "https://www.nextcard.com/research/rome.jpg",
    "a site-relative source is made absolute",
  );
  assertEquals(unwrapNextImage("https://x.test/b.jpg"), "https://x.test/b.jpg");
});

test("withImageTypes uses the extension, else a HEAD lookup, else jpeg", async () => {
  assertEquals(typeFromExtension("https://x.test/a.webp"), "image/webp");
  assertEquals(typeFromExtension("https://x.test/a.JPG"), "image/jpeg");
  assertEquals(typeFromExtension("https://x.test/media/abc-123"), null);

  const asked: string[] = [];
  const typed = await withImageTypes(
    [
      { ...posts[0], image: "https://x.test/a.png" },
      { ...posts[1], image: "https://x.test/media/known" },
      { ...posts[2], image: "https://x.test/media/broken" },
      { ...posts[3], image: "" },
    ],
    async (url) => {
      asked.push(url);
      if (url.endsWith("broken")) throw new Error("network");
      return "image/png";
    },
  );
  assertEquals(
    typed.map((p) => p.imageType),
    ["image/png", "image/png", "image/jpeg", ""],
    "types",
  );
  assertEquals(
    asked,
    ["https://x.test/media/known", "https://x.test/media/broken"],
    "only extensionless images are looked up",
  );
});

test("buildFeed orders items newest first with valid enclosures", async () => {
  const typed = posts.map((p) => ({ ...p, imageType: "image/png" }));
  const res = buildFeed(
    [...typed].reverse(),
    new URL("https://feeds.brady.town/nextcard-articles-rss?x=1"),
  );
  assertEquals(res.status, 200);
  assertEquals(
    res.headers.get("content-type"),
    "application/rss+xml; charset=utf-8",
    "content-type",
  );

  const doc = new XMLParser({ ignoreAttributes: false }).parse(
    await res.text(),
  );
  const channel = doc.rss.channel;
  assertEquals(channel.link, "https://www.nextcard.com/articles", "link");
  assertEquals(
    channel["atom:link"]["@_href"],
    "https://feeds.brady.town/nextcard-articles-rss",
    "self link drops the query",
  );

  const items = channel.item;
  assertEquals(items.length, 16, "item count");
  const dates = items.map((i: { pubDate: string }) => Date.parse(i.pubDate));
  assert(
    dates.every((d: number, i: number) => i === 0 || dates[i - 1] >= d),
    "newest first",
  );
  assertEquals(
    items[0].link,
    "https://www.nextcard.com/articles/atmos-for-business-guide",
    "newest item",
  );
  assert(
    items.every(
      (i: { enclosure: Record<string, string> }) =>
        i.enclosure["@_type"] === "image/png",
    ),
    "every enclosure carries the looked-up type",
  );
});

test("extractPosts throws on a page without article cards", () => {
  let threw = false;
  try {
    extractPosts("<html><body><h2>Latest news</h2></body></html>");
  } catch {
    threw = true;
  }
  assert(threw, "throws");
});
