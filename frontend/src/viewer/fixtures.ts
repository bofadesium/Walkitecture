import type { SceneResponse, StartView } from "./types";

// contracts/fixtures/*.scene.json — GET /api/plans/{id}/scene responses exported by
// backend/scripts/export_fixtures.py. Lazy: each fixture is its own chunk, fetched on demand.
const modules = import.meta.glob<SceneResponse>("../../../contracts/fixtures/*.scene.json", { import: "default" });

const byName = new Map(
  Object.entries(modules).map(([path, load]) => [path.split("/").pop()!.replace(/\.scene\.json$/, ""), load]),
);

/** The plan that anyone may look at. */
export const SAMPLE = "call-center-offices";

/**
 * Hand-picked first views. The backend starts in the roomiest room, which in the sample office is an empty one;
 * the public sample opens in the waiting area instead, looking past its chairs to the reception desk and window.
 */
export const START_VIEWS: Record<string, StartView> = {
  [SAMPLE]: { from: [2.3, 7.9], lookAt: [1.7, 2] },
};

export const FIXTURE_NAMES = [...byName.keys()].sort();

/** What the samples are called on the page. */
const TITLES: Record<string, string> = {
  [SAMPLE]: "Sample office",
  "apartments-140202": "Sample house",
  "demo-apartment": "Sample apartment",
  "floor-plan-darkmode": "Sample house, from a picture",
};

export const titleOf = (name: string) => TITLES[name] ?? name;

export async function loadFixture(name: string): Promise<SceneResponse> {
  const load = byName.get(name);
  if (!load) throw new Error(`Unknown fixture "${name}". Available: ${FIXTURE_NAMES.join(", ") || "none"}`);
  return load();
}
