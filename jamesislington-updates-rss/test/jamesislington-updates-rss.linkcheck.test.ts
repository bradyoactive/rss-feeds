/**
 * Live link check for the James Islington updates feed. See
 * ../../common/linkcheck.ts.
 *
 *   LIVE=1 node --test test/jamesislington-updates-rss.linkcheck.test.ts
 */

import { extractUpdates } from "../jamesislington-updates-rss.ts";
import { liveTest } from "../../common/linkcheck.ts";

liveTest("the live page still yields dated updates", async () => {
  const res = await fetch("https://jamesislington.com/updates.html", {
    headers: {
      "user-agent": "jamesislington-updates-rss (+https://feeds.brady.town)",
      accept: "text/html,application/xhtml+xml",
    },
  });
  if (!res.ok) throw new Error(`updates page: HTTP ${res.status}`);
  const live = extractUpdates(await res.text());
  if (live.length < 40) {
    throw new Error(`live page yielded only ${live.length} updates`);
  }
  if (!live.some((u) => u.section === "hierarchy3")) {
    throw new Error("no updates for the current book (hierarchy3)");
  }
});
