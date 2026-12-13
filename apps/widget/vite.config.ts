import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import fs from "node:fs";
import path from "node:path";

/**
 * The messenger app that runs inside the iframe (`/widget/frame.html`).
 * Served by the API server from apps/widget/dist under the `/widget/` prefix.
 * The loader (`dist/widget.js`) is built separately by vite.loader.config.ts.
 */
export default defineConfig({
  base: "/widget/",
  plugins: [
    preact(),
    {
      // Ship the demo host page (`/widget/test.html`) in dev (`vite build --watch`) only.
      name: "nookling-test-page",
      generateBundle() {
        if (!this.meta.watchMode) return;
        this.emitFile({ type: "asset", fileName: "test.html", source: fs.readFileSync(path.resolve(import.meta.dirname, "test.html"), "utf8") });
      },
    },
  ],
  build: {
    outDir: "dist",
    // The watch build (`pnpm dev`) must leave the separately built loader (`widget.js`) in place.
    emptyOutDir: !process.argv.includes("--watch"),
    target: "es2020",
    rollupOptions: { input: path.resolve(import.meta.dirname, "frame.html") },
  },
});
