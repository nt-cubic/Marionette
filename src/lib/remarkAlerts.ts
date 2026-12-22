/**
 * GFM alerts: blockquotes whose first line is `[!NOTE]` / `[!TIP]` /
 * `[!IMPORTANT]` / `[!WARNING]` / `[!CAUTION]` (case-insensitive) render as
 * coloured callouts instead of ordinary quotes.
 *
 * Pure mdast transformer (no React / unified import): scripts/verify-markdown-alerts.mts
 * runs it directly. The marker line is stripped from the first paragraph; the
 * blockquote becomes an `<aside class="md-alert md-alert--kind">` so the
 * transcript's `aside` override can add the localized title. A partial marker
 * (`[!NOT` while streaming) does not match and stays an ordinary quote.
 */

export const ALERT_KINDS = ["note", "tip", "important", "warning", "caution"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** Marker at the very start of a blockquote's first paragraph. */
const ALERT_MARKER = /^[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*(?:\r?\n)?)/i;

type MdNode = {
  type?: string;
  value?: string;
  children?: MdNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

export function parseAlertMarker(text: string): { kind: AlertKind; rest: string } | null {
  const match = ALERT_MARKER.exec(text);
  if (!match) return null;
  const kind = match[1]!.toLowerCase() as AlertKind;
  return { kind, rest: text.slice(match[0].length) };
}

/** Drop the marker prefix from a blockquote's first paragraph. */
function stripMarkerFromParagraph(paragraph: MdNode): AlertKind | null {
  const children = paragraph.children;
  if (!children || children.length === 0) return null;
  let firstIndex = 0;
  while (firstIndex < children.length && children[firstIndex]?.type === "break") {
    firstIndex += 1;
  }
  const first = children[firstIndex];
  if (!first || first.type !== "text" || typeof first.value !== "string") return null;
  const parsed = parseAlertMarker(first.value);
  if (!parsed) return null;
  if (parsed.rest.length > 0) {
    first.value = parsed.rest;
  } else {
    children.splice(firstIndex, 1);
    // A `break` node right after the marker (remark-breaks already ran) would
    // otherwise render as a blank first line inside the callout.
    while (children[firstIndex]?.type === "break") children.splice(firstIndex, 1);
  }
  if (children.length === 0) paragraph.children = [];
  return parsed.kind;
}

/** Transform every marker blockquote in place; returns how many matched. */
export function transformAlerts(tree: unknown): number {
  let changed = 0;
  const visit = (node: MdNode | undefined): void => {
    if (!node || Array.isArray(node)) return;
    if (node.type === "blockquote" && Array.isArray(node.children)) {
      const firstParagraph = node.children.find((child) => child?.type === "paragraph");
      if (firstParagraph) {
        const kind = stripMarkerFromParagraph(firstParagraph);
        if (kind) {
          const kept = node.children.filter(
            (child) => child?.type !== "paragraph" || (child.children?.length ?? 0) > 0,
          );
          node.children = kept;
          node.data = {
            ...(node.data ?? {}),
            hName: "aside",
            hProperties: {
              ...(node.data?.hProperties ?? {}),
              className: `md-alert md-alert--${kind}`,
            },
          };
          changed += 1;
        }
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree as MdNode);
  return changed;
}

/** remark plugin: register with `remarkPlugins`. */
export function remarkAlerts() {
  return (tree: unknown): void => {
    transformAlerts(tree);
  };
}
