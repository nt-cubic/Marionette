import { Check, Copy } from "lucide-react";
import { createContext, Fragment, isValidElement, memo, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { copyText } from "../lib/clipboard";
import { t, useT, type DictKey } from "../lib/i18n";
import { isImagePath } from "../lib/toolBody";
import { isDocPath } from "../lib/openFile";
import { stripFileUri } from "../lib/imageAttachments";
import { normalizeInlineDollarMath } from "../lib/inlineDollarMath";
import { markdownBlockSource, splitMarkdownBlocks } from "../lib/markdownBlocks";
import { prepareMarkdownForRender } from "../lib/markdownText";
import { useMathPack } from "../lib/mathPack";
import { remarkAlerts } from "../lib/remarkAlerts";
import { normalizeMathDelimiters, scanRichFeatures } from "../lib/richMarkdown";
import { prefersReducedMotion } from "../lib/reducedMotion";
import { closeStreamingTail } from "../lib/streamTail";
import { resolveToolImagePath } from "../lib/toolBody";
import { makeWordSpansPlugin, type RevealChain, type WordRevealState } from "../lib/wordSpans";
import {
  imagePreviewStyle,
  peekImageDimensions,
  rememberImageDimensions,
  useLocalImage,
  type ImageDimensions,
} from "../lib/localImageCache";
import { linkifyChildren, useLinkMenu } from "./LinkedText";
import { MdMermaid } from "./MdMermaid";
import { useShikiHtml } from "./MdShikiCode";
import { SpecCard } from "./SpecCard";
import { SeenImageViewer } from "./DeferredDialogs";
import type { LinkTarget } from "../lib/linkTargets";
import type { SeenImage } from "../lib/seenImages";

type MarkdownBodyProps = {
  text: string;
  /** User examples, quoted material and tool output are not interactive replies. */
  literalSpecs?: boolean;
  className?: string;
  /**
   * Render the text of this render, not a deferred copy. For a paced stream
   * (PacedMarkdown): its text is already the slice meant for this frame, and
   * a deferred render would show the frame before it.
   */
  immediate?: boolean;
  /**
   * The text is still arriving: the last block's tail renders as what it is
   * about to become (lib/streamTail.ts) — open emphasis, strike, code and
   * links closed for the parse, markers never shown.
   */
  streaming?: boolean;
  /**
   * Replies: every prose word becomes its own span, so a word that arrives
   * mounts as an element and fades in once (lib/wordSpans.ts, Rune's word
   * reveal).
   */
  wordFade?: boolean;
  /** This card began from nothing: its first block's words fade in on mount. */
  fadeMount?: boolean;
};

/** Plain text of rendered markdown children (code blocks hold strings or arrays). */
function nodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}

/** Fenced blocks taller than this fold to CODE_FOLDED_LINES with "显示全部". */
const CODE_FOLD_AFTER = 18;
const CODE_FOLDED_LINES = 14;

/**
 * Fenced code: a quiet header (language · lines) with copy, and long blocks
 * folded to a few lines under a soft fade until "显示全部".
 *
 * Shiki: once the language is known and the text has been quiet for 200ms,
 * the plain <pre> swaps in place for highlighted HTML (dual theme — CSS
 * picks light/dark). Until then it renders exactly like the old pipeline,
 * so streaming never flashes.
 */
function MdCodeBlock({ children }: { children?: ReactNode }) {
  const text = nodeText(children).replace(/\n$/, "");
  const lines = text ? text.split("\n").length : 0;
  const child = Array.isArray(children) ? children[0] : children;
  const codeClass = isValidElement<{ className?: string }>(child) ? child.props.className ?? "" : "";
  const lang = /language-([\w+#.-]+)/.exec(codeClass)?.[1] ?? "";
  const html = useShikiHtml(lang.toLowerCase(), text);
  const foldable = lines > CODE_FOLD_AFTER;
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const t = useT();
  const foldedStyle = foldable && !open ? { maxHeight: `${CODE_FOLDED_LINES * 1.45 + 1.4}em` } : undefined;
  return (
    <div className={`md-code${foldable && !open ? " is-folded" : ""}`}>
      <div className="md-code__bar">
        <span className="md-code__lang">{[lang, lines > 1 ? t("md.lineCount", { n: lines }) : ""].filter(Boolean).join(" · ")}</span>
        <button
          type="button"
          className={`pill-action pill-action--sm md-code__copy${copied ? " is-copied" : ""}`}
          title={t("md.copyCode")}
          aria-label={copied ? t("md.copied") : t("md.copyCode")}
          onClick={() => {
            void copyText(text).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setCopied(false), 1400);
            });
          }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
        </button>
      </div>
      {html ? (
        <div
          className={`md-code__hl${foldable && !open ? " is-clipped" : ""}`}
          style={foldedStyle}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre style={foldedStyle}>{children}</pre>
      )}
      {foldable && (
        <button type="button" className="md-code__more" onClick={() => setOpen((value) => !value)}>
          {open ? t("ui.collapse") : t("md.showAllLines", { n: lines })}
        </button>
      )}
    </div>
  );
}

/** Language + text of a fenced block, as seen by the `pre` override. */
function fenceInfo(children: ReactNode): { lang: string; text: string } {
  const text = nodeText(children).replace(/\n$/, "");
  const child = Array.isArray(children) ? children[0] : children;
  const codeClass = isValidElement<{ className?: string }>(child) ? child.props.className ?? "" : "";
  const lang = /language-([\w+#.-]+)/.exec(codeClass)?.[1] ?? "";
  return { lang, text };
}

/**
 * `pre` override: fenced blocks route by info string. `mermaid` / `spec`
 * become their rich cards (engine chunks load lazily and only then); every
 * other fence keeps the code-card chrome above.
 */
const SpecFence = createContext<{ source: string; streaming: boolean; block: number } | null>(null);

function MdPre({ children, start, end }: { children?: ReactNode; start?: number; end?: number }) {
  const fence = useContext(SpecFence);
  const { lang, text } = fenceInfo(children);
  const route = lang.toLowerCase();
  if (route === "mermaid") return <MdMermaid code={text} />;
  if (route === "spec" && fence && start !== undefined && end !== undefined) {
    // Markdown treats EOF as a closing fence. A partial delivery must not
    // become actionable just because a chunk happened to end after valid JSON.
    const source = fence.source.slice(start, end).trimEnd();
    const opener = /^(`{3,}|~{3,})/.exec(source)?.[0];
    const lastLine = source.slice(source.lastIndexOf("\n") + 1).trim();
    const closed = !!opener && lastLine.startsWith(opener) && /^(`+|~+)$/.test(lastLine);
    return <SpecCard raw={text} status={closed ? "ready" : fence.streaming ? "receiving" : "unfinished"}
      position={fence.block + ":" + start} />;
  }
  return <MdCodeBlock>{children}</MdCodeBlock>;
}

/** The only scheme the webview can hand straight to a browser. */
const HTTP_URL_RE = /^https?:\/\//i;

/**
 * Schemes that may survive into an href (audit P1-C). Anything else —
 * `javascript:`, `vbscript:`, `data:text/html`, unknown schemes — collapses
 * to `#`, so the attribute can never carry executable content even before
 * MdLink's own interception. Local targets (`file:`, UNC, drive letters) are
 * the other allowed family; bare relative paths stay as-is.
 */
function safeUrl(url: string): string {
  const schemeMatch = /^\s*([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  if (!schemeMatch) return url; // relative path: no scheme
  const scheme = schemeMatch[1]!.toLowerCase();
  // Single-letter "schemes" are Windows drive paths (`D:\x`, `C:/y`).
  if (scheme.length === 1) return url;
  if (scheme === "http" || scheme === "https") return url;
  if (scheme === "file") return url;
  if (scheme === "mailto") return url;
  return "#";
}

/**
 * micromark percent-encodes link destinations at parse time (backslash →
 * `%5C`, space → `%20`, non-ASCII → UTF-8 escapes) before urlTransform runs.
 * Local targets are paths, not URLs, so decode them back — `decodeURI` is the
 * exact inverse (micromark even encodes literal `%` as `%25`, so round-trips
 * are lossless). http(s) links keep their encoding untouched.
 */
function decodeLocalTarget(url: string): string {
  if (HTTP_URL_RE.test(url)) return url;
  // Deny-by-scheme first: decoding must not give `java%73cript:` a pass.
  const safe = safeUrl(url);
  if (safe === "#") return "#";
  try {
    return decodeURI(safe);
  } catch {
    return safe;
  }
}

/**
 * Markdown link — same click behaviour as linkified prose: never navigate the
 * app window, open web links in the browser workspace, and on failure show
 * the menu with the reason instead of silently doing nothing.
 */
function MdLink({ href, children }: { href?: string; children?: ReactNode }) {
  const { openMenu, primaryAction, renderMenu } = useLinkMenu();
  const docNav = useContext(DocNavContext);
  const imagePath = href ? stripFileUri(href) : "";
  if (imagePath && isImagePath(imagePath)) {
    return <PreviewImage src={href} alt={nodeText(children)} />;
  }
  const target: LinkTarget | null = href
    ? {
        kind: HTTP_URL_RE.test(href) ? "url" : "path",
        raw: href,
        start: 0,
        end: href.length,
      }
    : null;
  // Doc-tab navigation: inside the document viewer, relative `.md` links hop
  // between documents in the same tab strip. The raw href arrives decoded
  // (urlTransform above); the viewer resolves it against the document's dir.
  const navigateDoc =
    docNav && target?.kind === "path" && isDocPath(stripFileUri(target.raw))
      ? () => docNav(stripFileUri(target!.raw))
      : null;
  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        onClick={(event) => {
          if (!target) return;
          event.preventDefault();
          if (navigateDoc) {
            navigateDoc();
            return;
          }
          void primaryAction(event, target);
        }}
        onContextMenu={(event) => {
          if (!target) return;
          event.preventDefault();
          void openMenu(event, target);
        }}
      >
        {children}
      </a>
      {renderMenu()}
    </>
  );
}

/**
 * Working directory for markdown images.
 *
 * A reply names its screenshots the way the agent saw them — relative to the
 * session cwd (`Docs/关卡/…/shot.png`). The webview cannot resolve those and
 * the asset protocol needs an absolute path, so the loader joins them here.
 */
export const MarkdownImageCwdContext = createContext<string | null>(null);

/**
 * Document-tab navigation for markdown links. Provided only by the in-app
 * document viewer: a path link naming another markdown/text document opens it
 * in the doc tab instead of the OS handler (the handler stays available via
 * the right-click menu). Absent everywhere else — transcripts keep the
 * click-opens-externally behaviour.
 */
export const DocNavContext = createContext<((rawTarget: string) => void) | null>(null);

/**
 * Inline image — click opens the shared full-screen image viewer.
 * Right-click opens the menu (Open with system viewer / Show in Explorer /
 * Copy path). stopPropagation so a click inside a markdown link
 * (`[![alt](img)](url)`) doesn't fire twice.
 *
 * Display src: http(s) loads natively; a local file cannot be loaded by the
 * webview by URL, so it comes through the same preview loader the tool cards
 * use. The click/right-click target is the resolved absolute path — Open /
 * Copy / Show in Explorer must see the real filesystem path.
 */
export function PreviewImage({ src, alt }: { src?: string; alt?: string }) {
  const cwd = useContext(MarkdownImageCwdContext);
  const { openMenu, primaryAction, renderMenu } = useLinkMenu();
  const figureRef = useRef<HTMLElement | null>(null);
  const remote = Boolean(
    src &&
      (HTTP_URL_RE.test(src) || src.startsWith("data:") || src.startsWith("blob:")),
  );
  const localPath = src && !remote ? resolveToolImagePath(stripFileUri(src), cwd) : src;
  const [viewerImage, setViewerImage] = useState<SeenImage | null>(null);
  const local = useLocalImage(localPath && !remote ? localPath : null);
  const [natural, setNatural] = useState<ImageDimensions | null>(() =>
    localPath && remote ? peekImageDimensions(localPath) ?? null : null,
  );
  const dimensions = local.dimensions ?? natural ?? undefined;
  const [broken, setBroken] = useState(false);
  const failed = broken || local.failed;
  const target: LinkTarget | null = src && !/^data:image\//i.test(src)
    ? {
        kind: remote ? "url" : "path",
        // Keep exactly what the agent sent for the visible/copyable source.
        raw: src,
        start: 0,
        end: src.length,
      }
    : null;
  const caption = imageCaption(alt, src);

  useEffect(() => {
    setViewerImage(null);
    setBroken(false);
  }, [src]);

  const displaySrc = remote ? localPath : local.image?.src;
  // A near-miss match means the file read is not the path in the reply.
  const shownPath = local.image?.path ?? localPath;
  const t = useT();
  const viewerSrc = remote ? src : shownPath;

  const openViewer = () => {
    if (!viewerSrc || failed) return;
    const at = Date.now();
    const createdAt = new Date(at).toISOString();
    setViewerImage({
      key: viewerSrc,
      src: viewerSrc,
      name: caption,
      via: "read",
      at,
      uses: 1,
      ref: { type: "tool_call", createdAt },
    });
  };

  return (
    <>
      <figure className="md-image-card" ref={figureRef}>
        <div
          className="md-image-card__frame"
          style={imagePreviewStyle(dimensions, 420, 200, 2.1)}
        >
          {displaySrc && !failed ? (
            <img
              src={displaySrc}
              alt={caption}
              decoding="async"
              className="md-body__img"
              title={shownPath}
              role="button"
              tabIndex={0}
              aria-label={t("md.enlargeImageAria", { caption })}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openViewer();
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                openViewer();
              }}
              onContextMenu={(event) => {
                if (!target) return;
                event.preventDefault();
                event.stopPropagation();
                void openMenu(event, target);
              }}
              onError={() => setBroken(true)}
              onLoad={(event) => {
                // A local card knows its size from the file header already;
                // what loads here is the preview, not the original.
                if (dimensions) return;
                const width = event.currentTarget.naturalWidth;
                const height = event.currentTarget.naturalHeight;
                setNatural({ width, height });
                rememberImageDimensions(shownPath ?? "", width, height);
              }}
            />
          ) : (
            <div className="md-image-card__unavailable">
              <span>{failed ? t("md.imageReadFailed") : t("md.imageReading")}</span>
              {target && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void primaryAction(event, target);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void openMenu(event, target);
                  }}
                >
                  {t("md.openOriginalLink")}
                </button>
              )}
            </div>
          )}
        </div>
        {caption && (
          <figcaption className="md-image-card__caption">
            {target ? (
              <button
                type="button"
                title={src}
                onClick={(event) => void primaryAction(event, target)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  void openMenu(event, target);
                }}
              >
                {caption}
              </button>
            ) : caption}
          </figcaption>
        )}
      </figure>
      {renderMenu()}
      {viewerImage && (
        <SeenImageViewer
          images={[viewerImage]}
          startIndex={0}
          sourceLabel={t("md.replyImageSource")}
          onClose={() => setViewerImage(null)}
          onLocate={() => {
            const node = figureRef.current;
            if (node) node.scrollIntoView({ block: "center", behavior: "auto" });
          }}
        />
      )}
    </>
  );
}

function imageCaption(alt: string | undefined, src: string | undefined): string {
  const label = (alt ?? "").trim();
  if (label && !/^image$/i.test(label)) return label;
  const source = src ?? "";
  if (/^data:image\//i.test(source)) {
    const subtype = source.match(/^data:image\/([\w.+-]+)/i)?.[1]?.replace(/^jpeg$/i, "jpg");
    return subtype ? `image.${subtype}` : t("md.imageFallbackAlt");
  }
  const path = stripFileUri(source).split(/[?#]/, 1)[0] ?? "";
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (name && !/^data:/i.test(name)) return name;
  return label || t("md.imageFallbackAlt");
}

function MarkdownAlert({
  className,
  kind,
  children,
}: {
  className?: string;
  kind: string;
  children?: ReactNode;
}) {
  const t = useT();
  const label = ALERT_LABEL_KEYS[kind] ? t(ALERT_LABEL_KEYS[kind]) : kind;
  return (
    <aside className={className ?? "md-alert"} data-alert={kind} role="note">
      <div className="md-alert__title">{label}</div>
      {children}
    </aside>
  );
}

const ALERT_LABEL_KEYS: Record<string, DictKey> = {
  note: "md.alertNote",
  tip: "md.alertTip",
  important: "md.alertImportant",
  warning: "md.alertWarning",
  caution: "md.alertCaution",
};

const MARKDOWN_COMPONENTS: Components = {
  // Never let a link navigate the app window â hand it to the OS.
  a: MdLink,
  img: PreviewImage,
  // GFM alerts (`> [!NOTE]` etc.) become <aside class="md-alert md-alert--kind">
  // in remarkAlerts.ts; the title is localized here.
  aside: ({ className, children }) => {
    const match = /(?:^|\s)md-alert--(\w+)/.exec(className ?? "");
    const kind = match?.[1];
    if (!kind) return <aside className={className}>{children}</aside>;
    return (
      <MarkdownAlert className={className} kind={kind}>
        <SpecFence.Provider value={null}>{children}</SpecFence.Provider>
      </MarkdownAlert>
    );
  },
  // GFM `start` must survive so lists that begin at 10 / 100 keep their
  // markers. Default padding used to clip two-digit numbers.
  ol: ({ node: _olNode, start, children, className, ...props }) => (
    <ol
      {...props}
      className={className ? `md-body__ol ${className}` : "md-body__ol"}
      start={typeof start === "number" ? start : undefined}
    >
      {children}
    </ol>
  ),
  // Paths / URLs written as prose become clickable too.
  p: ({ children }) => {
    const plain = typeof children === "string" ? children.trim() : "";
    // A standalone image path is an image block. Paths embedded in prose
    // remain ordinary links, and inline/fenced code is never linkified.
    if (plain && isImagePath(plain)) return <PreviewImage src={plain} />;
    const childList = Array.isArray(children) ? children : [children];
    if (
      childList.some(
        (child) =>
          isValidElement<{ href?: string }>(child) &&
          (child.type === PreviewImage ||
            (child.type === MdLink &&
              typeof child.props.href === "string" &&
              isImagePath(stripFileUri(child.props.href)))),
      )
    ) {
      return <div className="md-body__p">{linkifyChildren(children)}</div>;
    }
    return <p className="md-body__p">{linkifyChildren(children)}</p>;
  },
  li: ({ children }) => <li className="md-body__li">{linkifyChildren(children)}</li>,
  td: ({ children }) => <td>{linkifyChildren(children)}</td>,
  blockquote: ({ children }) => <blockquote><SpecFence.Provider value={null}>{children}</SpecFence.Provider></blockquote>,
  pre: ({ children, node }) => <MdPre start={node?.position?.start.offset} end={node?.position?.end.offset}>{children}</MdPre>,
  code: ({ children, className: codeClassName }) => {
    // Keep code literal: paths in inline/fenced code are examples, not
    // image references or links to activate.
    const textContent = Array.isArray(children)
      ? children.map(String).join("")
      : typeof children === "string"
        ? children
        : "";
    const isBlock =
      Boolean(codeClassName?.includes("language-")) || textContent.includes("\n");
    const isInline = !isBlock && textContent.length > 0 && textContent.length < 200;
    return (
      <code className={codeClassName}>
        {isInline ? textContent || children : children}
      </code>
    );
  },
};

/** The plugin lists `ReactMarkdown` takes, without importing `unified` for its name. */
type MarkdownPlugins = NonNullable<ComponentProps<typeof ReactMarkdown>["remarkPlugins"]>;

/**
 * HTML only. KaTeX's default also writes hidden MathML, and the first MathML
 * element in a page makes the browser load its MathML stylesheet, whose
 * `~ :nth-child(2n)` rule makes every inserted transcript row restyle the
 * whole list for the rest of the session.
 */
const KATEX_OPTIONS = { output: "html" } as const;

/**
 * One top-level block of a message, parsed on its own (see markdownBlocks.ts).
 *
 * Memoized on its source: while a reply streams, only the block that is still
 * growing gets a new source, so only that one is parsed again. The blocks
 * before it keep both their React output and their DOM, which is also what
 * keeps a text selection intact across stream ticks.
 */
const MarkdownBlock = memo(function MarkdownBlock({
  source,
  specIndex,
  remarkPlugins,
  rehypePlugins,
  streamTail = false,
  wordFade = false,
  fadeMount = false,
  chain,
}: {
  source: string;
  specIndex?: number;
  remarkPlugins: MarkdownPlugins;
  rehypePlugins: MarkdownPlugins;
  /** The stream ends in this block: render its tail as what it will become. */
  streamTail?: boolean;
  /** Give every prose word its own span (the streaming fade). */
  wordFade?: boolean;
  /** This block's words fade in from its first one (a new card, or a block that opened while streaming). */
  fadeMount?: boolean;
  /** The message's reveal chain, shared by its blocks. */
  chain?: RevealChain;
}) {
  const text = useMemo(() => (streamTail ? closeStreamingTail(source) : source), [source, streamTail]);

  // Word fade (lib/wordSpans.ts, Rune's word reveal): words starting past the
  // length this block had at its previous parse are new and get a slot in the
  // reveal schedule; a word that keeps growing keeps its slot. The plugin reads
  // the state from a ref so the plugin list never churns.
  const wordState = useRef<WordRevealState | null>(null);
  if (!wordState.current) {
    wordState.current = { freshFrom: Number.MAX_SAFE_INTEGER, now: 0, reduced: false, scheduled: new Map(), chain };
  }
  // The length of the previous parse: a card that began from nothing (or a
  // block that opened while the card streamed) fades from its first word;
  // one mounted onto text already shown starts with all of it kept.
  const wordLastLen = useRef(fadeMount ? 0 : text.length);
  const wordPlugin = useMemo(() => makeWordSpansPlugin(wordState.current!), []);
  const plugins = useMemo(
    () => (wordFade ? [...rehypePlugins, wordPlugin] : rehypePlugins),
    [rehypePlugins, wordFade, wordPlugin],
  );
  if (wordFade) {
    const state = wordState.current;
    state.now = performance.now();
    state.reduced = prefersReducedMotion();
    state.chain = chain;
    if (text.length < wordLastLen.current) {
      // Replaced or cut (an edit-resend, the tail patch dropped): what faded
      // is gone and the block shows whole (Rune's `Arrival::Replaced`).
      state.scheduled?.clear();
      wordLastLen.current = text.length;
    }
    // Only the block the stream ends in takes new words; the others only let
    // their running fades finish.
    state.freshFrom = streamTail ? wordLastLen.current : Number.MAX_SAFE_INTEGER;
    wordLastLen.current = text.length;
  } else {
    // No fade on this render (catch-up after a hidden page, plain text): the
    // block may still have grown. Remember where it ended, and drop any fade
    // that was in flight, so a later fade starts at genuinely new words
    // instead of sweeping everything that was settled in one piece.
    wordState.current?.scheduled?.clear();
    wordLastLen.current = text.length;
  }

  const markdown = useMemo(
    () => (
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={plugins}
        // Default urlTransform kills any href whose "protocol" isn't http(s) —
        // `file:///D:/x` and even `D:\x` drive paths render as href="". Local
        // targets are the whole point here, and clicks never navigate the
        // window (MdLink always preventDefaults and hands off to the OS), so
        // the sanitizing transform is replaced with a local-target decoder.
        urlTransform={decodeLocalTarget}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    ),
    [plugins, rehypePlugins, remarkPlugins, text],
  );
  if (specIndex === undefined || !/(`{3}|~{3})[\t ]*spec\b/i.test(source)) return markdown;
  return <SpecFence.Provider value={{ source, streaming: streamTail, block: specIndex }}>{markdown}</SpecFence.Provider>;
});

/**
 * Renders assistant/user transcript as GitHub Flavored Markdown.
 * Stack is the usual one: react-markdown + remark-gfm. remark-breaks turns
 * single newlines into <br>, which chat UIs expect (GFM itself does not).
 * Streaming-friendly: incomplete markdown still shows until closed.
 *
 * Pre-pass (prepareMarkdownForRender) only repairs invalid model output so GFM
 * can parse it (fences glued to Chinese, short table delimiter rows). It does
 * not invent a dialect.
 *
 * Rich pipeline (research-codeg.md B1/B3/B4): a cheap scan (richMarkdown.ts)
 * decides per message whether the heavy engines are worth loading. Math adds
 * remark-math (singleDollarTextMath off — `$9.99` stays literal; guarded
 * `$x^2$` pairs are rewritten to `$$` inline first, inlineDollarMath.ts)
 * plus rehype-katex and rewrites LaTeX `\[ … \]` to `$$ … $$`; fenced info
 * strings route `mermaid`/`spec` to their cards, and every other fenced
 * language gets shiki highlighting once the text has been quiet. Everything
 * degrades to the plain pipeline, so a failed lazy chunk load never breaks
 * the transcript.
 *
 * The text renders one top-level block at a time (markdownBlocks.ts). Parsing
 * the whole message on every stream tick was the largest recurring cost of a
 * streaming reply — it grows with the reply, not with the chunk — and a
 * block that is not the last one never changes again, so it is parsed once.
 * The DOM is the same flat sequence of blocks a whole-document parse gives,
 * and it stays the same when the reply finishes: nothing is re-projected.
 */
export const MarkdownBody = memo(function MarkdownBody({
  text,
  literalSpecs = false,
  className,
  immediate,
  streaming,
  wordFade,
  fadeMount,
}: MarkdownBodyProps) {
  // Hooks first: text can flip empty ⇄ non-empty between renders, so no early
  // return may come before them.
  const deferredText = useDeferredValue(text);
  // Preserve the first paint when a card flips from empty to non-empty; after
  // that the deferred value lets scroll/input win over a long markdown parse.
  const renderText = immediate ? text : deferredText || text;
  const features = useMemo(() => scanRichFeatures(renderText), [renderText]);
  const math = useMathPack(features.math);
  const remarkPlugins = useMemo<MarkdownPlugins>(() => {
    if (!math) return [remarkGfm, remarkAlerts, remarkBreaks];
    const mathPlugin = [
      math.remarkMath,
      { singleDollarTextMath: false },
    ] as [typeof math.remarkMath, { singleDollarTextMath: boolean }];
    return [remarkGfm, remarkAlerts, remarkBreaks, mathPlugin];
  }, [math]);
  const rehypePlugins = useMemo<MarkdownPlugins>(() => (math ? [[math.rehypeKatex, KATEX_OPTIONS]] : []), [math]);
  const source = useMemo(
    () =>
      features.math
        ? normalizeInlineDollarMath(normalizeMathDelimiters(prepareMarkdownForRender(renderText)))
        : prepareMarkdownForRender(renderText),
    [features.math, renderText],
  );
  const blocks = useMemo(() => splitMarkdownBlocks(source, { math: features.math }), [features.math, source]);
  const lastRange = blocks.ranges.length - 1;
  // The reveal chain across this message's blocks (Rune's `RevealChain`), and
  // how many blocks it had when the card mounted: a block that opens after
  // that, while the reply streams, fades in from its first word.
  const chain = useRef<RevealChain>({ until: 0 }).current;
  const mountedBlocks = useRef<number | null>(null);
  if (mountedBlocks.current == null && text) mountedBlocks.current = blocks.ranges.length;
  const markdown = useMemo(
    () => (
      <div className={className ? `md-body ${className}` : "md-body"}>
        {blocks.ranges.map((range, index) => (
          <Fragment key={index}>
            {/* react-markdown separates a document's top-level blocks with a
                newline text node; kept here so the DOM is the same, to the
                character, as a whole-document parse. */}
            {index > 0 ? "\n" : null}
            <MarkdownBlock
              source={markdownBlockSource(source, range, blocks.definitions)}
              specIndex={literalSpecs ? undefined : index}
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
              // Only the block the stream ends in can be half-typed.
              streamTail={streaming === true && index === lastRange}
              wordFade={wordFade}
              fadeMount={fadeMount || (streaming === true && index >= (mountedBlocks.current ?? 0))}
              chain={chain}
            />
          </Fragment>
        ))}
      </div>
    ),
    [blocks, chain, className, fadeMount, literalSpecs, rehypePlugins, remarkPlugins, source, streaming, wordFade],
  );
  if (!text) return null;
  return markdown;
});
