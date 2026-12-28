import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * A page asks for all its scripts at once, and a free Cloudflare tunnel refuses whatever comes in while 200 requests are on their
 * way, those of all visitors together. One script that is refused leaves the page without its content. On localhost none of this
 * shows, so the build counts.
 */
const MOST_SCRIPTS = 40;

function countScripts(): Plugin {
  return {
    name: "count-scripts",
    generateBundle(_options, bundle) {
      const needed = (file: string, found = new Set<string>()) => {
        const chunk = bundle[file];
        if (chunk?.type !== "chunk" || found.has(file)) return found;
        found.add(file);
        for (const next of chunk.imports) needed(next, found);
        return found;
      };
      for (const file of Object.keys(bundle)) {
        const count = needed(file).size;
        if (count > MOST_SCRIPTS) this.error(`${file} needs ${count} scripts at once, more than ${MOST_SCRIPTS}. Put some of them into one file: codeSplitting in vite.config.ts.`);
      }
    },
  };
}

// Dev: `npm run dev` on the host, backend from `docker compose up` on :8000.
// Prod: the built `dist/` is served by FastAPI from the same origin, so no proxy is needed.
export default defineConfig({
  // WebSpatial's JSX runtime turns `enable-xr` elements into spatial panels on PICO OS 6 (see src/spatial/).
  plugins: [react({ jsxImportSource: "@webspatial/react-sdk" }), countScripts()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Every page uses this one. Without a file of its own it would end up in Babylon.js, and the front page would load that.
            { name: "preload", test: /vite[\\/]preload-helper/ },
            // Babylon.js comes in 270 pieces, most of them a few lines of shader code, and a 3D page needs nearly all.
            { name: "babylon", test: /[\\/]node_modules[\\/]@babylonjs[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    // Fixtures are imported from ../contracts (see src/viewer/fixtures.ts).
    fs: { allow: [".."] },
    proxy: {
      "/api": { target: process.env.VITE_API_TARGET ?? "http://localhost:8000", changeOrigin: true },
    },
  },
});
