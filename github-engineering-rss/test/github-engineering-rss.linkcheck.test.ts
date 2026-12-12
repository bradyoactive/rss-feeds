/**
 * Live link check for the GitHub Engineering feed. See ../../common/linkcheck.ts.
 *
 *   LIVE=1 node --test test/github-engineering-rss.linkcheck.test.ts
 */

import { buildFeed, extractPosts } from "../github-engineering-rss.ts";
import {
  assertAllServed,
  channelLink,
  fixture,
  liveTest,
  sampleOf,
} from "../../common/linkcheck.ts";

const posts = extractPosts(
  await fixture(import.meta, "github-engineering.html"),
);

liveTest("a sample of post links resolve", async () => {
  await assertAllServed(
    sampleOf(posts.map((p) => p.url)),
    "github engineering post links",
  );
});

liveTest("a sample of header images resolve", async () => {
  await assertAllServed(
    sampleOf([...new Set(posts.map((p) => p.image).filter(Boolean))]),
    "github engineering images",
  );
});

liveTest("the category page the channel links to exists", async () => {
  const res = buildFeed(
    posts,
    new URL("https://feeds.brady.town/github-engineering-rss"),
  );
  await assertAllServed(
    [channelLink(await res.text())],
    "github engineering category page",
  );
});

liveTest("the live category page still renders dated post cards", async () => {
  const res = await fetch("https://blog.github.com/engineering/", {
    headers: {
      "user-agent": "github-engineering-rss (+https://feeds.brady.town)",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`category page: HTTP ${res.status}`);
  const live = extractPosts(await res.text());
  if (live.length < 10) {
    throw new Error(`live page yielded only ${live.length} posts`);
  }
  if (live.some((p) => p.ts === null)) {
    throw new Error("a live post carried an unparseable publication date");
  }
});
