import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  stories: ["../src/generated/*.stories.tsx"],
  // The generated side-by-side walls (one html per page). BLUEPRINT_CANVAS: a dir of ready-made frames (and what they load), served at /canvas.
  staticDirs: ["../src/generated/wall", ...(process.env.BLUEPRINT_CANVAS ? [{ from: process.env.BLUEPRINT_CANVAS, to: "/canvas" }] : [])],
};
export default config;
