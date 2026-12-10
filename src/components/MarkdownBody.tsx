import { Check, Copy } from "lucide-react";
import { createContext, Fragment, isValidElement, memo, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { t, useT } from "../lib/i18n";
import { isImagePath } from "../lib/toolBody";
import { isDocPath } from "../lib/openFile";
import { stripFileUri } from "../lib/imageAttachments";
import { normalizeInlineDollarMath } from "../lib/inlineDollarMath";
import { markdownBlockSource, splitMarkdownBlocks } from "../lib/markdownBlocks";
import { prepareMarkdownForRender } from "../lib/markdownText";
import { useMathPack } from "../lib/mathPack";
import { normalizeMathDelimiters, scanRichFeatures } from "../lib/richMarkdown";
import { prefersReducedMotion } from "../lib/reducedMotion";
import { closeStreamingTail } from "../lib/streamTail";
import { resolveToolImagePath } from "../lib/toolBody";
import { makeWordSpansPlugin, WORD_FADE_MS, type WordRevealState } from "../lib/wordSpans";
import {
  loadLocalImage,
  imagePreviewStyle,
  peekImageDimensions,
  peekLocalImage,
  rememberImageDimensions,
  type ImageDimensions,
  type LoadedLocalImage,
} from "../lib/localImageCache";
import { linkifyChildren, useLinkMenu } from "./LinkedText";
import { MdMermaid } from "./MdMermaid";
import { useShikiHtml } from "./MdShikiCode";
import { SpecCard } from "./SpecCard";
import { SeenImageViewer } from "./seen/SeenImageViewer";
import type { LinkTarget } from "../lib/linkTargets";
import type { SeenImage } from "../lib/seenImages";

type MarkdownBodyProps = {
  text: string;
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
  /** The rendered `.md-body` root, for measuring the live block (PacedMarkdown). */
  rootRef?: Ref<HTMLDivElement>;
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
 * Widest band of just-arrived words that still fades, in characters (~2–3
 * lines). Past this the words land opaque instead of chasing a stream that is
 * faster than any fade: Rune's reveal compresses its stagger and bounds the
 * burst (0.45s for graphemes), so a fast line reads as landed, then scrolls.
 */
const FRESH_BAND_MAX = 320;
/**
 * Queued reveal units that mean the stream outran the fade (~one line and a
 * half of CJK). The queue is dropped and the text lands opaque; holding it
 * invisible would show empty room the model already filled.
 */
const REVEAL_QUEUE_MAX = 64;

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
function MdPre({ children }: { children?: ReactNode }) {
  const { lang, text } = fenceInfo(children);
  const route = lang.toLowerCase();
  if (route === "mermaid") return <MdMermaid code={text} />;
  if (route === "spec") return <SpecCard raw={text} />;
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

/** Resolved path → its bytes, so scrolling and re-renders never re-read. */
type LoadedImage = LoadedLocalImage;

function loadImage(path: string): Promise<LoadedImage> {
  return loadLocalImage(path);
}

/** Paths the asset protocol can serve when the byte reader refuses a format. */
function isAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/");
}

/**
 * Inline image — click opens the shared full-screen image viewer.
 * Right-click opens the menu (Open with system viewer / Show in Explorer /
 * Copy path). stopPropagation so a click inside a markdown link
 * (`[![alt](img)](url)`) doesn't fire twice.
 *
 * Display src: http(s) loads natively; a local file cannot be loaded by the
 * webview by URL, so its bytes come through the same reader the tool cards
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
  const [loaded, setLoaded] = useState<LoadedImage | null>(() =>
    localPath && !remote ? peekLocalImage(localPath) ?? null : null,
  );
  const [dimensions, setDimensions] = useState<ImageDimensions | null>(() =>
    localPath ? peekImageDimensions(localPath) ?? null : null,
  );
  const [failed, setFailed] = useState(false);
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
    setDimensions(localPath ? peekImageDimensions(localPath) ?? null : null);
    if (!src || remote) {
      setLoaded(null);
      setFailed(false);
      return;
    }
    if (!isTauriRuntime()) {
      // Plain-browser preview has no filesystem: keep the path visible instead
      // of an empty <img>.
      setFailed(true);
      return;
    }
    let cancelled = false;
    setFailed(false);
    const cached = peekLocalImage(localPath ?? "");
    if (cached) {
      setLoaded(cached);
      if (cached.width && cached.height) {
        setDimensions({ width: cached.width, height: cached.height });
      }
      return;
    }
    setLoaded(null);
    void loadImage(localPath ?? "")
      .then((image) => {
        if (cancelled) return;
        setLoaded(image);
        if (image.width && image.height) {
          setDimensions({ width: image.width, height: image.height });
        }
      })
      .catch(() => {
        if (cancelled) return;
        // The reader refuses some formats / very large files; the asset
        // protocol can still serve an absolute one.
        if (localPath && isAbsolutePath(localPath)) {
          setLoaded({ dataUrl: convertFileSrc(localPath), path: localPath });
          return;
        }
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [localPath, remote, src]);

  const displaySrc = remote ? localPath : loaded?.dataUrl;
  // A near-miss match means the file read is not the path in the reply.
  const shownPath = loaded?.path ?? localPath;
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
          style={imagePreviewStyle(dimensions ?? undefined, 420, 200, 2.1)}
        >
          {displaySrc && !failed ? (
            <img
              src={displaySrc}
              alt={caption}
              loading="lazy"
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
              onError={() => setFailed(true)}
              onLoad={(event) => {
                const width = event.currentTarget.naturalWidth;
                const height = event.currentTarget.naturalHeight;
                setDimensions({ width, height });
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

const MARKDOWN_COMPONENTS: Components = {
  // Never let a link navigate the app window â hand it to the OS.
  a: MdLink,
  img: PreviewImage,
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
  pre: ({ children }) => <MdPre>{children}</MdPre>,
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
 * One top-level block of a message, parsed on its own (see markdownBlocks.ts).
 *
 * Memoized on its source: while a reply streams, only the block that is still
 * growing gets a new source, so only that one is parsed again. The blocks
 * before it keep both their React output and their DOM, which is also what
 * keeps a text selection intact across stream ticks.
 */
const MarkdownBlock = memo(function MarkdownBlock({
  source,
  remarkPlugins,
  rehypePlugins,
  streamTail = false,
  wordFade = false,
  fadeMount = false,
}: {
  source: string;
  remarkPlugins: MarkdownPlugins;
  rehypePlugins: MarkdownPlugins;
  /** The stream ends in this block: render its tail as what it will become. */
  streamTail?: boolean;
  /** Give every prose word its own span (the streaming fade). */
  wordFade?: boolean;
  /** The card began from nothing: this block's words fade in on mount. */
  fadeMount?: boolean;
}) {
  const text = useMemo(() => (streamTail ? closeStreamingTail(source) : source), [source, streamTail]);

  // Word fade: which words are still inside their fade comes from this
  // block's own length history, one fade ago, plus the reveal schedule the
  // plugin keeps per source offset (lib/wordSpans.ts). The plugin reads the
  // state from a ref so the plugin list never churns.
  const wordState = useRef<WordRevealState>({
    freshFrom: Number.MAX_SAFE_INTEGER,
    now: 0,
    reduced: false,
    queueEnd: 0,
    scheduled: new Map(),
  });
  const wordLastLen = useRef(0);
  const wordHistory = useRef<{ at: number; len: number }[]>([]);
  // Bumped once when the reveal floods, so the block re-parses without the
  // queued (invisible) spans even if no more text arrives.
  const [revealFloodTick, setRevealFloodTick] = useState(0);
  const wordPlugin = useMemo(() => makeWordSpansPlugin(wordState.current), []);
  const plugins = useMemo(
    () => (wordFade ? [...rehypePlugins, wordPlugin] : rehypePlugins),
    [rehypePlugins, wordFade, wordPlugin, revealFloodTick],
  );
  if (wordFade) {
    const state = wordState.current;
    const now = performance.now();
    state.now = now;
    state.reduced = prefersReducedMotion();
    // The reveal queue ran more than about a line behind the arrived text: a
    // fast stream outran the fade, and holding the text invisible would show
    // blank bullets/room the model already filled. Drop the queue and land it
    // opaque — latched for this block. Bumping a tick re-parses now, even if
    // the pacer has already delivered every byte (no other render coming).
    if (!state.flooded && state.scheduled && streamTail) {
      let queued = 0;
      for (const unit of state.scheduled.values()) {
        if (unit.start > now) queued += 1;
      }
      if (queued > REVEAL_QUEUE_MAX) {
        state.flooded = true;
        state.scheduled.clear();
        state.queueEnd = 0;
        setRevealFloodTick((tick) => tick + 1);
      }
    }
    // A replaced/shrunk block forgets the units it no longer has, so a grow
    // back (an edit-resend) cannot resurrect an old schedule.
    if (text.length < wordLastLen.current && state.scheduled) {
      state.flooded = false;
      for (const offset of state.scheduled.keys()) {
        if (offset >= text.length) state.scheduled.delete(offset);
      }
      state.queueEnd = Math.min(state.queueEnd ?? 0, now);
    }
    wordLastLen.current = text.length;
    // Fresh words only while this block is the one the stream ends in. Once
    // the stream has moved on (or the turn ended) no new unit is queued; the
    // ones already fading still finish (wordSpans keeps their schedule). A
    // flooded block queues nothing: everything is already opaque.
    if (!streamTail || state.flooded) {
      state.freshFrom = Number.MAX_SAFE_INTEGER;
    } else {
      let freshFrom = wordHistory.current.length === 0 && fadeMount ? 0 : Number.MAX_SAFE_INTEGER;
      for (const sample of wordHistory.current) {
        if (now - sample.at <= WORD_FADE_MS + 80) {
          freshFrom = sample.len;
          break;
        }
      }
      // A stream faster than the fade does not get an ever-wider moving band:
      // words older than the newest ~2–3 lines have already been read as
      // arrived, so they land opaque and only the trailing band fades. The
      // units inside the band are queued with Rune's compressed stagger
      // (`reveal_phase.rs`: 20ms → 5.5ms per word, 0.45s grapheme budget), so
      // a fast line reads as landed, then the view scrolls.
      freshFrom = Math.max(freshFrom, text.length - FRESH_BAND_MAX);
      state.freshFrom = freshFrom;
    }
  }
  useLayoutEffect(() => {
    if (!wordFade) return;
    const now = performance.now();
    const history = wordHistory.current;
    history.push({ at: now, len: text.length });
    while (history.length > 2 && now - history[0]!.at > 1200) history.shift();
  }, [text.length, wordFade]);

  return useMemo(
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
  className,
  immediate,
  streaming,
  wordFade,
  fadeMount,
  rootRef,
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
    if (!math) return [remarkGfm, remarkBreaks];
    const mathPlugin = [
      math.remarkMath,
      { singleDollarTextMath: false },
    ] as [typeof math.remarkMath, { singleDollarTextMath: boolean }];
    return [remarkGfm, remarkBreaks, mathPlugin];
  }, [math]);
  const rehypePlugins = useMemo<MarkdownPlugins>(() => (math ? [math.rehypeKatex] : []), [math]);
  const source = useMemo(
    () =>
      features.math
        ? normalizeInlineDollarMath(normalizeMathDelimiters(prepareMarkdownForRender(renderText)))
        : prepareMarkdownForRender(renderText),
    [features.math, renderText],
  );
  const blocks = useMemo(() => splitMarkdownBlocks(source, { math: features.math }), [features.math, source]);
  const lastRange = blocks.ranges.length - 1;
  const markdown = useMemo(
    () => (
      <div ref={rootRef} className={className ? `md-body ${className}` : "md-body"}>
        {blocks.ranges.map((range, index) => (
          <Fragment key={index}>
            {/* react-markdown separates a document's top-level blocks with a
                newline text node; kept here so the DOM is the same, to the
                character, as a whole-document parse. */}
            {index > 0 ? "\n" : null}
            <MarkdownBlock
              source={markdownBlockSource(source, range, blocks.definitions)}
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
              // Only the block the stream ends in can be half-typed.
              streamTail={streaming === true && index === lastRange}
              wordFade={wordFade}
              fadeMount={fadeMount}
            />
          </Fragment>
        ))}
      </div>
    ),
    [blocks, className, fadeMount, rehypePlugins, remarkPlugins, source, streaming, wordFade],
  );
  if (!text) return null;
  return markdown;
});
