import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  stories: ["../src/generated/*.stories.tsx"],
  // public: mockServiceWorker.js. wall: the generated side-by-side grid (wall.html).
  staticDirs: ["../public", "../wall"],
};
export default config;
