import { useEffect, useState } from "react";
import type { Viewer } from "./engine";
import { clampHeight, formatHeight, HEIGHT_PRESETS, MAX_HEIGHT, MIN_HEIGHT, presetLabel, presetOf } from "./height";
import RoomSizeList from "./RoomSizeList";
import type { RoomSize } from "./roomSizes";
import { setUnits, type Units } from "./units";

const UNITS: readonly { id: Units; label: string }[] = [
  { id: "metric", label: "Meters" },
  { id: "imperial", label: "Feet" },
];

/** Meters or feet, how tall the walker is, and how large every room is. */
export default function Sizes({ viewer, rooms, units }: { viewer: Viewer; rooms: RoomSize[]; units: Units }) {
  const [height, setHeight] = useState(viewer.personHeight);
  /** The slider shows: for a height of their own, or when they have just asked for one. */
  const [own, setOwn] = useState(height !== null && !presetOf(height));
  useEffect(() => {
    // The headset has a key for it too, which goes through the presets.
    viewer.onHeightChange = (now) => {
      setHeight(now);
      if (now === null) setOwn(false);
    };
    return () => void (viewer.onHeightChange = null);
  }, [viewer]);
  const choice = own || (height !== null && !presetOf(height)) ? "own" : (presetOf(height)?.id ?? "default");
  const pick = (id: string) => {
    setOwn(id === "own");
    viewer.setPersonHeight(id === "own" ? clampHeight(height ?? 1.7) : (HEIGHT_PRESETS.find((preset) => preset.id === id)?.height ?? null));
  };
  return (
    <div className="settings">
      <div className="setting" role="radiogroup" aria-label="Units">
        <span>Units</span>
        <span className="units">
          {UNITS.map(({ id, label }) => (
            <label key={id} className="tick">
              <input type="radio" name="units" value={id} checked={units === id} onChange={() => setUnits(id)} /> {label}
            </label>
          ))}
        </span>
      </div>
      <label className="setting">
        Your height
        <select
          value={choice}
          onChange={(event) => {
            pick(event.target.value);
            event.target.blur(); // the keys go to the plan again
          }}
          aria-label="Walker height"
        >
          {HEIGHT_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {presetLabel(preset, units)}
            </option>
          ))}
          <option value="own">Another height</option>
        </select>
        {choice === "own" && height !== null && (
          <span className="slider">
            <input
              type="range"
              min={MIN_HEIGHT}
              max={MAX_HEIGHT}
              step={0.01}
              value={height}
              onChange={(event) => viewer.setPersonHeight(clampHeight(Number(event.target.value)))}
              aria-label="Another height"
            />
            <output>{formatHeight(height, units)}</output>
          </span>
        )}
      </label>
      {rooms.length > 0 && <RoomSizeList rooms={rooms} units={units} />}
    </div>
  );
}
