/** The pages of the three modes. Babylon.js is large: they load when someone goes there. */
export const PAGES = {
  story: () => import("./story/StoryPage"),
  creative: () => import("./creative/CreativePage"),
  demo: () => import("./demo/DemoPage"),
};

export type Mode = keyof typeof PAGES;
