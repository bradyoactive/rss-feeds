/**
 * Live link check for the nextcard articles feed. See ../../common/linkcheck.ts.
 *
 *   LIVE=1 node --test test/nextcard-articles-rss.linkcheck.test.ts
 */

import { extractPosts, withImageTypes } from "../nextcard-articles-rss.ts";
import {
  assertAllServed,
  fixture,
  liveTest,
  sampleOf,
} from "../../common/linkcheck.ts";

const posts = extractPosts(
  await fixture(import.meta, "nextcard-articles.html"),
);

liveTest("a sample of article links resolve", async () => {
  await assertAllServed(
    sampleOf(posts.map((p) => p.url)),
    "nextcard article links",
  );
});

liveTest("a sample of cover images resolve", async () => {
  await assertAllServed(
    sampleOf([...new Set(posts.map((p) => p.image).filter(Boolean))]),
    "nextcard cover images",
  );
});

liveTest("the live page still renders dated article cards", async () => {
  const res = await fetch("https://www.nextcard.com/articles", {
    headers: {
      "user-agent": "nextcard-articles-rss (+https://feeds.brady.town)",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`articles page: HTTP ${res.status}`);
  const live = await withImageTypes(extractPosts(await res.text()));
  if (live.length < 8) {
    throw new Error(`live page yielded only ${live.length} posts`);
  }
  if (live.some((p) => p.ts === null)) {
    throw new Error("a live post carried an unparseable publication date");
  }
  const untyped = live.filter(
    (p) => p.image && !p.imageType.startsWith("image/"),
  );
  if (untyped.length) {
    throw new Error(`images without a type: ${untyped.map((p) => p.image)}`);
  }
});
