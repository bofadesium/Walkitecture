/**
 * PICO OS 6 spatial web apps (WebSpatial).
 *
 * PICO OS 6's Web App Runtime has the WebSpatial runtime built in. When the site is opened as a web app
 * (PICO Browser: "Run as a standalone app", or `pico-cli url launch --manifest-url …/app.webmanifest`), the
 * elements marked `enable-xr` (see ViewerPage's HUD) leave the flat page and float in front of it as their own
 * spatial panels. In any other browser they are ordinary HTML, so the desktop site is unchanged.
 *
 * Detection follows the WebSpatial docs (https://webspatial.dev/docs/api/react-sdk/dom-api/userAgent): the
 * runtime puts `WebSpatial/<version>` in the user agent, and PICO's Web App Runtime adds `PicoWebApp/<version>`.
 */
export interface SpatialRuntime {
  /** A WebSpatial runtime is present: `enable-xr` elements become spatial panels. */
  spatial: boolean;
  /** PICO OS 6 Web App Runtime (the site runs as an installed or standalone PICO web app). */
  picoWebApp: boolean;
  /** Version of the WebSpatial runtime, when present. */
  version: string | null;
}

export function detectSpatialRuntime(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent): SpatialRuntime {
  const webSpatial = /WebSpatial\/(\S+)/.exec(userAgent);
  const picoWebApp = /PicoWebApp\/(\S+)/.test(userAgent);
  return { spatial: !!webSpatial || picoWebApp, picoWebApp, version: webSpatial?.[1] ?? null };
}

/**
 * Tags `<html>` so CSS can drop the page background in a spatial runtime: the 3D view then sits on PICO's glass
 * window material and the HUD panel floats in front of it.
 */
export function markSpatialRuntime(runtime = detectSpatialRuntime()): SpatialRuntime {
  const root = document.documentElement;
  root.classList.toggle("is-spatial", runtime.spatial);
  root.classList.toggle("is-pico-web-app", runtime.picoWebApp);
  return runtime;
}
