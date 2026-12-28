import type { ReactNode } from "react";
import Choice from "./Choice";
import { type Finishes, FLOORS, PATTERNS, ROOFS, WALLS } from "./finishes";
import { SURROUNDINGS } from "./surroundings";

interface Props {
  finishes: Partial<Finishes>;
  surroundings: string;
  onFinish(change: Partial<Finishes>): void;
  onSurroundings(id: string): void;
  /** What else there is to choose on this page. */
  children?: ReactNode;
}

/** What the walls, floors and roof are made of, and what is around the plan. */
export default function Materials({ finishes, surroundings, onFinish, onSurroundings, children }: Props) {
  return (
    // After a choice the keys go to the plan again.
    <div className="settings" onChange={(event) => event.target instanceof HTMLSelectElement && event.target.blur()}>
      <Choice label="Walls" options={WALLS} value={finishes.walls ?? "plaster"} onPick={(walls) => onFinish({ walls })} />
      <Choice label="Wall pattern" options={PATTERNS} value={finishes.pattern ?? "none"} onPick={(pattern) => onFinish({ pattern })} />
      <Choice label="Floor" options={FLOORS} value={finishes.floor ?? "planks"} onPick={(floor) => onFinish({ floor })} />
      <Choice label="Roof" options={ROOFS} value={finishes.roof ?? "gabled"} onPick={(roof) => onFinish({ roof })} />
      <Choice label="Surroundings" options={SURROUNDINGS} value={surroundings} onPick={onSurroundings} />
      {children}
    </div>
  );
}
