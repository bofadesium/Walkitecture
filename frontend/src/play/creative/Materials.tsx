import { useState } from "react";
import type { Look } from "../../viewer/engine";
import { type Finishes, FLOORS, PATTERNS, ROOFS, WALLS } from "../../viewer/finishes";
import Choice from "../../viewer/Choice";
import { SURROUNDINGS } from "../../viewer/surroundings";
import { formatLength, type Units } from "../../viewer/units";

const HEIGHT = { min: 2.2, max: 5, step: 0.05 }; // m

interface Props {
  look: Look;
  ceiling: number;
  units: Units;
  onLook(look: Look): void;
  onCeiling(meters: number): void;
}

/** What the walls, floors and roof are made of, how high the rooms are, and what is around the plan. */
export default function Materials({ look, ceiling, units, onLook, onCeiling }: Props) {
  const { finishes } = look;
  const change = (part: Partial<Finishes>) => onLook({ ...look, finishes: { ...finishes, ...part } });
  return (
    // After a choice the keys go to the plan again.
    <div className="materials" onChange={(event) => event.target instanceof HTMLSelectElement && event.target.blur()}>
      <Choice label="Walls" options={WALLS} value={finishes.walls ?? "plaster"} onPick={(walls) => change({ walls })} />
      <Choice label="Wall pattern" options={PATTERNS} value={finishes.pattern ?? "none"} onPick={(pattern) => change({ pattern })} />
      <Choice label="Floor" options={FLOORS} value={finishes.floor ?? "planks"} onPick={(floor) => change({ floor })} />
      <Choice label="Roof" options={ROOFS} value={finishes.roof ?? "gabled"} onPick={(roof) => change({ roof })} />
      <Choice label="Surroundings" options={SURROUNDINGS} value={look.surroundings} onPick={(surroundings) => onLook({ ...look, surroundings })} />
      <RoomHeight key={ceiling} from={ceiling} units={units} onChange={onCeiling} />
    </div>
  );
}

/** Raises the walls when the slider is let go of, not on every step of it. */
function RoomHeight({ from, units, onChange }: { from: number; units: Units; onChange(meters: number): void }) {
  const [height, setHeight] = useState(from);
  const done = () => height !== from && onChange(height);
  return (
    <label className="room-height">
      Room height <output>{formatLength(height, units)}</output>
      <input type="range" {...HEIGHT} value={height} onChange={(event) => setHeight(Number(event.target.value))} onPointerUp={done} onKeyUp={done} />
    </label>
  );
}
