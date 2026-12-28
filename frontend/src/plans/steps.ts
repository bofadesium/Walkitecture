/**
 * What happens to an uploaded plan, in order, and the backend's steps in each (STAGES in app/services/pipeline.py). Furniture
 * is found before the walls in a picture and after them in a CAD drawing, so both belong to one step here.
 */
const STEPS: readonly { label: string; stages: readonly string[] }[] = [
  { label: "Opening the file", stages: ["queued", "converting"] },
  { label: "Finding walls, doors, rooms and furniture", stages: ["reading", "classifying", "rebuilding", "furniture"] },
  { label: "Checking that everything fits", stages: ["checking"] },
  { label: "Comparing it with your drawing, room by room", stages: ["rendering", "reviewing", "fixing"] },
  { label: "Building it in 3D", stages: ["saving"] },
];

export const STEP_LABELS = STEPS.map(({ label }) => label);

/** Which of the steps one of the backend's belongs to. Without one, it has just begun. */
export function stepOf(stage: string | null | undefined): number {
  return Math.max(0, STEPS.findIndex(({ stages }) => stages.includes(stage ?? "")));
}
