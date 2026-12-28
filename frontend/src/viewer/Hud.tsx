import { type ReactNode, type Ref, useState } from "react";
import { NorthIcon } from "../brand/Icons";
import type { Viewer } from "./engine";
import Materials from "./Materials";
import type { RoomSize } from "./roomSizes";
import Sizes from "./Sizes";
import type { Units } from "./units";
import type { ViewControls } from "./ViewerPage";
import { type Guide, KEYS, STICKS } from "./xrGuide";

/** What the panel can open, one at a time. */
export type Drawer = "materials" | "sizes";
const DRAWERS: readonly { id: Drawer; label: string }[] = [
  { id: "materials", label: "Materials" },
  { id: "sizes", label: "Sizes" },
];

interface Props {
  ref: Ref<HTMLDivElement>;
  viewer: Viewer;
  view: ViewControls;
  /** The way out, before the title. */
  back?: ReactNode;
  title: string;
  /** Buttons and a line of the page's own. */
  tools?: ReactNode;
  extra?: ReactNode;
  rooms: RoomSize[];
  units: Units;
  open: Drawer | null;
  onOpen(drawer: Drawer | null): void;
  error: string | null;
}

/** The viewer's own panel: which plan this is, how to look at it, what it is made of and how large it is. */
export default function Hud({ ref, viewer, view, back, title, tools, extra, rooms, units, open, onOpen, error }: Props) {
  const above = view.mode === "top-down";
  return (
    // enable-xr: on PICO OS 6 (WebSpatial) the panel floats in front of the 3D view as its own sheet of glass.
    <section className="hud" ref={ref} aria-label="View" enable-xr>
      <div className="hud-title">
        {back}
        <h1>{title}</h1>
      </div>
      <div className="row">
        <button type="button" className={view.headset ? undefined : "primary"} onClick={view.toggleMode}>
          {above ? "Walk through it" : "From above"}
          {!view.touch && <kbd>T</kbd>}
        </button>
        {tools}
        {DRAWERS.map(({ id, label }) => (
          <button key={id} type="button" aria-expanded={open === id} onClick={() => onOpen(open === id ? null : id)}>
            {label}
          </button>
        ))}
        {view.askew && (
          <button type="button" onClick={view.straighten}>
            <NorthIcon /> Straighten
          </button>
        )}
      </div>
      {view.headset && <div className="row hud-headset">{view.headset}</div>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {open === "materials" && <OwnMaterials viewer={viewer} above={above} />}
      {open === "sizes" && <Sizes viewer={viewer} rooms={rooms} units={units} />}
      {!open && view.headset && !view.xr && !view.compact && <HeadsetHelp />}
      {!open && !view.compact && extra}
    </section>
  );
}

/** The person's own choices: remembered for every plan. */
function OwnMaterials({ viewer, above }: { viewer: Viewer; above: boolean }) {
  const [finishes, setFinishes] = useState(viewer.finishes);
  const [surroundings, setSurroundings] = useState(viewer.surroundings.id);
  const change = (part: Partial<typeof finishes>) => {
    viewer.setFinishes(part);
    setFinishes(viewer.finishes);
  };
  return (
    <Materials
      finishes={finishes}
      surroundings={surroundings}
      onFinish={change}
      onSurroundings={(id) => {
        viewer.setSurroundings(id);
        setSurroundings(id);
      }}
    >
      {above && (
        <label className="tick">
          <input type="checkbox" checked={finishes.roofFromAbove} onChange={(event) => change({ roofFromAbove: event.target.checked })} /> Show the roof from above
        </label>
      )}
    </Materials>
  );
}

/** What the controllers do in the headset, and the keys for the PICO Emulator. */
function HeadsetHelp() {
  const list = (controls: Guide) => (
    <dl>
      {controls.map(([control, does]) => (
        <div key={control}>
          <dt>{control}</dt>
          <dd>{does}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <details className="hud-help">
      <summary>Controls in the headset</summary>
      {list(STICKS)}
      <p>With a keyboard, as in the PICO Emulator:</p>
      {list(KEYS)}
    </details>
  );
}
