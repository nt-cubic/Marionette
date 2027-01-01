import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

/**
 * WebView2 on Windows is modern Chromium and always picks `.woff2` first from
 * KaTeX's `@font-face` declarations. Stripping legacy `.woff` and `.ttf`
 * fallbacks from `katex.min.css` removes 40 dead font files (~800 KB raw /
 * ~587 KB Brotli) from `dist/` and the embedded Tauri executable with zero
 * visual change.
 */
function stripLegacyKatexFonts(): Plugin {
  return {
    name: "marionette-strip-legacy-katex-fonts",
    enforce: "pre",
    transform(code, id) {
      if (!id.replace(/\\/g, "/").includes("katex/dist/katex")) return null;
      if (!id.endsWith(".css")) return null;
      const stripped = code.replace(
        /,url\(fonts\/[^)]+\.woff\)\s*format\("woff"\),url\(fonts\/[^)]+\.ttf\)\s*format\("truetype"\)/g,
        "",
      );
      if (stripped === code) return null;
      return { code: stripped, map: null };
    },
  };
}

/**
 * Mermaid v12's own layout registry has a build-time switch (`...true ? [cose-bilkent, ...elkLayoutLoaders()] : []`)
 * whose upstream comment explicitly documents that omitting them causes
 * `getRegisteredLayoutAlgorithm` to fall back gracefully to `dagre`.
 * Flipping that switch drops the 1.44 MB `elkjs` bundle + `cose-bilkent`
 * from `dist/` and `Marionette.exe` while keeping every diagram (including
 * `flowchart-elk`) rendering cleanly via `dagre`.
 */
function stripMermaidHeavyLayouts(): Plugin {
  return {
    name: "marionette-strip-mermaid-heavy-layouts",
    enforce: "pre",
    transform(code, id) {
      const normalized = id.replace(/\\/g, "/");
      if (!normalized.includes("node_modules/mermaid/dist/chunks/mermaid.core/")) return null;
      if (!code.includes("elkLayoutLoaders") || !code.includes("cose-bilkent")) return null;
      const patched = code.replace(
        /\.\.\.true\s*\?\s*\[\s*\{\s*name:\s*"cose-bilkent"[\s\S]*?\.\.\.elkLayoutLoaders\(\)\s*\]\s*:\s*\[\s*\]/,
        "...[]",
      );
      if (patched === code) return null;
      return { code: patched, map: null };
    },
  };
}

/**
 * `src/lib/mockScene.ts` (36.5 KB of fake demo transcripts, projects, quotas,
 * and staff profiles) is only used in Vite dev (`?scene=ref`, `scripts/shoot-readme.mjs`).
 * In production builds (`vite build`), replacing it with a zero-allocation stub
 * removes all demo data from `dist/` and eliminates startup object allocation.
 */
function stripMockSceneInProd(): Plugin {
  return {
    name: "marionette-strip-mock-scene-in-prod",
    apply: "build",
    enforce: "pre",
    transform(_code, id) {
      if (!id.replace(/\\/g, "/").endsWith("/src/lib/mockScene.ts")) return null;
      return {
        code: `
export function previewScene() { return null; }
export const SCENE_PROJECT_DEMO_ID = "";
export const SCENE_PROJECT_MARIONETTE_ID = "";
export const SCENE_PROJECT_SEASIDE_ID = "";
export const SCENE_PROJECT_JINGZHE_ID = "";
export const SCENE_PROJECT_RIME_CONFIG_ID = "";
export const SCENE_PROJECT_UNITY_ID = "";
export const SCENE_PROJECT_HOMELAB_ID = "";
export const SCENE_PROJECT_BLOG_ID = "";
export const SCENE_SESSION_GREET_ID = "";
export const SCENE_SESSION_README_ID = "";
export const SCENE_SESSION_VITEST_ID = "";
export const SCENE_SESSION_TRAY_ID = "";
export const SCENE_SESSION_DEVLOG_ID = "";
export const SCENE_SESSION_CAMERA_ID = "";
export const SCENE_SESSION_WEEKLY_ID = "";
export const SCENE_SESSION_GITHUB_ID = "";
export const SCENE_SESSION_DEEPSEEK_ID = "";
export const SCENE_SESSION_STAFF_ID = "";
export const sceneProjects = [];
export const sceneAgents = [];
export const sceneSessions = [];
export const sceneChatSessions = [];
export const sceneAllSessions = [];
export const sceneOpenSessionIds = [];
export const scenePlanBySession = {};
export const sceneGreetingCapabilities = {};
export const sceneChangedFiles = [];
export const sceneQuotaEntries = [];
export const sceneTerminals = [];
export const sceneStaffSnapshot = { staff: [], paused: false };
export const sceneChiefTasks = [];
export function sceneTranscriptEvents() { return []; }
export function sceneTranscriptPage() { return { events: [], totalLines: 0, firstLine: 0 }; }
export function seedSceneUiRestore() {}
export const sceneBridgeModels = { models: [], updatedAt: "" };
`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [react(), stripLegacyKatexFonts(), stripMermaidHeavyLayouts(), stripMockSceneInProd()],
  clearScreen: false,
  worker: { format: "es" },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    watch: {
      // Rust compilation creates and locks executables in this directory on Windows;
      // fortest/ holds isolated-instance WebView2 profiles whose locked files kill the watcher (EBUSY).
      ignored: ["**/src-tauri/target/**", "**/fortest/**"]
    }
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        // Actionable desktop prompt popup (Tauri WebviewUrl::App("attention.html")).
        attention: fileURLToPath(new URL("./attention.html", import.meta.url)),
      },
    },
  },
});
