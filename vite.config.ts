import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const moduleId = id.replace(/\\/g, "/");
          if (moduleId.includes("/node_modules/@supabase/")) return "supabase";
          if (/\/node_modules\/(framer-motion|motion-dom|motion-utils)\//.test(moduleId)) return "motion";
        },
      },
    },
  },
  server: {
    proxy: {
      "/api/audio": "http://127.0.0.1:8001",
      "/audio": "http://127.0.0.1:8001",
    },
  },
});
