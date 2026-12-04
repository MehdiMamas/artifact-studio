import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  stories: ["../src/generated/*.stories.tsx"],
  // The generated side-by-side walls (one html per page).
  staticDirs: ["../src/generated/wall"],
};
export default config;
