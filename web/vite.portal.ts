import { defineConfig } from "vite";
import { resolve } from "node:path";
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "portal-dist",
    rolldownOptions: { input: resolve(import.meta.dirname, "portal.html") },
  },
});
