import { useState } from "react";
import type { Look } from "../../viewer/engine";
import Fields from "../../viewer/Materials";
import { formatLength, type Units } from "../../viewer/units";

const HEIGHT = { min: 2.2, max: 5, step: 0.05 }; // m

interface Props {
  look: Look;
  ceiling: number;
  units: Units;
  onLook(look: Look): void;
  onCeiling(meters: number): void;
}

/** What this plan is made of, and how high its rooms are. */
export default function Materials({ look, ceiling, units, onLook, onCeiling }: Props) {
  return (
    <div className="materials">
      <Fields
        finishes={look.finishes}
        surroundings={look.surroundings}
        onFinish={(part) => onLook({ ...look, finishes: { ...look.finishes, ...part } })}
        onSurroundings={(surroundings) => onLook({ ...look, surroundings })}
      >
        <RoomHeight key={ceiling} from={ceiling} units={units} onChange={onCeiling} />
      </Fields>
    </div>
  );
}

/** Raises the walls when the slider is let go of, not on every step of it. */
function RoomHeight({ from, units, onChange }: { from: number; units: Units; onChange(meters: number): void }) {
  const [height, setHeight] = useState(from);
  const done = () => height !== from && onChange(height);
  return (
    <label className="setting">
      Room height <output>{formatLength(height, units)}</output>
      <input type="range" {...HEIGHT} value={height} onChange={(event) => setHeight(Number(event.target.value))} onPointerUp={done} onKeyUp={done} />
    </label>
  );
}
