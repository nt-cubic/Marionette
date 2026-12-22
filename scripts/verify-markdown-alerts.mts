/**
 * GFM alerts (`> [!NOTE]` / TIP / IMPORTANT / WARNING / CAUTION):
 * marker parsing, mdast transform and rendered markup (class + stripped marker,
 * case-insensitive, multiline, ordinary quotes and partial markers untouched).
 *
 * Run: npx tsx scripts/verify-markdown-alerts.mts
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parseAlertMarker, remarkAlerts, transformAlerts } from "../src/lib/remarkAlerts.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

type MdNode = { type?: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };

function parse(markdown: string): MdNode {
  return fromMarkdown(markdown) as unknown as MdNode;
}

function textOf(node: MdNode): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

function firstBlockquote(tree: MdNode): MdNode {
  const found = (node: MdNode): MdNode | null => {
    if (node.type === "blockquote") return node;
    for (const child of node.children ?? []) {
      const hit = found(child);
      if (hit) return hit;
    }
    return null;
  };
  const hit = found(tree);
  assert.ok(hit, "expected a blockquote");
  return hit;
}

function renderAlertMarkdown(source: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, {
      remarkPlugins: [remarkGfm, remarkAlerts, remarkBreaks],
      components: {
        aside: ({ className, children }: { className?: string; children?: unknown }) =>
          createElement("aside", { className }, children),
      },
    }, source),
  );
}

check("parseAlertMarker reads marker and rest", () => {
  assert.deepEqual(parseAlertMarker("[!NOTE]\nbody"), { kind: "note", rest: "body" });
  assert.deepEqual(parseAlertMarker("[!tip] one line"), { kind: "tip", rest: "one line" });
  assert.equal(parseAlertMarker("[!NOT"), null);
  assert.equal(parseAlertMarker("plain"), null);
});

check("all five alert kinds (case-insensitive) become md-alert asides", () => {
  const cases: Array<[string, string]> = [
    ["NOTE", "note"],
    ["tip", "tip"],
    ["Important", "important"],
    ["WARNING", "warning"],
    ["caution", "caution"],
  ];
  for (const [raw, kind] of cases) {
    const tree = parse(`> [!${raw}]\n> hello`);
    assert.equal(transformAlerts(tree), 1, raw);
    const quote = firstBlockquote(tree);
    assert.equal(quote.data?.hName, "aside");
    const props = quote.data?.hProperties as { className?: string } | undefined;
    assert.equal(props?.className, `md-alert md-alert--${kind}`);
    const text = textOf(quote);
    assert.ok(!text.includes(`[!${raw}]`) && !text.includes("[!"), `marker still visible: ${text}`);
    assert.equal(text.trim(), "hello");
  }
});

check("multiline alert keeps every paragraph, strips only the marker", () => {
  const tree = parse("> [!WARNING]\n> first line\n> second line\n>\n> second paragraph");
  assert.equal(transformAlerts(tree), 1);
  const quote = firstBlockquote(tree);
  assert.equal(quote.children?.length, 2, "both paragraphs survive");
  const text = textOf(quote);
  assert.ok(!text.includes("[!WARNING]"));
  assert.ok(text.includes("first line"));
  assert.ok(text.includes("second line"));
  assert.ok(text.includes("second paragraph"));
});

check("ordinary blockquote and partial marker are left untouched", () => {
  const plain = parse("> just a quote\n> with two lines");
  assert.equal(transformAlerts(plain), 0);
  const quote = firstBlockquote(plain);
  assert.equal(quote.data, undefined);
  assert.ok(textOf(quote).includes("just a quote"));

  const partial = parse("> [!NOT");
  assert.equal(transformAlerts(partial), 0);
  assert.ok(textOf(firstBlockquote(partial)).includes("[!NOT"));
});

check("markers in fenced code are not transformed", () => {
  const tree = parse("```md\n> [!NOTE]\n> code\n```\n");
  assert.equal(transformAlerts(tree), 0);
});

check("rendered HTML carries the callout class and no marker literal", () => {
  const html = renderAlertMarkdown("> [!TIP]\n> use `spec` fences\n>\n> second paragraph");
  assert.ok(html.includes('class="md-alert md-alert--tip"'), html);
  assert.ok(html.includes("use <code>spec</code> fences"));
  assert.ok(!html.includes("[!TIP]"));
  assert.ok(html.includes("<aside"));
});

check("streaming prefixes never crash or leak a half marker into a callout", () => {
  const full = "> [!IMPORTANT]\n> done soon";
  for (let cut = 1; cut <= full.length; cut += 1) {
    const source = full.slice(0, cut);
    const tree = parse(source);
    transformAlerts(tree);
    const html = renderAlertMarkdown(source);
    assert.equal(typeof html, "string");
    if (cut < "> [!IMPORTANT]".length) {
      assert.ok(!html.includes("md-alert"), `partial marker ${cut} should stay a quote: ${html}`);
    }
  }
});

console.log(`verify-markdown-alerts: ${passed} checks OK`);
