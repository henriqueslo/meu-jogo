/* ESLint (flat config). Sem plugins nem build: só as regras recomendadas + um punhado que pega bugs de verdade neste
 * projeto (variável sem uso, == em vez de ===, var, await esquecido em laço). Rode com `npm run lint`. */
import js from "@eslint/js";

const browser = {
  window: "readonly", document: "readonly", navigator: "readonly", location: "readonly", history: "readonly", localStorage: "readonly",
  sessionStorage: "readonly", performance: "readonly", fetch: "readonly", WebSocket: "readonly", crypto: "readonly", URL: "readonly",
  Intl: "readonly", Image: "readonly", Blob: "readonly", FileReader: "readonly", CSS: "readonly", matchMedia: "readonly",
  setTimeout: "readonly", clearTimeout: "readonly", setInterval: "readonly", clearInterval: "readonly", requestAnimationFrame: "readonly",
  cancelAnimationFrame: "readonly", console: "readonly", TextEncoder: "readonly", TextDecoder: "readonly", AbortController: "readonly",
  Promise: "readonly", structuredClone: "readonly", queueMicrotask: "readonly", Uint32Array: "readonly", Uint8Array: "readonly",
  HTMLElement: "readonly", Event: "readonly", CustomEvent: "readonly", getComputedStyle: "readonly", alert: "readonly", confirm: "readonly",
  innerWidth: "readonly", innerHeight: "readonly", File: "readonly", URLSearchParams: "readonly", HTMLCanvasElement: "readonly", DOMParser: "readonly",
  OffscreenCanvas: "readonly", PerformanceObserver: "readonly", NodeFilter: "readonly", ClipboardItem: "readonly", ResizeObserver: "readonly", IntersectionObserver: "readonly", MutationObserver: "readonly",
};
const workers = {
  fetch: "readonly", Request: "readonly", Response: "readonly", Headers: "readonly", URL: "readonly", crypto: "readonly", console: "readonly",
  TextEncoder: "readonly", TextDecoder: "readonly", WebSocketPair: "readonly", Intl: "readonly", setTimeout: "readonly", clearTimeout: "readonly",
  structuredClone: "readonly", Uint8Array: "readonly", Promise: "readonly",
};
const node = {
  process: "readonly", console: "readonly", Buffer: "readonly", URL: "readonly", setTimeout: "readonly", clearTimeout: "readonly", setImmediate: "readonly",
  setInterval: "readonly", clearInterval: "readonly", fetch: "readonly", Request: "readonly", Response: "readonly", Headers: "readonly",
  crypto: "readonly", TextEncoder: "readonly", TextDecoder: "readonly", structuredClone: "readonly", Intl: "readonly", WebSocket: "readonly",
  globalThis: "readonly", require: "readonly", module: "writable", __dirname: "readonly", __filename: "readonly", queueMicrotask: "readonly", AbortController: "readonly", performance: "readonly", Uint8Array: "readonly", Uint32Array: "readonly",
  // os testes montam doubles destes globais do navegador
  window: "writable", document: "writable", navigator: "writable", location: "writable", localStorage: "writable", sessionStorage: "writable",
};

export default [
  { ignores: ["node_modules/", "test-results/", "playwright-report/", ".wrangler/", "coverage/"] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2023, sourceType: "module" },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": "error",
      "no-var": "error",
      "no-unused-vars": ["error", { args: "after-used", argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
      "no-implicit-coercion": ["error", { allow: ["!!"] }],
      "no-throw-literal": "error",
      "require-atomic-updates": "off",
    },
  },
  { files: ["site/**/*.js"], languageOptions: { globals: browser } },
  { files: ["worker/**/*.js"], languageOptions: { globals: workers } },
  { files: ["test/**/*.js", "*.config.js"], languageOptions: { globals: node } },
  // os specs rodam no Node, mas passam funções para page.evaluate(), que rodam no navegador: os dois conjuntos de globais valem
  { files: ["e2e/**/*.js", "tools/**/*.{js,mjs,cjs}"], languageOptions: { globals: { ...browser, ...node } } },
];
