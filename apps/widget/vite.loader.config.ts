import { defineConfig } from "vite";
import path from "node:path";

/** The tiny host-page loader: one framework-free IIFE at dist/widget.js. */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2018",
    minify: true,
    lib: {
      entry: path.resolve(import.meta.dirname, "src/loader/index.ts"),
      name: "NooklingLoader",
      formats: ["iife"],
      fileName: () => "widget.js",
    },
  },
});
