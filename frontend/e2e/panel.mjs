// What the browser tests do with the viewer's own panel (src/viewer/Hud.tsx).

/** Opens "Materials" or "Sizes", if it isn't open yet: the menus are in there. */
export async function openDrawer(page, name) {
  const button = await page.waitForSelector(`::-p-xpath(//section[contains(@class, "hud")]//button[normalize-space(.)="${name}"])`, { timeout: 15000 });
  if ((await button.evaluate((b) => b.getAttribute("aria-expanded"))) !== "true") await button.evaluate((b) => b.click());
  await page.waitForSelector(".hud .settings select", { timeout: 5000 });
}
