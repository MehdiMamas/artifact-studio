/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The viewer lives in src/web; the server serves dist/web.
export default defineConfig({
  root: "src/web",
  plugins: [react()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  test: { root: ".", include: ["test/**/*.test.ts"], testTimeout: 30_000 }, // vitest would otherwise use src/web as its root
  server: { proxy: { "/api": "http://127.0.0.1:7420", "/img": "http://127.0.0.1:7420" } },
});
