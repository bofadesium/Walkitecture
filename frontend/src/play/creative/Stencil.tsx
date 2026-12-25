import { useId } from "react";
import { HOLES, type Library, PIECES, type SheetId, SHEETS } from "../plans/catalogue";
import { holeSymbol, pieceSymbol, type Symbol } from "../plans/symbols";
import type { Units } from "../../viewer/units";
import "../plastic.css";

/** At 1:100, a meter of the plan is a centimeter of the template: this many CSS pixels. */
const METER = 96 / 2.54;
const FOOT = METER * 0.3048;
const EDGE = 3; // px of light around a cut-out

interface Props {
  sheet: SheetId;
  onSheet(sheet: SheetId): void;
  library: Library;
  units: Units;
  /** The symbol that is held. */
  picked: string | null;
  onPick(symbol: string): void;
  onDrag(symbol: string, event: React.PointerEvent): void;
  /** Shows which number key picks which symbol. */
  keys: boolean;
}

interface Cut {
  id: string;
  name: string;
  symbol: Symbol;
  /** The part of the drawing it takes up, in meters. */
  box: { x: number; y: number; w: number; h: number };
}

/** What a sheet of the template has cut out, in order. */
export function cutsOf(sheet: SheetId): readonly { id: string; name: string }[] {
  return sheet === "building" ? [{ id: "wall", name: "Wall" }, ...HOLES] : PIECES.filter((piece) => piece.sheet === sheet);
}

function cut({ id, name }: { id: string; name: string }, library: Library): Cut | null {
  const piece = library.get(id);
  if (piece) {
    const [w, h] = piece.footprint;
    return { id, name, symbol: pieceSymbol(id, w, h), box: { x: -w / 2, y: -h / 2, w, h } };
  }
  if (id !== "wall" && !HOLES.some((hole) => hole.id === id)) return null;
  const symbol = holeSymbol(id);
  const { width: w, height: h } = symbol;
  return { id, name, symbol, box: { x: -w / 2, y: id === "door" ? -h : -h / 2, w, h } };
}

/**
 * What there is to build with, as an architect's drawing template: a sheet of green plastic with the plan symbols cut
 * out of it, all at one true scale.
 */
export default function Stencil({ sheet, onSheet, library, units, picked, onPick, onDrag, keys }: Props) {
  const id = useId();
  const cuts = cutsOf(sheet).flatMap((one) => cut(one, library) ?? []);
  return (
    <section className="stencil plastic" aria-label="Template">
      <Ruler units={units} />
      <div className="stencil-tabs" role="tablist" aria-label="Sheets">
        {SHEETS.map(({ id: one, label }) => (
          <button key={one} type="button" role="tab" id={`${id}-${one}`} aria-selected={one === sheet} aria-controls={`${id}-cuts`} onClick={() => onSheet(one)}>
            {label}
          </button>
        ))}
        <span className="stencil-scale">1:100</span>
      </div>
      <div className="stencil-cuts" role="tabpanel" id={`${id}-cuts`} aria-labelledby={`${id}-${sheet}`}>
        {cuts.map(({ id: one, name, symbol, box }, i) => {
          const pad = EDGE / METER;
          return (
            <button
              key={one}
              type="button"
              className="cut"
              data-symbol={one}
              aria-pressed={picked === one}
              onClick={(event) => {
                onPick(one);
                event.currentTarget.blur(); // R, Delete and the digits go to the plan
              }}
              onPointerDown={(event) => onDrag(one, event)}
            >
              <svg
                viewBox={`${box.x - pad} ${box.y - pad} ${box.w + 2 * pad} ${box.h + 2 * pad}`}
                width={(box.w + 2 * pad) * METER}
                height={(box.h + 2 * pad) * METER}
                aria-hidden
              >
                <path className="cut-edge" d={symbol.hole} transform={`translate(${1 / METER} ${1.2 / METER})`} />
                <path className="cut-hole" d={symbol.hole} />
                <path className="cut-lines" d={symbol.lines} />
              </svg>
              <span>
                {keys && i < 9 && <kbd>{i + 1}</kbd>}
                {name}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Ticks along the template's edge, a true ruler at its scale. */
function Ruler({ units }: { units: Units }) {
  const id = useId();
  const [long, count] = units === "metric" ? [METER, 10] : [FOOT * 5, 5];
  const each = long / count;
  return (
    <svg className="stencil-ruler" height="11" width="100%" aria-hidden>
      <defs>
        <pattern id={id} width={long} height="11" patternUnits="userSpaceOnUse">
          <path d={Array.from({ length: count }, (_, i) => `M${(i * each + 0.5).toFixed(2)} 0v${i === 0 ? 11 : i * 2 === count ? 8 : 5}`).join("")} />
        </pattern>
      </defs>
      <rect width="100%" height="11" fill={`url(#${id})`} />
    </svg>
  );
}
