/**
 * Block-wise markdown rendering (`src/lib/markdownBlocks.ts`, used by
 * MarkdownBody): the ranges it cuts must render, one by one, exactly what the
 * whole text renders — at every point of a stream, not only at the end. If
 * they differed, a reply would show one thing while streaming and settle into
 * another.
 *
 * Run: npx tsx scripts/verify-markdown-blocks.mts
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { normalizeInlineDollarMath } from "../src/lib/inlineDollarMath.ts";
import { markdownBlockSource, splitMarkdownBlocks, type MarkdownBlockRange } from "../src/lib/markdownBlocks.ts";
import { prepareMarkdownForRender } from "../src/lib/markdownText.ts";
import { normalizeMathDelimiters, scanRichFeatures } from "../src/lib/richMarkdown.ts";
import { RICH_REPLY } from "./e2e/stream-bench-fixture.mjs";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

check("quoted code and four-tick examples retain their original Markdown boundaries", () => {
  const fence = ["```spec", '{"type":"canvas"}', "```"];
  const quote = fence.map(line => "> " + line).join("\n");
  const sample = ["````markdown", ...fence, "````"].join("\n");
  assert.equal(prepareMarkdownForRender(quote), quote);
  assert.equal(prepareMarkdownForRender(sample), sample);
  assert.equal(prepareMarkdownForRender("示例：```json\n{}```"), "示例：\n```json\n{}\n```");
});

const PLUGINS = {
  plain: { remarkPlugins: [remarkGfm, remarkBreaks], rehypePlugins: [] },
  math: {
    remarkPlugins: [remarkGfm, remarkBreaks, [remarkMath, { singleDollarTextMath: false }]],
    rehypePlugins: [rehypeKatex],
  },
};
type Mode = keyof typeof PLUGINS;

/** What react-markdown turns a Markdown source into, with the app's plugin set. */
function render(source: string, mode: Mode): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { ...PLUGINS[mode], urlTransform: (url: string) => url }, source),
  );
}

/** The same pre-pass MarkdownBody runs, and the mode it would pick. */
function prepare(text: string): { source: string; mode: Mode } {
  const math = scanRichFeatures(text).math;
  const source = math
    ? normalizeInlineDollarMath(normalizeMathDelimiters(prepareMarkdownForRender(text)))
    : prepareMarkdownForRender(text);
  return { source, mode: math ? "math" : "plain" };
}

/**
 * react-markdown separates a document's top-level blocks with a newline
 * text node; MarkdownBody puts one between its blocks for the same DOM.
 */
function renderSplit(source: string, mode: Mode, math: boolean): string {
  const { ranges, definitions } = splitMarkdownBlocks(source, { math });
  return ranges.map((range) => render(markdownBlockSource(source, range, definitions), mode)).join("\n");
}

/** Where two renderings first differ, with enough around it to see why. */
function firstDifference(whole: string, split: string): string {
  let at = 0;
  while (at < whole.length && at < split.length && whole[at] === split[at]) at += 1;
  const around = (value: string) => JSON.stringify(value.slice(Math.max(0, at - 60), at + 90));
  return `at ${at}: whole ${around(whole)} vs split ${around(split)}`;
}

/** Line boundaries, then every character: the points a stream can be cut at. */
function prefixes(text: string, everyChar: boolean): string[] {
  const out: string[] = [];
  let at = text.indexOf("\n");
  while (at >= 0) {
    out.push(text.slice(0, at + 1));
    at = text.indexOf("\n", at + 1);
  }
  if (everyChar) {
    for (let end = 1; end < text.length; end += 1) out.push(text.slice(0, end));
  }
  if (text.length > 0) out.push(text);
  return out;
}

const paragraph = (n: number) => `第 ${n} 段：这是一段普通的中文说明，里面有 **重点** 和 \`code_${n}\`，还有一句 English prose to keep the line wrapping honest.`;

const SAMPLES: Array<[string, string]> = [
  ["prose", `${paragraph(1)}\n\n${paragraph(2)}\n\n${paragraph(3)}`],
  ["no blank line", "single paragraph with\nline breaks\nand - not a list"],
  ["tight list", "- a\n- b\n- c\n\nafter"],
  ["loose list", "- a\n\n- b\n\n- c\n\nafter"],
  ["ordered list from 3", "3. one\n4. two\n\n   continued paragraph in item two\n\n5. three\n\nafter"],
  ["nested list", "- a\n  - a1\n  - a2\n- b\n\n  second paragraph of b\n\nafter"],
  [
    "list, then indented code",
    "- item\n\n        indented code in item\n\n    still in list\n\nafter list\n\n    indented code block\n\n    second line of code",
  ],
  ["fence with blank lines", "```\nline 1\n\nline 3\n```\n\nafter"],
  ["tilde fence", "~~~ts\nconst a = 1;\n\nconst b = 2;\n~~~\n\nafter"],
  ["fence inside a longer fence", "````md\n```inner\n\n```\n````\n\nafter"],
  ["indented code across blank lines", "    code a\n\n    code b\n\nparagraph\n\n    code c"],
  ["indented code, an indented blank line, more text", "a\n\n    code\n\n    \n\nb"],
  ["indented code, an indented blank line, unindented blanks", "    code\n\n    \n\n\nx"],
  ["indented code, blanks, an indented blank line", "    a\n\n\n    \n\nb"],
  ["fence with a blank line just before the closer", "```\ncode\n\n```\n\nafter"],
  ["many trailing blank lines", "para\n\n\n"],
  ["blockquote", "> line\n>\n> line 2\nlazy continuation\n\nafter"],
  ["table", "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nafter"],
  ["setext headings", "Title\n=====\n\nSection\n---\n\nafter"],
  ["thematic breaks", "a\n\n***\n\nb\n\n---\n\nc"],
  ["reference definitions first", '[docs]: https://example.com/docs "Docs"\n\nSee [docs][docs] and [again][docs].\n\n[DOCS]: https://ignored.example\n\n[third][docs]'],
  ["reference definitions last", "Uses [x][late] here.\n\nAnd [x][late] again.\n\n[late]: /local/path"],
  ["definition inside a list item", "- item\n\n  [d]: /url\n\n  see [d][d]\n\noutside [d][d]"],
  ["display math with a blank line", "Formula:\n\n$$\n\\sum_{i=1}^{n} i\n\n= \\frac{n(n+1)}{2}\n$$\n\nafter $$inline$$ text"],
  ["LaTeX brackets", "Before.\n\n\\[ x^2 + y^2 = z^2 \\]\n\nAfter."],
  ["dollars inside a fence", "```bash\necho $$HOME\n\ncat <<EOF\n$$\nEOF\n```\n\nafter"],
  ["unclosed display math", "Formula:\n\n$$\nx = 1\n\nnever closed"],
  ["one-line display math", "$$E=mc^2$$\n\nafter"],
  ["raw HTML blocks", "<pre>\nraw <b>html</b>\n\nmore\n</pre>\n\n<details>\n<summary>More</summary>\n\ncontent inside details\n\n</details>\n\nafter"],
  ["HTML comment across blank lines", "<!-- a comment\n\nspanning blank lines\n-->\n\nvisible"],
  ["lazy continuation", "- item\nlazy continuation\n\n- next item\n\nparagraph"],
  ["heading interrupting a list", "- a\n# Heading\n\n- b\n\nafter"],
  ["glued Chinese sections", "先说结论。一、范围\n\n**二、方法**\n\n正文结束。## 标题\n\n```json\n{\"a\": 1}\n```"],
  ["table needing a delimiter repair", "| a | b | c |\n|---|---|\n| 1 | 2 | 3 |"],
  ["markers inside prose", "Temperature is\n-5 degrees outside. Version 3.14 is\n1. a real item\n\n2024. was a year."],
  ["escaped markers", "\\[not a link\\]: x\n\n\\*not a list\\*"],
  ["inline double dollars", "text with $$a$$ inline\n\nmore"],
  ["parenthesized ordered list", "1) one\n\n2) two\n\nafter"],
  ["deeply nested list", "- a\n\n  - b\n\n    - c\n\n      paragraph\n\nafter"],
  ["footnote-like text", "Text[^1]\n\n[^1]: A note"],
  ["code, then a list", "```python\nfor i in range(3):\n    print(i)\n\n# blank line above\n```\n\n- item after"],
  ["empty", ""],
  ["whitespace only", "   \n\n\t\n"],
  ["blank lines only", "\n\n\n"],
  ["leading blank lines", "\n\nfirst\n\nsecond\n\n"],
  ["bench fixture", RICH_REPLY],
  [
    "long alternating reply",
    Array.from({ length: 20 }, (_, n) =>
      n % 3 === 0
        ? paragraph(n)
        : n % 3 === 1
          ? `- item ${n}a\n- item ${n}b\n\n  continuation ${n}\n\n- item ${n}c`
          : `\`\`\`ts\nconst value${n} = ${n};\n\nexport const shown${n} = value${n} * 2;\n\`\`\``,
    ).join("\n\n"),
  ],
];

console.log("whole-text render == block-by-block render:");

for (const [name, raw] of SAMPLES) {
  check(name, () => {
    const { source, mode } = prepare(raw);
    const whole = render(source, mode);
    const split = renderSplit(source, mode, mode === "math");
    assert.equal(split, whole, `${name}: ${firstDifference(whole, split)}`);
  });
}

console.log("\nthe same at every point a stream can be cut at:");

for (const [name, raw] of SAMPLES) {
  check(name, () => {
    for (const prefix of prefixes(raw, raw.length <= 400)) {
      const { source, mode } = prepare(prefix);
      const whole = render(source, mode);
      const split = renderSplit(source, mode, mode === "math");
      assert.equal(split, whole, `${name}, after ${prefix.length} chars: ${firstDifference(whole, split)}`);
    }
  });
}

console.log("\nthe same with the splitter told the text has math, whether or not it has:");

for (const [name, raw] of SAMPLES) {
  check(name, () => {
    const { source, mode } = prepare(raw);
    const whole = render(source, mode);
    const split = renderSplit(source, mode, true);
    assert.equal(split, whole, `${name}: ${firstDifference(whole, split)}`);
  });
}

console.log("\nappended text never changes a block that is not the last one:");

/** A footnote definition in the text: from there on it is parsed whole. */
const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:/m;
/** Where the splitter ends a block: after its last non-blank line, blank lines excluded. */
const tail = (text: string) => text.replace(/(?:[ \t\r\f\v]*\n)+[ \t\r\f\v]*$/, "").length;

for (const [name, raw] of SAMPLES) {
  for (const math of [false, true]) {
    check(`${name} (math: ${math})`, () => {
      const source = prepare(raw).source;
      let settled: MarkdownBlockRange[] = [];
      let whole = false;
      let firstStart = -1;
      for (const prefix of prefixes(source, false)) {
        const ranges = splitMarkdownBlocks(prefix, { math }).ranges;
        if (whole || FOOTNOTE.test(prefix)) {
          // The exception, and the only one: a footnote definition makes the
          // text one block, from the first character on.
          whole = true;
          assert.equal(ranges.length, 1, `${name}: a text with a footnote definition is one block`);
          assert.equal(ranges[0]!.start, firstStart, `${name}: the whole-text block does not start where the text does`);
          reachesEnd(ranges[0]!.end, prefix);
          continue;
        }
        const done = ranges.slice(0, -1);
        for (let index = 0; index < settled.length; index += 1) {
          assert.deepEqual(
            done[index],
            settled[index],
            `${name}: block ${index} changed once text was appended (${JSON.stringify(settled[index])} -> ${JSON.stringify(done[index])})`,
          );
        }
        settled = done;
        if (firstStart < 0 && ranges.length > 0) firstStart = ranges[0]!.start;
        // Every block is non-empty, and the last one reaches the text's end:
        // past its last non-blank line, never past the text. A tail made only
        // of link reference definitions renders nothing, so it may be left.
        for (const range of ranges) assert.ok(range.end > range.start, `${name}: empty block ${JSON.stringify(range)}`);
        if (ranges.length > 0) reachesEnd(ranges[ranges.length - 1]!.end, prefix);
      }

      function reachesEnd(end: number, prefix: string): void {
        const left = prefix.slice(end).split("\n");
        if (left.every((line) => line.trim() === "" || /^ {0,3}\[[^\]\n]+\]:/.test(line))) return;
        assert.ok(
          end >= tail(prefix) && end <= prefix.length,
          `${name}, after ${prefix.length} chars: the last block ends at ${end}, between ${tail(prefix)} and ${prefix.length}`,
        );
      }
    });
  }
}

console.log("\nthe pieces cover the text and keep its order:");

check("ranges are in order and do not overlap", () => {
  for (const [name, raw] of SAMPLES) {
    const source = prepare(raw).source;
    let end = 0;
    for (const range of splitMarkdownBlocks(source, { math: true }).ranges) {
      assert.ok(range.start >= end, `${name}: block starts inside the previous one`);
      // No blank line in front (an indented code block does start with spaces;
      // trailing blank lines are kept only where they may be content).
      assert.ok(!/^[ \t\r]*\n/.test(source.slice(range.start, range.end)), `${name}: block starts with a blank line`);
      end = range.end;
    }
  }
});

check("a blank line at the very end is not a boundary until the next line arrives", () => {
  assert.deepEqual(splitMarkdownBlocks("- a\n\n").ranges, [{ start: 0, end: 3 }]);
  assert.deepEqual(splitMarkdownBlocks("- a\n\n- b").ranges, [{ start: 0, end: 8 }]);
  assert.deepEqual(splitMarkdownBlocks("- a\n\nparagraph").ranges, [
    { start: 0, end: 3 },
    { start: 5, end: 14 },
  ]);
  // Inside a fence the blank lines are already code: the block keeps them.
  assert.deepEqual(splitMarkdownBlocks("```\ncode\n\n").ranges, [{ start: 0, end: 10 }]);
  assert.deepEqual(splitMarkdownBlocks("```\ncode\n\n```").ranges, [{ start: 0, end: 13 }]);
  assert.deepEqual(splitMarkdownBlocks("```\ncode\n\n```\nafter").ranges, [{ start: 0, end: 19 }]);
  assert.deepEqual(splitMarkdownBlocks("```\ncode\n\n```\n\nafter").ranges, [
    { start: 0, end: 13 },
    { start: 15, end: 20 },
  ]);
  // After indented code the blank lines go with the code block.
  assert.deepEqual(splitMarkdownBlocks("    code\n\nafter").ranges, [
    { start: 0, end: 10 },
    { start: 10, end: 15 },
  ]);
  assert.deepEqual(splitMarkdownBlocks("para\n\n").ranges, [{ start: 0, end: 4 }]);
});

check("link reference definitions are collected once per label, outside code", () => {
  const { definitions } = splitMarkdownBlocks('[a]: /one "A"\n\n[A]: /duplicate\n\n```\n[c]: /not-a-definition\n```\n\n[b]: /two');
  assert.equal(definitions, '[a]: /one "A"\n[b]: /two');
});

check("a block made only of link reference definitions is not emitted", () => {
  assert.deepEqual(splitMarkdownBlocks("[a]: /one\n\n[b]: /two\n").ranges, []);
  assert.deepEqual(
    splitMarkdownBlocks("[a]: /one\n\n[b]: /two\n\n[b]: seen twice\n\n[not a definition]: /x trailing text").ranges,
    [
      { start: 22, end: 37 },
      { start: 39, end: 75 },
    ],
  );
});

check("a footnote definition keeps the whole text in one block; in code it is just text", () => {
  assert.deepEqual(splitMarkdownBlocks("a\n\nb\n\n[^1]: note").ranges, [{ start: 0, end: 16 }]);
  assert.deepEqual(splitMarkdownBlocks("a\n\n[^1] reference only, no definition").ranges, [
    { start: 0, end: 1 },
    { start: 3, end: 37 },
  ]);
  assert.deepEqual(splitMarkdownBlocks("a\n\n```\n[^1]: not a footnote\n```\n\nb").ranges, [
    { start: 0, end: 1 },
    { start: 3, end: 31 },
    { start: 33, end: 34 },
  ]);
});

console.log(`\n[verify-markdown-blocks] ${passed} checks passed.`);
