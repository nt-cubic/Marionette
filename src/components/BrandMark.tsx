import { memo } from "react";

export type BrandKey =
  | "claude"
  | "codex"
  | "deepseek"
  | "grok"
  | "opencode"
  | "zcode"
  | "antigravity"
  | "ollama"
  | "pi"
  | "cursor"
  | "openrouter"
  | "unknown";

/** Map any agent id, engine provider key, or display label to a canonical brand key. */
export function resolveBrandKey(id?: string | null, label?: string | null): BrandKey {
  const hay = `${id ?? ""} ${label ?? ""}`.toLowerCase();
  if (/\bclaude\b|anthropic/.test(hay)) return "claude";
  if (/\bcodex\b|openai|chatgpt/.test(hay)) return "codex";
  if (/deepseek|\bdsh\b/.test(hay)) return "deepseek";
  if (/\bgrok\b|\bxai\b|x\.ai/.test(hay)) return "grok";
  if (/opencode/.test(hay)) return "opencode";
  if (/zcode|z\.ai|\bzai\b|zhipu|智谱|\bglm\b/.test(hay)) return "zcode";
  if (/antigravity|gemini|google/.test(hay)) return "antigravity";
  if (/ollama/.test(hay)) return "ollama";
  if (/\bcursor\b/.test(hay)) return "cursor";
  if (/openrouter/.test(hay)) return "openrouter";
  if (/(?:^|[\s:/_-])pi(?:$|[\s:/_-])/.test(hay)) return "pi";
  return "unknown";
}

const BRAND_COLORS: Record<Exclude<BrandKey, "unknown">, string | null> = {
  claude: "#D97757",
  codex: "#0A84FF",
  deepseek: "#4D6BFE",
  grok: null, // monochrome by brand — follows currentColor
  opencode: null,
  zcode: "#5B6DC2",
  antigravity: "#3186FF",
  ollama: null,
  pi: null,
  cursor: null,
  openrouter: null,
};

type BrandMarkProps = {
  id?: string | null;
  label?: string | null;
  size?: number;
  /** "mono" always uses currentColor (grey/white); "brand" tints colour brands while keeping mono brands on currentColor. */
  tone?: "mono" | "brand";
  className?: string;
};

/**
 * Vector brand mark for AI providers & agent harnesses.
 * Paths for Claude, Codex, DeepSeek, Grok, OpenCode, Z.ai and Gemini are adapted
 * from QuotaBar (MIT License). Pi's is the official brand-kit symbol
 * (elanor.earendil.com/brand), used verbatim. Unknown/custom sources render a
 * clean monogram.
 */
export const BrandMark = memo(function BrandMark({
  id,
  label,
  size = 16,
  tone = "mono",
  className,
}: BrandMarkProps) {
  const key = resolveBrandKey(id, label);
  const fill = tone === "brand" && key !== "unknown" && BRAND_COLORS[key] ? BRAND_COLORS[key]! : "currentColor";

  switch (key) {
    case "claude":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={fill} aria-hidden="true">
          <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" />
        </svg>
      );
    case "codex":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 256 260" fill={fill} aria-hidden="true">
          <path d="M239.184 106.203a64.716 64.716 0 0 0-5.576-53.103C219.452 28.459 191 15.784 163.213 21.74A65.586 65.586 0 0 0 52.096 45.22a64.716 64.716 0 0 0-43.23 31.36c-14.31 24.602-11.061 55.634 8.033 76.74a64.665 64.665 0 0 0 5.525 53.102c14.174 24.65 42.644 37.324 70.446 31.36a64.72 64.72 0 0 0 48.754 21.744c28.481.025 53.714-18.361 62.414-45.481a64.767 64.767 0 0 0 43.229-31.36c14.137-24.558 10.875-55.423-8.083-76.483Zm-97.56 136.338a48.397 48.397 0 0 1-31.105-11.255l1.535-.87 51.67-29.825a8.595 8.595 0 0 0 4.247-7.367v-72.85l21.845 12.636c.218.111.37.32.409.563v60.367c-.056 26.818-21.783 48.545-48.601 48.601Zm-104.466-44.61a48.345 48.345 0 0 1-5.781-32.589l1.534.921 51.722 29.826a8.339 8.339 0 0 0 8.441 0l63.181-36.425v25.221a.87.87 0 0 1-.358.665l-52.335 30.184c-23.257 13.398-52.97 5.431-66.404-17.803ZM23.549 85.38a48.499 48.499 0 0 1 25.58-21.333v61.39a8.288 8.288 0 0 0 4.195 7.316l62.874 36.272-21.845 12.636a.819.819 0 0 1-.767 0L41.353 151.53c-23.211-13.454-31.171-43.144-17.804-66.405v.256Zm179.466 41.695-63.08-36.63L161.73 77.86a.819.819 0 0 1 .768 0l52.233 30.184a48.6 48.6 0 0 1-7.316 87.635v-61.391a8.544 8.544 0 0 0-4.4-7.213Zm21.742-32.69-1.535-.922-51.619-30.081a8.39 8.39 0 0 0-8.492 0L99.98 99.808V74.587a.716.716 0 0 1 .307-.665l52.233-30.133a48.652 48.652 0 0 1 72.236 50.391v.205ZM88.061 139.097l-21.845-12.585a.87.87 0 0 1-.41-.614V65.685a48.652 48.652 0 0 1 79.757-37.346l-1.535.87-51.67 29.825a8.595 8.595 0 0 0-4.246 7.367l-.051 72.697Zm11.868-25.58 28.138-16.217 28.188 16.218v32.434l-28.086 16.218-28.188-16.218-.052-32.434Z" />
        </svg>
      );
    case "deepseek":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={fill} aria-hidden="true">
          <path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 0 1-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 0 0-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 0 1-.465.137 9.597 9.597 0 0 0-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 0 0 1.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 0 1 1.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 0 1 .415-.287.302.302 0 0 1 .2.288.306.306 0 0 1-.31.307.303.303 0 0 1-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 0 1-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 0 1 .016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 0 1-.254-.078.253.253 0 0 1-.114-.358c.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" />
        </svg>
      );
    case "grok":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 1024 1024" fill={fill} aria-hidden="true">
          <path d="M395.479 633.828L735.91 381.105C752.599 368.715 776.454 373.548 784.406 392.792C826.26 494.285 807.561 616.253 724.288 699.996C641.016 783.739 525.151 802.104 419.247 760.277L303.556 814.143C469.49 928.202 670.987 899.995 796.901 773.282C896.776 672.843 927.708 535.937 898.785 412.476L899.047 412.739C857.105 231.37 909.358 158.874 1016.4 10.6326C1018.93 7.11771 1021.47 3.60279 1024 0L883.144 141.651V141.212L395.392 633.916" />
          <path d="M325.226 695.251C206.128 580.84 226.662 403.776 328.285 301.668C403.431 226.097 526.549 195.254 634.026 240.596L749.454 186.994C728.657 171.88 702.007 155.623 671.424 144.2C533.19 86.9942 367.693 115.465 255.323 228.382C147.234 337.081 113.244 504.215 171.613 646.833C215.216 753.423 143.739 828.818 71.7385 904.916C46.2237 931.893 20.6216 958.87 0 987.429L325.139 695.339" />
        </svg>
      );
    case "opencode":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={fill} fillRule="evenodd" aria-hidden="true">
          <path d="M16 6H8v12h8V6zm4 16H4V2h16v20z" />
        </svg>
      );
    case "zcode":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={fill} fillRule="evenodd" aria-hidden="true">
          <path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" />
        </svg>
      );
    case "antigravity":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 296 298" fill={fill} aria-hidden="true">
          <path d="M141.201 4.886c2.282-6.17 11.042-6.071 13.184.148l5.985 17.37a184.004 184.004 0 0 0 111.257 113.049l19.304 6.997c6.143 2.227 6.156 10.91.02 13.155l-19.35 7.082a184.001 184.001 0 0 0-109.495 109.385l-7.573 20.629c-2.241 6.105-10.869 6.121-13.133.025l-7.908-21.296a184 184 0 0 0-109.02-108.658l-19.698-7.239c-6.102-2.243-6.118-10.867-.025-13.132l20.083-7.467A183.998 183.998 0 0 0 133.291 26.28l7.91-21.394Z" />
        </svg>
      );
    case "ollama":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={fill} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.5 3.5c-.8 0-1.5 1.3-1.5 3.2v2.1C5.4 9.8 4.5 11.5 4.5 13.6c0 3.7 3.3 6.9 7.5 6.9s7.5-3.2 7.5-6.9c0-2.1-.9-3.8-2.5-4.8V6.7c0-1.9-.7-3.2-1.5-3.2-.9 0-1.6 1.2-1.9 2.7a7.8 7.8 0 0 0-3.2 0C10.1 4.7 9.4 3.5 8.5 3.5Z" />
          <circle cx="9.6" cy="13.2" r="0.95" fill={fill} stroke="none" />
          <circle cx="14.4" cy="13.2" r="0.95" fill={fill} stroke="none" />
        </svg>
      );
    case "pi":
      // Official Pi symbol (elanor.earendil.com/brand): the pixel mark. The
      // monochrome asset is the one for single-colour chrome — currentColor
      // is its on-light/on-dark substitution; a brand tone uses the kit's
      // three colours verbatim. Geometry and colours unchanged (the kit asks
      // for no recolouring, redrawing or stretching), only optically inset:
      // the mark is solid and full-bleed, so at the same box it reads heavier
      // than the line marks beside it; ~83% puts its mass on their scale.
      const inset = "-56 -56 672 672";
      return tone === "brand" ? (
        <svg className={className} width={size} height={size} viewBox={inset} aria-hidden="true">
          <path fill="#f1be58" d="M560 560H420V280H560V560Z" />
          <path fill="#f08f88" d="M420 0V280H280V140H0V0H420Z" />
          <path fill="#4d9abf" d="M140 560H0V140H140V280H280V420H140V560Z" />
        </svg>
      ) : (
        <svg className={className} width={size} height={size} viewBox={inset} fill={fill} aria-hidden="true">
          <path d="M420 280H280V140H140V280H280V420H140V560H0V0H420V280Z" />
          <path d="M560 560H420V280H560V560Z" />
        </svg>
      );
    case "cursor":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={fill} aria-hidden="true">
          <path d="M12 2L3.5 7v10L12 22l8.5-5V7L12 2zm0 2.3l6.2 3.65L12 11.6 5.8 7.95 12 4.3zm-6.5 5.4l5.5 3.25v6.45l-5.5-3.25V9.7zm13 0v6.45L13 19.4v-6.45l5.5-3.25z" />
        </svg>
      );
    case "openrouter":
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={fill} strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="5" cy="12" r="2.2" />
          <circle cx="19" cy="6.5" r="2.2" />
          <circle cx="19" cy="17.5" r="2.2" />
          <path d="M7.2 12H12l4.8-5.5M12 12l4.8 5.5" />
        </svg>
      );
    default: {
      const initial = (label ?? id ?? "?").trim().replace(/^[^a-zA-Z0-9\u4e00-\u9fa5]+/, "").slice(0, 1).toUpperCase() || "•";
      return (
        <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="none" stroke={fill} strokeWidth="1.8" opacity="0.7" />
          <text x="12" y="16" textAnchor="middle" fontSize="11.5" fontWeight="600" fill={fill}>
            {initial}
          </text>
        </svg>
      );
    }
  }
});
