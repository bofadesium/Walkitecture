import { useEffect, useState } from "react";
import Slider from "../../Slider";
import { keyOf } from "../../viewer/typing";
import { formatLength, type Units } from "../../viewer/units";

const FOOT = 0.3048;
const WIDTH = 560; // of the drawing; it is stretched to the sheet's width
const EDGE = 14;

interface Props {
  from: number;
  to: number;
  units: Units;
  onAnswer(meters: number): void;
}

/** A scale ruler to set a length on. */
export default function Ruler({ from, to, units, onAnswer }: Props) {
  const [value, setValue] = useState((from + to) / 2);
  const metric = units === "metric";
  const tick = metric ? 0.5 : FOOT;
  const x = (meters: number) => EDGE + ((meters - from) / (to - from)) * (WIDTH - 2 * EDGE);
  const ticks: { at: number; label: string | null }[] = [];
  for (let i = Math.ceil(from / tick - 1e-6); i * tick <= to + 1e-6; i++) {
    const label = metric ? (i % 2 ? null : String(i / 2)) : i % 5 ? null : `${i}′`;
    ticks.push({ at: i * tick, label });
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (keyOf(event) !== "Enter" || (event.target as HTMLElement).closest("button, a")) return;
      event.preventDefault();
      onAnswer(value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [value, onAnswer]);
  return (
    <div className="ruler">
      <div className="ruler-scale">
        <svg viewBox={`0 0 ${WIDTH} 54`} aria-hidden>
          <path d={ticks.map(({ at, label }) => `M${x(at)} 0V${label ? 18 : 10}`).join("")} />
          {ticks.map(({ at, label }) => label && (
            <text key={at} x={x(at)} y={34}>
              {label}
            </text>
          ))}
        </svg>
        <Slider
          min={from}
          max={to}
          step={metric ? 0.05 : FOOT / 12}
          value={value}
          onChange={setValue}
          aria-label="Your guess"
          aria-valuetext={formatLength(value, units)}
        />
      </div>
      <button type="button" className="primary" onClick={() => onAnswer(value)}>
        I say {formatLength(value, units)}
      </button>
    </div>
  );
}
