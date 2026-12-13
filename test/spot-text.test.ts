import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync } from "node:fs";
import { SpotText } from "../web/SpotText.js";
const render = (text: string) =>
  renderToStaticMarkup(createElement(SpotText, { text }));

test("all bundled smileys render inline, including repeated flags", () => {
  const files = readdirSync(
    new URL("../static/smileys/", import.meta.url),
  ).filter((f) => f.endsWith(".png"));
  assert.equal(files.length, 30);
  for (const file of files)
    assert.ok(
      render(`[img=${file.slice(0, -4)}]`).includes(`src="/smileys/${file}"`),
    );
  const result = render("[img=vlag] [img=VLAG] LET OP! [img=vlag]");
  assert.equal((result.match(/<img /g) ?? []).length, 3);
  assert.ok(result.includes("LET OP!"));
});

test("untrusted HTML and non-bundled image codes remain escaped text", () => {
  const result = render(
    "[img=https://example.com/tracker] [img=unknown] <script>alert(1)</script><img src=x onerror=alert(1)>",
  );
  assert.ok(!result.includes("<img"));
  assert.ok(!result.includes("<script"));
  assert.ok(result.includes("[img=unknown]"));
  assert.ok(result.includes("&lt;script&gt;"));
  assert.equal(render("[b]Hello[/b][br]world"), "Hello\nworld");
});
