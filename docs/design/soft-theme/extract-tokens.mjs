import fs from 'node:fs';
const [src, out] = process.argv.slice(2);
const s = fs.readFileSync(src, 'utf8');
const a = s.indexOf('renderVals() {');
let i = s.indexOf('{', a), d = 0, e = -1;
for (let k = i; k < s.length; k++) { if (s[k] === '{') d++; else if (s[k] === '}') { d--; if (d === 0) { e = k; break; } } }
const body = s.slice(i + 1, e);
const fn = new Function(body);
const run = (props) => fn.call({ props, state: {}, setState() {} }).vars;
const decls = (v) => v.split(/;(?![^(]*\))/).map(x => x.trim()).filter(Boolean)
  .filter(x => !x.startsWith('--sb-')) // sidebar alias set: same as base in Soft
  .map(x => { const j = x.indexOf(':'); return `  ${x.slice(0, j)}: ${x.slice(j + 1).replace(/\),(?=radial|#)/g, '),\n    ')};`; }).join('\n');
const blocks = [
  ['Soft 宽松 · 白天', ':root[data-style="soft"][data-scheme="light"]', { tone: 'cool' }],
  ['Soft 宽松 · 夜间', ':root[data-style="soft"][data-scheme="dark"]', { tone: 'dark' }],
  ['Soft 紧凑 · 白天（只多出 frame 变量）', ':root[data-style="soft"][data-scheme="light"][data-density="compact"]', { tone: 'cool', frame: 'none' }],
];
let css = `/* 由 docs/design/soft-theme/canvas/Main.dc.html 的 renderVals() 直接求值生成（画布 = 视觉真相）。
 * 这是草稿：变量名沿用画布，落地时 WP2 负责映射到产品 tokens（见 plan-soft-theme.md「变量映射」）。
 * 重新生成：node <scratch>/extract-tokens.mjs canvas/Main.dc.html soft-tokens.draft.css
 */\n`;
const base = {};
for (const [title, sel, props] of blocks) {
  let v = run(props);
  if (props.frame) { const full = run({ tone: props.tone }); v = v.split(';').filter(x => x && !full.split(';').includes(x)).join(';'); }
  css += `\n/* ${title} */\n${sel} {\n${decls(v)}\n}\n`;
}
fs.writeFileSync(out, css);
console.log(css.length, 'bytes');
