import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The voice bubble is a second small page, built beside the panel.
  build: { rolldownOptions: { input: { index: resolve(import.meta.dirname, "index.html"), bubble: resolve(import.meta.dirname, "bubble.html") } } },
  server: { proxy: { "/api": "http://127.0.0.1:47411" } },
  test: { environment: "jsdom" },
});
