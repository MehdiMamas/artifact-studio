import { defineConfig } from "@playwright/test";

// Tests run against the two static builds (dist/play, dist/wall): the same bytes that get published.
// --bypass-lock: vite refuses a second preview for the same project, and these are two (play and wall).
const serve = (dir: string, port: number) => ({
  command: `npx vite preview --outDir ${dir} --host 127.0.0.1 --port ${port} --strictPort --bypass-lock`,
  url: `http://127.0.0.1:${port}/`,
  reuseExistingServer: false,
});
export default defineConfig({
  testDir: "src/generated",
  testMatch: "*.spec.ts",
  outputDir: "test-results",
  reporter: [["list"]],
  use: { viewport: { width: 390, height: 844 } },
  webServer: [serve("dist/play", 4273), serve("dist/wall", 4274)],
});
