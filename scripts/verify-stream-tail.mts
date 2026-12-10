/**
 * The streaming tail (`lib/streamTail.ts`, `lib/wordSpans.ts`), ported from
 * opencode-rune:
 *
 * 1. A half-arrived reply never shows markdown markers: an open emphasis,
 *    strike, code span or link is parsed as already closed, a marker run at
 *    the very end waits for the next character, and a trailing `|` line waits
 *    until it is a table (or isn't).
 * 2. At every point of a stream, the text on screen is the start of the text
 *    the finished reply will show — no marker shows and then goes, no word
 *    changes.
 * 3. Word spans: every prose word is its own element so a new one can fade in
 *    once (Rune's word reveal); code is left alone and whitespace untouched.
 *
 * Run: npx tsx scripts/verify-stream-tail.mts
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { unified } from "unified";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { closeStreamingTail } from "../src/lib/streamTail.ts";
import { chainStart, makeWordSpansPlugin, wrapWords, type HastNode, type RevealChain, type WordRevealState } from "../src/lib/wordSpans.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const PLUGINS = { remarkPlugins: [remarkGfm, remarkBreaks], rehypePlugins: [] };

/** The visible text of a markdown source, whitespace collapsed away. */
function shownText(source: string): string {
  const html = renderToStaticMarkup(createElement(ReactMarkdown, { ...PLUGINS, urlTransform: (url: string) => url }, source));
  const text = html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'");
  return text.replace(/\s+/g, "");
}

const whole = (doc: string) => shownText(doc);
const patched = (source: string) => closeStreamingTail(source);

console.log("the tail reads as what it is about to become:");

check("an open span closes for the parse, markers never show", () => {
  assert.equal(patched("…and **Settings ›"), "…and **Settings ›**");
  assert.equal(patched("an _important"), "an _important_");
  assert.equal(patched("was ~~old"), "was ~~old~~");
  assert.equal(patched("Run `cargo te"), "Run `cargo te`");
  assert.equal(patched("**bold _and em"), "**bold _and em_**");
  // A closer half typed: the lone `*` waits, the strong still closes.
  assert.equal(patched("…and **Settings › Appearance*"), "…and **Settings › Appearance**");
});

check("a link still arriving draws as a link", () => {
  assert.equal(patched("see [the do"), "see [the do]()");
  assert.equal(patched("see [the docs]"), "see [the docs]()");
  assert.equal(patched("see [the docs]("), "see [the docs]()");
  assert.equal(patched("see [the docs](https://ex"), "see [the docs](https://ex)");
  // A `[` that isn't a link's shows as written; a word's own never hides.
  assert.equal(patched("cite [1] here"), "cite [1] here");
  assert.equal(patched("xs[0"), "xs[0");
});

check("markers at the very end wait for the next character", () => {
  assert.equal(patched("…and **"), "…and");
  assert.equal(patched("…and *"), "…and");
  assert.equal(patched("use `"), "use");
  assert.equal(patched("**`"), "");
  assert.equal(patched("a **b** _"), "a **b**");
  // Those that can't open stay: a word's own `_` or `*`, and `*` between spaces.
  assert.equal(patched("snake_"), "snake_");
  assert.equal(patched("2*"), "2*");
  assert.equal(shownText(patched("2 * ")), "2*");
  assert.equal(patched("takes ~5 min"), "takes ~5 min");
});

check("a task box's open bracket waits; a list star becomes a bullet without showing", () => {
  assert.equal(patched("- [x"), "-");
  assert.equal(patched("Steps:\n\n*"), "Steps:");
  assert.equal(shownText(patched("- [x")), "");
});

check("a trailing pipe line waits until it is a table, or isn't", () => {
  assert.equal(patched("| a | **b"), "");
  assert.equal(patched("| a | b |"), "");
  assert.equal(patched("| a | b |\n|---"), "");
  assert.equal(patched("| a | b |\n|---|---|\n| c | **d"), "| a | b |\n|---|---|\n| c | **d**");
  // A pipe line after a finished table row is a row, not a new header.
  assert.equal(patched("| a |\n|---|\n| c |"), "| a |\n|---|\n| c |");
});

check("nothing open comes back unchanged", () => {
  for (const doc of ["plain text", "2 * 3 = 6", "https://example.com/a_b_c", "**done**", "- [ ] todo\n- [x] done", "```ts\nconst a = 1;\n```"]) {
    assert.equal(patched(doc), doc, doc);
  }
  // Inside code the markers are text: never patched.
  assert.equal(patched("```ts\nconst a = **b"), "```ts\nconst a = **b");
  assert.equal(patched("    indented `code"), "    indented `code");
  // Escaped markers are text.
  assert.equal(patched("\\*not em"), "\\*not em");
});

check("the stream's text is always the start of the finished reply's text", () => {
  const docs = [
    "…and **Settings › Appearance**…",
    "Open **Settings › Appearance** to change it.",
    "**Note:** run `cargo test` and *then* ~~not~~ this.",
    "Mix **bold _and em_** end, an __under__ and `` a`b `` here.",
    "# Heading with **bold**\n\nSee https://example.com/a_b_c and 2 * 3 = 6, snake_case_name.",
    "- item **one**\n- item `two`\n\n> quoted *em*",
    "See [the **docs**](https://example.com/a_b \"t\") and *[more](y)*.",
    "- [ ] todo\n- [x] done",
    "| a | **b** |\n|---|---|\n| `c` | *d* |",
  ];
  for (const doc of docs) {
    const target = whole(doc);
    for (let end = 1; end <= doc.length; end += 1) {
      const prefix = doc.slice(0, end);
      const text = whole(patched(prefix));
      assert.ok(
        target.startsWith(text),
        `${JSON.stringify(prefix)} shows ${JSON.stringify(text)}, not the start of ${JSON.stringify(target)}`,
      );
    }
  }
});

check("and its markers, which the raw prefix shows, are gone", () => {
  const markers = /[*`_~[\]]/;
  for (const prefix of ["a **bo", "a `co", "an _im", "a ~~st", "see [the do"]) {
    assert.ok(markers.test(whole(prefix)), `${JSON.stringify(prefix)} was expected to show markers raw`);
    assert.ok(!/[*`_~]/.test(whole(patched(prefix))), `${JSON.stringify(patched(prefix))} still shows markers`);
  }
});

console.log("\nword spans (the fade unit):");

const p = (value: string, offset = 0): HastNode => ({
  type: "element",
  tagName: "p",
  children: [{ type: "text", value, position: { start: { offset } } }],
});
const spans = (node: HastNode): HastNode[] => {
  const out: HastNode[] = [];
  const walk = (n: HastNode) => {
    if (n.type === "element" && n.tagName === "span") out.push(n);
    for (const child of n.children ?? []) walk(child);
  };
  walk(node);
  return out;
};
const textOf = (node: HastNode): string => {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
};

check("every word is its own span and nothing else changes", () => {
  const tree = p("hello bold world");
  wrapWords(tree, 10);
  const words = spans(tree);
  assert.deepEqual(words.map(textOf), ["hello", "bold", "world"]);
  assert.equal(textOf(tree), "hello bold world");
  assert.deepEqual(words[0]!.properties?.className, ["md-w"]);
  assert.deepEqual(words[2]!.properties?.className, ["md-w", "md-w--fresh"]);
});

check("only words starting inside the fade are fresh", () => {
  const tree = p("a bb ccc dddd", 100);
  wrapWords(tree, 106);
  const words = spans(tree);
  // Offsets: a 100, bb 102, ccc 105, dddd 109 — only the last one starts inside.
  assert.deepEqual(words.map((w) => (w.properties?.className as string[]).includes("md-w--fresh")), [false, false, false, true]);
});

check("a unit is a whitespace-delimited word, CJK runs included (Rune's word unit)", () => {
  const tree = p("中文，然后 code here", 0);
  wrapWords(tree, 0);
  assert.deepEqual(spans(tree).map(textOf), ["中文，然后", "code", "here"]);
  assert.equal(textOf(tree), "中文，然后 code here");
  // A word that started before the boundary continues it: not fresh.
  const run = p("我们可以 改变它", 0);
  wrapWords(run, 3);
  assert.deepEqual(
    spans(run).map((w) => ((w.properties?.className as string[]).includes("md-w--fresh") ? "1" : "0")),
    ["0", "1"],
  );
});

check("the plugin runs in the real remark → rehype pipeline, with source offsets", () => {
  const state = { freshFrom: 0 };
  const processor = unified()
    .use(remarkParse as never)
    .use(remarkGfm as never)
    .use(remarkBreaks as never)
    .use(remarkRehype as never)
    .use(makeWordSpansPlugin(state) as never);
  const render = (source: string) => processor.runSync(processor.parse(source)) as unknown as HastNode;
  const words = (tree: HastNode) => spans(tree).map((w) => (textOf(w) as string) + ":" + ((w.properties?.className as string[]) ?? []).includes("md-w--fresh"));

  // All fresh at 0 — the whole first render of a new reply fades in.
  assert.deepEqual(words(render("say **bold** words")), ["say:true", "bold:true", "words:true"]);
  // "say **bold** words": s0 a1 y2 ␣3 *4 *5 b6 o7 l8 d9 *10 *11 ␣12 w13…
  // A boundary at 13 leaves only the last word fading.
  state.freshFrom = 13;
  assert.deepEqual(words(render("say **bold** words")), ["say:false", "bold:false", "words:true"]);
});

const delayOf = (node: HastNode): number => {
  const style = (node.properties?.style as string | undefined) ?? "";
  const match = /animation-delay:\s*([\d.]+)ms/.exec(style);
  return match ? Number(match[1]) : 0;
};
const clocked = (now = 1000, chain?: RevealChain): WordRevealState => ({
  freshFrom: 0,
  now,
  reduced: false,
  scheduled: new Map(),
  chain,
});

check("a burst queues its words with Rune's compressed stagger (20ms → 5.5ms)", () => {
  const state = clocked();
  const tree = p(Array.from({ length: 30 }, (_, i) => `w${i}`).join(" "));
  makeWordSpansPlugin(state)()(tree);
  const delays = spans(tree).map(delayOf);
  assert.equal(delays[0], 0);
  assert.ok(delays[1]! >= 5 && delays[1]! <= 6, `second word queued ${delays[1]}ms behind`);
  assert.ok(Math.max(...delays) <= 170, `30 words spread over ${Math.max(...delays)}ms`);
  // Three words alone keep the slow stagger.
  const few = clocked();
  const fewTree = p("one two three");
  makeWordSpansPlugin(few)()(fewTree);
  const fewDelays = spans(fewTree).map(delayOf);
  assert.ok(fewDelays[1]! > 17 && fewDelays[1]! < 20, `few words stagger ${fewDelays[1]}ms`);
  // A paced frame with no new word keeps every delay (no restart).
  const again = p(Array.from({ length: 30 }, (_, i) => `w${i}`).join(" "));
  state.freshFrom = Number.MAX_SAFE_INTEGER;
  makeWordSpansPlugin(state)()(again);
  assert.deepEqual(spans(again).map(delayOf), delays);
});

check("a growing CJK paragraph fades once, then drips in at full ink", () => {
  const state = clocked(1000);
  const plugin = makeWordSpansPlugin(state)();
  const first = p("我们可以");
  plugin(first);
  assert.deepEqual(spans(first).map((w) => (w.properties?.className as string[]).includes("md-w--fresh")), [true]);
  // 60ms later more characters continue the same word: same span, same clock.
  state.now = 1060;
  state.freshFrom = 4;
  const mid = p("我们可以改变它");
  plugin(mid);
  assert.equal(spans(mid).length, 1);
  assert.ok((spans(mid)[0]!.properties?.className as string[]).includes("md-w--fresh"));
  // After the fade, the run keeps growing with no animation at all.
  state.now = 1400;
  state.freshFrom = 7;
  const late = p("我们可以改变它，然后继续写下去");
  plugin(late);
  assert.deepEqual(spans(late).map((w) => (w.properties?.className as string[]).includes("md-w--fresh")), [false]);
});

check("the chain across blocks is bounded to one fade", () => {
  const chain: RevealChain = { until: 0 };
  // A block queued its last word 100ms ahead: the next block waits behind it.
  chain.until = 1100;
  assert.equal(chainStart(chain, 1000), 1100);
  const near = clocked(1000, chain);
  const tree = p("next block");
  makeWordSpansPlugin(near)()(tree);
  assert.ok(spans(tree).map(delayOf)[0]! > 100, "queued behind the chain");
  // A chain more than a fade ahead is not waited out: words start now.
  chain.until = 1000 + 400;
  assert.equal(chainStart(chain, 1000), 1000);
  const far = clocked(1000, { until: 1400 });
  const farTree = p("lands now");
  makeWordSpansPlugin(far)()(farTree);
  assert.equal(spans(farTree).map(delayOf)[0], 0);
});

check("code is left alone and nested prose still gets spans", () => {
  const tree: HastNode = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        children: [
          { type: "text", value: "say ", position: { start: { offset: 0 } } },
          {
            type: "element",
            tagName: "code",
            children: [{ type: "text", value: "npm run tauri dev", position: { start: { offset: 4 } } }],
          },
          { type: "text", value: " now", position: { start: { offset: 23 } } },
        ],
      },
      {
        type: "element",
        tagName: "pre",
        children: [{ type: "text", value: "const a = 1", position: { start: { offset: 30 } } }],
      },
    ],
  };
  wrapWords(tree, 0);
  const words = spans(tree).map(textOf);
  assert.deepEqual(words, ["say", "now"]);
  const code = tree.children![0]!.children!.find((n) => n.tagName === "code");
  assert.equal(code?.children?.[0]?.type, "text", "code must keep its text node");
  assert.equal(tree.children![1]!.children?.[0]?.type, "text", "pre must keep its text node");
  assert.equal(textOf(tree), "say npm run tauri dev nowconst a = 1");
});

console.log(`\n[verify-stream-tail] ${passed} checks passed.`);
