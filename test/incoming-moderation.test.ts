import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseNoticeOverview,
  parseReportOverview,
} from "../src/incoming-moderation.js";
import { parseOverview } from "../src/spotnet.js";
import { signedOverview } from "./fixtures.js";
test("incoming reports are strictly typed references, never content or authenticated votes", () => {
  const line =
    "1\tREPORT <target@spot.net> Example\tReporter\tTue, 14 Nov 2023 22:13:20 +0000\t<report@spot.net>\t\t100\t1";
  assert.equal(parseReportOverview(line)?.spotId, "target@spot.net");
  for (const bad of [
    line.replace("REPORT", "DELETE"),
    line.replace("<target@spot.net>", "target@spot.net"),
    line.replace("<report@spot.net>", "<target@spot.net>"),
    line.replace("2023", "invalid"),
    line.replace("Reporter", "x".repeat(1001)),
  ])
    assert.equal(parseReportOverview(bad), null);
});
test("withdrawals require signed command and identity, not merely hashcash or matching display name", () => {
  const line = signedOverview({ title: "DISPOSE target@spot.net - Example" });
  assert.equal(parseOverview(line), null);
  const notice = parseNoticeOverview(line)!;
  assert.equal(notice.spotId, "target@spot.net");
  assert.equal(notice.authority, "author");
  assert.match(notice.posterKey!, /^[a-f0-9]{64}$/);
  assert.equal(
    parseNoticeOverview(line.replace("target@spot.net", "victim@spot.net")),
    null,
  );
  assert.equal(parseNoticeOverview(line.replace("DISPOSE", "REMOVE")), null);
  assert.equal(
    parseNoticeOverview(line.replace("Test poster", "Impersonator")),
    null,
  );
  assert.equal(parseNoticeOverview(line.replace("@17a04", "@12a04")), null);
  // Date headers are not authenticated: authorization uses the signed header timestamp.
  assert.equal(
    parseNoticeOverview(
      line.replace(
        "Tue, 14 Nov 2023 22:13:20 +0000",
        "Tue, 14 Nov 2000 22:13:20 +0000",
      ),
    )?.postedAt,
    notice.postedAt,
  );
  assert.equal(parseNoticeOverview(signedOverview()), null);
  assert.ok(
    parseNoticeOverview(
      signedOverview({ title: "DELETE <target@spot.net> Example" }),
    ),
  );
});

test("a signed display name cannot impersonate the moderator key ID", () => {
  const notice = parseNoticeOverview(
    signedOverview({
      title: "REMOVE target@spot.net",
      poster: "Fake moderator @12",
    }),
  );
  assert.equal(notice?.authority, "author");
});
