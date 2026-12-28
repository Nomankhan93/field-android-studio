// Injected at build time by vite.config.ts `define` from package.json.
// Importing the manifest itself shipped the whole package.json (scripts,
// dependency versions) in the authenticated shell chunk.
declare const __APP_VERSION__: string;
export const APP_VERSION: string = __APP_VERSION__;
