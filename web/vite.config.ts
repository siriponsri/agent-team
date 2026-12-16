import { defineConfig } from "vite";
export default defineConfig({
  build: {
    rolldownOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          warning.message.includes("use client") &&
          warning.id?.includes("lucide-react")
        )
          return;
        warn(warning);
      },
    },
  },
});
