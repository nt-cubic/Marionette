// Only ship these grammars. Unknown fences stay plain without starting a worker.
const GRAMMARS = [
  "bash", "c", "cpp", "csharp", "css", "diff", "dockerfile",
  "go", "html", "java", "javascript", "json", "jsonc", "jsx",
  "kotlin", "latex", "lua", "markdown", "objective-c", "perl", "php",
  "powershell", "python", "ruby", "rust", "scala", "scss", "sql",
  "swift", "toml", "tsx", "typescript", "vb", "xml", "yaml",
] as const;
export type Grammar = (typeof GRAMMARS)[number];
const known = new Set<string>(GRAMMARS);

const LANG_ALIASES: Record<string, Grammar> = {
  "c++": "cpp",
  "c#": "csharp",
  cs: "csharp",
  golang: "go",
  rs: "rust",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  ts: "typescript",
  yml: "yaml",
  md: "markdown",
  py: "python",
  py3: "python",
  ps1: "powershell",
  posh: "powershell",
  shell: "bash",
  sh: "bash",
  zsh: "bash",
  htm: "html",
  tex: "latex",
  docker: "dockerfile",
};


export function resolveLangId(rawLang: string): Grammar | null {
  const word = rawLang.trim().toLowerCase().replace(/^#/, "");
  const id = Object.prototype.hasOwnProperty.call(LANG_ALIASES, word) ? LANG_ALIASES[word] : word;
  return id && known.has(id) ? (id as Grammar) : null;
}

export interface HighlightRequest {
  code: string;
  lang: Grammar;
}
