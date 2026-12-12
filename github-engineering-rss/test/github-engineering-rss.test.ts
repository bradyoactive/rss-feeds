/**
 * Offline tests for the GitHub Engineering feed. The fixture is a capture of
 * the category page HTML. Refresh with:
 *
 *   curl -s -H "User-Agent: github-engineering-rss (+https://feeds.brady.town)" \
 *     -H "Accept: text/html,application/xhtml+xml" \
 *     "https://blog.github.com/engineering/" \
 *     > test/github-engineering.html
 *
 * Run: node --test test/github-engineering-rss.test.ts
 */

import { test } from "node:test";
import {
  absolute,
  buildFeed,
  categoriesOf,
  clean,
  decode,
  extractPosts,
  parseDate,
  type Post,
  renderRss,
} from "../github-engineering-rss.ts";
import { assert, assertEquals } from "../../common/assert.ts";
import { fixture } from "../../common/linkcheck.ts";

const html = await fixture(import.meta, "github-engineering.html");
const posts = extractPosts(html);
const byUrl = (path: string) =>
  posts.find((p) => p.url === `https://blog.github.com${path}`);

test("extracts every post card from the fixture, featured and latest", () => {
  assertEquals(posts.length, 19, "post count");
  assertEquals(new Set(posts.map((p) => p.url)).size, 19, "urls are unique");
  assert(
    posts.every((p) => p.url.startsWith("https://blog.github.com/")),
    "every url is absolute on the blog",
  );
  assert(
    posts.every((p) => p.title && p.description),
    "every post has a title and description",
  );
  assert(
    posts.every((p) => p.authors.length > 0),
    "every post has an author",
  );
  assert(
    posts.every((p) => p.image.startsWith("https://blog.github.com/")),
    "every post has a header image",
  );
  assert(
    posts.every((p) => !p.image.includes("/media/authors/")),
    "an author avatar is never taken for the header image",
  );
});

test("every post in the fixture is dated", () => {
  assert(
    posts.every((p) => typeof p.ts === "number" && Number.isFinite(p.ts)),
    "every timestamp is a valid number",
  );
});

test("reads the lead featured card's fields accurately", () => {
  const p = byUrl(
    "/engineering/engineering-principles/building-the-agent-host-protocol-for-sessions-that-continue-across-devices/",
  )!;
  assert(p, "post exists");
  assertEquals(
    p.title,
    "Building the Agent Host Protocol for sessions that continue across devices",
    "title",
  );
  assert(
    p.description.startsWith("Discover how we built the open Agent Host"),
    "description",
  );
  assertEquals(p.authors, ["Connor Peet", "Rob Lourens"], "authors");
  assertEquals(p.ts, Date.parse("2026-11-17T18:20:40.000Z"), "date");
  assertEquals(
    p.image,
    "https://blog.github.com/wp-content/uploads/2026/11/agents-everywhere.png",
    "image",
  );
});

test("reads a grid card and decodes its entities", () => {
  const p = byUrl(
    "/engineering/architecture-optimization/inside-githubs-new-git-storage-architecture/",
  )!;
  assert(p, "post exists");
  assertEquals(
    p.title,
    "Inside GitHub’s new Git storage architecture",
    "title",
  );
  assertEquals(p.authors, ["Karthik Raman", "Brian Celenza"], "authors");
  assertEquals(p.ts, Date.parse("2026-11-05T20:23:21.000Z"), "date");
});

test("keeps cross-filed posts the category page lists", () => {
  assert(
    byUrl(
      "/ai-and-ml/github-copilot/how-we-make-ai-coding-more-cost-efficient-without-sacrificing-task-quality/",
    ),
    "an ai-and-ml post shown on the engineering page is kept",
  );
});

test("buildFeed orders items newest first and sets headers", async () => {
  const shuffled = [...posts].reverse();
  const res = buildFeed(
    shuffled,
    new URL("https://feeds.brady.town/github-engineering-rss"),
  );
  assertEquals(res.status, 200);
  assertEquals(
    res.headers.get("content-type"),
    "application/rss+xml; charset=utf-8",
  );
  assertEquals(res.headers.get("cache-control"), "public, max-age=43200");

  const xml = await res.text();
  const dates = [...xml.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)].map((m) =>
    Date.parse(m[1]),
  );
  assertEquals(dates.length, posts.length, "every item dated");
  assert(
    dates.every((d, i) => i === 0 || dates[i - 1] >= d),
    "items newest first",
  );
  assert(
    xml.includes("<link>https://blog.github.com/engineering/</link>"),
    "channel links to the category page",
  );
});

test("renderRss emits one author, path categories and an image", () => {
  const sample: Post[] = [
    {
      url: "https://blog.github.com/engineering/infrastructure/a-post/",
      title: "A post",
      description: "About things",
      ts: Date.UTC(2026, 9, 13),
      authors: ["Jane Doe", "John Roe"],
      image: "https://blog.github.com/wp-content/uploads/x.png",
    },
  ];
  const xml = renderRss({
    title: "GitHub Blog: Engineering",
    description: "d",
    siteLink: "https://blog.github.com/engineering/",
    feedUrl: "https://feeds.brady.town/github-engineering-rss",
    items: sample,
  });

  assert(xml.includes("<title><![CDATA[A post]]></title>"), "item title");
  assert(
    xml.includes(
      '<guid isPermaLink="true">https://blog.github.com/engineering/infrastructure/a-post/</guid>',
    ),
    "permalink guid",
  );
  assertEquals(
    [...xml.matchAll(/<author>/g)].length,
    1,
    "a single author element",
  );
  assert(xml.includes("<author>Jane Doe, John Roe</author>"), "authors joined");
  assert(xml.includes("<category>engineering</category>"), "category");
  assert(xml.includes("<category>infrastructure</category>"), "subcategory");
  assert(
    xml.includes(
      '<enclosure url="https://blog.github.com/wp-content/uploads/x.png"',
    ),
    "image enclosure",
  );
});

test("categoriesOf reads the category slugs from a post path", () => {
  assertEquals(
    categoriesOf("https://blog.github.com/engineering/infrastructure/x/"),
    ["engineering", "infrastructure"],
  );
  assertEquals(categoriesOf("https://blog.github.com/engineering/x/"), [
    "engineering",
  ]);
  assertEquals(categoriesOf("not a url"), []);
});

test("helpers: parseDate, absolute, decode, clean", () => {
  assertEquals(
    parseDate("2026-05-25T14:30:00.000Z"),
    Date.parse("2026-05-25T14:30:00.000Z"),
  );
  assertEquals(parseDate("not a date"), null);
  assertEquals(parseDate(undefined), null);
  assertEquals(
    absolute("/engineering/x/"),
    "https://blog.github.com/engineering/x/",
  );
  assertEquals(absolute("https://other.com/a"), "https://other.com/a");
  assertEquals(decode("GitHub&#39;s &amp; &#x2019;"), "GitHub's & ’");
  assertEquals(clean("a\x00b\x0Bc"), "abc");
});

test("throws when the page has no post cards", () => {
  let threw = false;
  try {
    extractPosts("<html><body>Nothing here</body></html>");
  } catch {
    threw = true;
  }
  assert(threw, "should throw on a page without cards");
});
