/** Build identity injected by `define` in vite.config.ts (fixed values in vitest.config.ts). */
declare const __APP_COMMIT__: string;
declare const __APP_VERSION__: string;
declare const __APP_RELEASED__: boolean;
/** The box version this checkout bundles (the pin in scripts/fetch-node-sidecar.sh), or `unknown`. */
declare const __BOX_BUNDLED__: string;
