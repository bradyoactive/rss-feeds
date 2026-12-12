/**
 * Live checks for the GitHub releases feed. See ../../common/linkcheck.ts.
 *
 *   LIVE=1 node --test test/github-releases-rss.linkcheck.test.ts
 *
 * Anonymous GitHub API calls are capped at 60 an hour per IP. Set GITHUB_TOKEN
 * to run these from a shared address.
 */

import handler from "../github-releases-rss.ts";
import { assertAllServed, liveTest, sampleOf } from "../../common/linkcheck.ts";

const env = { GITHUB_TOKEN: process.env.GITHUB_TOKEN };

liveTest("karakeep's feed lists only its published v* releases", async () => {
  const res = await handler(
    new Request(
      "https://feeds.example/github-releases-rss/karakeep-app/karakeep",
    ),
    env,
  );
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body}`);

  const links = [
    ...body.matchAll(/<link>([^<]*releases\/tag\/[^<]*)<\/link>/g),
  ].map((m) => m[1].replace(/&amp;/g, "&"));
  if (links.length < 10) {
    throw new Error(`only ${links.length} releases — suspiciously few`);
  }
  // The tag-only builds that crowd releases.atom must not appear here.
  const stray = links.filter((l) => !/\/tag\/v\d/.test(l));
  if (stray.length) throw new Error(`non-release tags:\n${stray.join("\n")}`);

  await assertAllServed(sampleOf(links), "release pages");
});

liveTest("a missing repository is a 404", async () => {
  const res = await handler(
    new Request(
      "https://feeds.example/github-releases-rss/karakeep-app/no-such-repo-xyz",
    ),
    env,
  );
  await res.body?.cancel();
  if (res.status !== 404) throw new Error(`expected 404, got ${res.status}`);
});
