/**
 * Offline tests for the James Islington updates feed. The fixture is a
 * verbatim capture of the updates page. Refresh with:
 *
 *   curl -s -H "User-Agent: jamesislington-updates-rss (+https://feeds.brady.town)" \
 *     "https://jamesislington.com/updates.html" \
 *     > test/jamesislington-updates.html
 *
 * Run: node --test test/jamesislington-updates-rss.test.ts
 */

import { test } from "node:test";
import { XMLParser } from "fast-xml-parser";
import {
  buildFeed,
  extractUpdates,
  monthName,
  shortBook,
  summary,
  tidy,
} from "../jamesislington-updates-rss.ts";
import { assert, assertEquals } from "../../common/assert.ts";
import { fixture } from "../../common/linkcheck.ts";

const html = await fixture(import.meta, "jamesislington-updates.html");
const updates = extractUpdates(html);
const find = (section: string, month: string) =>
  updates.find((u) => u.section === section && u.month === month);

test("extracts every dated update from every section", () => {
  assertEquals(updates.length, 45, "update count");
  assertEquals(
    new Set(updates.map((u) => `${u.section}/${u.month}`)).size,
    45,
    "section and month identify each update",
  );
  assertEquals(
    [...new Set(updates.map((u) => u.section))],
    [
      "hierarchy3",
      "scion",
      "hierarchy2",
      "hierarchy1",
      "licanius3",
      "the-licanius-trilogy-book-2-an-echo-of-things-to-come",
      "untitled-side-project",
      "other",
    ],
    "sections, id-less ones slugged from their heading",
  );
});

test("reads the newest update whole, without markup from around it", () => {
  const u = find("hierarchy3", "2026-12")!;
  assert(u, "exists");
  assertEquals(u.book, "Hierarchy, Book 3 - The Justice of One", "book");
  assertEquals(u.ts, Date.UTC(2026, 11, 1), "dated the 1st of its month");
  assert(u.html.startsWith("So draft 2 has hit 150,000 words"), "start");
  assert(u.html.endsWith("progress update in March!"), "end");
  assert(!/<\/?(span|div|h\d)\b/.test(u.html), "no wrapper tags");
  assert(u.html.includes("<i>The Justice of One</i>"), "inline tags kept");
});

test("an update in an unclosed span stops at the next heading", () => {
  const u = find("hierarchy2", "2025-03")!;
  assert(u.html.includes("<b>November 11, 2025</b>"), "body");
  assert(!u.html.includes("As at"), "does not run into the next update");
});

test("the last update of a section does not run into the next section", () => {
  for (const u of updates) {
    assert(!/<h3\b|As at \d/.test(u.html), `${u.section}/${u.month}`);
  }
});

test("relative links are made absolute and ampersands escaped", () => {
  assert(
    find("licanius3", "2019-09")!.html.includes(
      'href="https://jamesislington.com/light_archive.html"',
    ),
    "archive link",
  );
  assertEquals(
    tidy('<a href="a.html?x=1&y=2">A & B</a>'),
    '<a href="https://jamesislington.com/a.html?x=1&amp;y=2">A &amp; B</a>',
  );
});

test("titles name the book and the month", () => {
  assertEquals(
    shortBook("Hierarchy, Book 3 - The Justice of One"),
    "The Justice of One",
  );
  assertEquals(shortBook("Scion"), "Scion");
  assertEquals(shortBook("Other Projects"), "Other Projects");
  assertEquals(monthName("2026-12"), "December 2026");
  assertEquals(summary("One <i>two</i>.<br /><br />Three."), "One two .");
});

test("buildFeed orders items newest first with unique guids", async () => {
  const res = buildFeed(
    [...updates].reverse(),
    new URL("https://feeds.brady.town/jamesislington-updates-rss?x=1"),
  );
  assertEquals(res.status, 200);
  assertEquals(
    res.headers.get("content-type"),
    "application/rss+xml; charset=utf-8",
  );
  const doc = new XMLParser({ ignoreAttributes: false }).parse(
    await res.text(),
  );
  const channel = doc.rss.channel;
  assertEquals(channel.link, "https://jamesislington.com/updates.html", "link");
  assertEquals(
    channel["atom:link"]["@_href"],
    "https://feeds.brady.town/jamesislington-updates-rss",
    "self link drops the query",
  );
  const items = channel.item;
  assertEquals(items.length, 45, "item count");
  assertEquals(items[0].title, "The Justice of One: December 2026 update");
  assertEquals(
    items[0].link,
    "https://jamesislington.com/updates.html#hierarchy3",
  );
  assertEquals(
    items[0].guid["#text"],
    "https://jamesislington.com/updates.html#hierarchy3/2026-12",
    "guid",
  );
  assertEquals(
    new Set(items.map((i: any) => i.guid["#text"])).size,
    45,
    "unique guids",
  );
  const dates = items.map((i: { pubDate: string }) => Date.parse(i.pubDate));
  assert(
    dates.every((d: number, i: number) => i === 0 || dates[i - 1] >= d),
    "newest first",
  );
});

test("extractUpdates throws on a page without updates", () => {
  let threw = false;
  try {
    extractUpdates("<html><body><h3>Nothing</h3></body></html>");
  } catch {
    threw = true;
  }
  assert(threw, "throws");
});
