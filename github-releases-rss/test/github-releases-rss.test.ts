/**
 * Offline tests for the GitHub releases feed.
 *
 * The fixture is NOT a capture. The GitHub API was unreachable from the
 * sandbox this was written in, so `github-releases.json` is a hand-built
 * response in the documented shape of `GET /repos/{owner}/{repo}/releases`
 * with `Accept: application/vnd.github.html+json`, holding one of each case
 * the parser has to handle: a draft, a pre-release, an untitled release with
 * no notes, a control character and markup in a title, a duplicate, a release
 * with no `published_at`, and two entries that are not releases. Replace it
 * with a real one when you can reach the API:
 *
 *   curl -s -H 'Accept: application/vnd.github.html+json' \
 *     'https://api.github.com/repos/karakeep-app/karakeep/releases?per_page=30' \
 *     -o test/github-releases.json
 *
 * Run: node --test test/github-releases-rss.test.ts
 */

import { test, afterEach } from "node:test";
import { readFile } from "node:fs/promises";
import { XMLParser } from "fast-xml-parser";
import handler, {
  buildFeed,
  extractReleases,
  parseRepo,
} from "../github-releases-rss.ts";
import router from "../../index.ts";
import { assert, assertEquals } from "../../common/assert.ts";

const fixtureText = await readFile(
  new URL("./github-releases.json", import.meta.url),
  "utf8",
);
const releases = extractReleases(JSON.parse(fixtureText));
const byTag = (tag: string) => releases.find((r) => r.tag === tag)!;

const TARGET = { owner: "karakeep-app", repo: "karakeep" };
const FEED_URL =
  "https://feeds.example/github-releases-rss/karakeep-app/karakeep";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Replaces fetch with one canned answer, recording what was asked. */
function stubFetch(res: () => Response): { calls: Request[] } {
  const calls: Request[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    return res();
  }) as typeof fetch;
  return { calls };
}

function items(xml: string): any[] {
  const doc = new XMLParser({ ignoreAttributes: false }).parse(xml);
  const item = doc.rss.channel.item ?? [];
  return Array.isArray(item) ? item : [item];
}

test("parses owner and repo from the path", () => {
  assertEquals(
    parseRepo("/github-releases-rss/karakeep-app/karakeep"),
    TARGET,
    "plain",
  );
  assertEquals(
    parseRepo("/github-releases-rss/karakeep-app/karakeep/"),
    TARGET,
    "trailing slash",
  );
  assertEquals(
    parseRepo("/github-releases-rss/a/b.c_d-e"),
    { owner: "a", repo: "b.c_d-e" },
    "repo punctuation",
  );
});

test("rejects paths GitHub could not have issued", () => {
  for (const path of [
    "/github-releases-rss",
    "/github-releases-rss/karakeep-app",
    "/github-releases-rss/karakeep-app/karakeep/releases",
    "/github-releases-rss/-bad/repo",
    "/github-releases-rss/bad-/repo",
    "/github-releases-rss/ba--d/repo",
    "/github-releases-rss/owner/..",
    "/github-releases-rss/owner/.",
    "/github-releases-rss/owner/re%2Fpo",
    "/github-releases-rss/owner/re?po",
    `/github-releases-rss/${"a".repeat(40)}/repo`,
  ]) {
    assertEquals(parseRepo(path), null, path);
  }
});

test("keeps published releases in API order", () => {
  assertEquals(
    releases.map((r) => r.tag),
    ["v0.37.0-rc.1", "v0.36.0", "v0.35.1", "v0.35.0", "v0.34.0"],
    "tags",
  );
});

test("drops drafts, duplicates and non-releases", () => {
  assertEquals(
    releases.filter((r) => r.tag === "v0.37.0-rc.1").length,
    1,
    "only the published rc",
  );
  assertEquals(byTag("v0.37.0-rc.1").title, "0.37.0 RC 1", "not the draft");
  assertEquals(
    byTag("v0.35.0").title.includes("duplicate"),
    false,
    "first wins",
  );
  assert(!releases.some((r) => r.tag === "broken"), "no html_url, no item");
});

test("reads a release", () => {
  const r = byTag("v0.36.0");
  assertEquals(
    r.url,
    "https://github.com/karakeep-app/karakeep/releases/tag/v0.36.0",
    "url",
  );
  assertEquals(r.title, "0.36.0", "title");
  assertEquals(r.author, "MohamedBassem", "author");
  assertEquals(r.publishedAt, Date.parse("2026-11-20T18:30:00Z"), "date");
  assert(r.bodyHtml.startsWith("<h2>Highlights</h2>"), "notes kept as HTML");
  assertEquals(r.prerelease, false, "not a pre-release");
  assertEquals(byTag("v0.37.0-rc.1").prerelease, true, "pre-release kept");
});

test("falls back like the Releases page does", () => {
  const untitled = byTag("v0.35.1");
  assertEquals(untitled.title, "v0.35.1", "untitled release shows its tag");
  assertEquals(untitled.bodyHtml, "", "no notes");
  assertEquals(
    byTag("v0.34.0").publishedAt,
    Date.parse("2026-09-01T00:00:00Z"),
    "created_at when published_at is missing",
  );
});

test("renders valid RSS", async () => {
  const res = buildFeed(releases, TARGET, new URL(FEED_URL));
  assertEquals(
    res.headers.get("content-type"),
    "application/rss+xml; charset=utf-8",
    "content-type",
  );
  assertEquals(
    res.headers.get("cache-control"),
    "public, max-age=3600",
    "cache-control",
  );
  const xml = await res.text();
  assert(!/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(xml), "no XML-illegal chars");

  const doc = new XMLParser({ ignoreAttributes: false }).parse(xml);
  const channel = doc.rss.channel;
  assertEquals(channel.title, "karakeep-app/karakeep releases", "title");
  assertEquals(
    channel.link,
    "https://github.com/karakeep-app/karakeep/releases",
    "channel link",
  );

  const list = items(xml);
  assertEquals(list.length, 5, "item count");
  assertEquals(list[1].title, "0.36.0", "item title");
  assertEquals(list[1].link, byTag("v0.36.0").url, "item link");
  assertEquals(list[1].guid["#text"], byTag("v0.36.0").url, "guid");
  assertEquals(
    new Date(list[1].pubDate).toISOString(),
    "2026-11-20T18:30:00.000Z",
    "pubDate",
  );
  assert(
    list[1].description.includes("<code>search</code> &amp; tags"),
    "notes in the description",
  );
  assertEquals(list[0].category, "Pre-release", "pre-release is marked");
  assertEquals(list[1].category, undefined, "a release is not");
  assert(
    list[2].description.includes(">v0.35.1 on GitHub</a>"),
    "an empty release still names its tag",
  );
  assertEquals(
    list[3].title,
    '0.35.0 (New "year" <release>)',
    "control character stripped, markup escaped",
  );
});

test("an empty repository is an empty feed, not an error", async () => {
  const xml = await buildFeed([], TARGET, new URL(FEED_URL)).text();
  assertEquals(items(xml).length, 0, "no items");
});

test("handler asks the API for rendered notes, with the token", async () => {
  const { calls } = stubFetch(() => new Response(fixtureText));
  const res = await handler(new Request(FEED_URL), { GITHUB_TOKEN: " tok " });
  assertEquals(res.status, 200, "status");
  assertEquals(items(await res.text()).length, 5, "items");

  assertEquals(calls.length, 1, "one request");
  assertEquals(
    calls[0].url,
    "https://api.github.com/repos/karakeep-app/karakeep/releases?per_page=30",
    "endpoint",
  );
  assertEquals(
    calls[0].headers.get("accept"),
    "application/vnd.github.html+json",
    "accept",
  );
  assertEquals(calls[0].headers.get("authorization"), "Bearer tok", "token");
  assert(calls[0].headers.get("user-agent"), "GitHub requires a User-Agent");
});

test("handler works anonymously without a token", async () => {
  const { calls } = stubFetch(() => new Response(fixtureText));
  const res = await handler(new Request(FEED_URL), {});
  assertEquals(res.status, 200, "status");
  assertEquals(calls[0].headers.get("authorization"), null, "no auth header");
});

test("handler maps a missing repository to 404", async () => {
  stubFetch(() => new Response("{}", { status: 404 }));
  const res = await handler(new Request(FEED_URL), { GITHUB_TOKEN: "tok" });
  assertEquals(res.status, 404, "status");
  assert((await res.text()).includes("karakeep-app/karakeep"), "names it");
});

test("handler maps a rate limit to 503 with Retry-After", async () => {
  const reset = Math.floor(Date.now() / 1000) + 600;
  stubFetch(
    () =>
      new Response("{}", {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        },
      }),
  );
  const res = await handler(new Request(FEED_URL), {});
  assertEquals(res.status, 503, "status");
  const wait = Number(res.headers.get("retry-after"));
  assert(wait > 550 && wait <= 600, `retry-after ${wait}`);
  assert((await res.text()).includes("GITHUB_TOKEN"), "names the variable");
});

test("handler maps other failures to 502", async () => {
  stubFetch(() => new Response("{}", { status: 500 }));
  const res = await handler(new Request(FEED_URL), {});
  assertEquals(res.status, 502, "status");
});

test("handler rejects a bad path without calling GitHub", async () => {
  const { calls } = stubFetch(() => new Response(fixtureText));
  const res = await handler(
    new Request("https://feeds.example/github-releases-rss/only-owner"),
    {},
  );
  assertEquals(res.status, 404, "status");
  assertEquals(calls.length, 0, "no request");
});

test("the router passes owner/repo paths to this feed only", async () => {
  stubFetch(() => new Response(fixtureText));
  const ok = await router.fetch(new Request(FEED_URL), {});
  assertEquals(ok.status, 200, "github-releases-rss/<owner>/<repo>");

  const other = await router.fetch(
    new Request("https://feeds.example/hex-engineering-rss/extra"),
    {},
  );
  assertEquals(other.status, 404, "other feeds still match exactly");

  const unknown = await router.fetch(
    new Request("https://feeds.example/nope/a/b"),
    {},
  );
  assertEquals(unknown.status, 404, "unknown feed");
});
