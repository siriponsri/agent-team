import {defineConfig} from "vite";
import {resolve} from "node:path";
export default defineConfig({
  publicDir:false,
  build:{outDir:"live-dist",rolldownOptions:{input:resolve(import.meta.dirname,"live.html")}},
});
