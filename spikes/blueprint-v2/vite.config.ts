import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
// base "./" so the built folder works under any path (a Studio app is served under one).
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "es2022", rollupOptions: { input: { index: "index.html", real: "real.html" } } },
});
