import { useEffect, useId, useMemo, useRef, useSyncExternalStore } from "react";
import { type Floor, mapPath, type PlanLines, toMap } from "./floor";
import type { Track } from "./track";

interface Props {
  floor: Floor;
  /** Where the person walks: the rooms they have been in turn from pencil to ink. Without one, all of it is ink. */
  track?: Track;
  /** The largest size it may take (CSS px). */
  width: number;
  height: number;
  /** A room to go to: marked. */
  goal?: string | null;
  /** Shows the walked line from the start (the map on a finished job); otherwise it grows as they walk. */
  finished?: boolean;
  /** Writes the rooms' names on it (default: yes). */
  names?: boolean;
  /** What it shows, for people who don't see it. */
  label: string;
}

export const MARGIN = 0.7; // m of paper around the building
const NAME = 11.5; // px
const LETTER = 0.48; // of the type size: an average letter's width
const ROW = 1.15; // of the type size: from one row of a name to the next
const BLEED = 0.55; // m: ink reaches this far around a room, so that its walls get it too
const ROOM_DELAY = 0.16; // s between rooms when a finished map inks itself in

/** The plan from above, small: pencil lines that turn to ink wherever someone has walked, their way, and where they are. */
export default function PlanMap({ floor, track, width, height, goal = null, finished = false, names: named = true, label }: Props) {
  const id = useId();
  const box = paper(floor);
  const scale = Math.min(width / box.w, height / box.h);
  const view = `${box.x} ${box.y} ${box.w} ${box.h}`;
  const size = { width: Math.round(box.w * scale), height: Math.round(box.h * scale) };
  const area = { x: box.x, y: box.y, width: box.w, height: box.h };
  const reach = Math.hypot(box.w, box.h);

  useSyncExternalStore(track?.subscribe ?? nothing, () => track?.entered.size ?? 0);
  const walked = track ? [...track.entered] : [];

  const drawing = useMemo(() => <Drawing lines={floor} px={1 / scale} />, [floor, scale]);
  const names = useMemo(
    () =>
      (named ? floor.rooms : []).map((room) => {
        const { spot, space } = floor.clearing(room);
        return { id: room.id, at: toMap(spot), rows: space && room.length ? fit(room.name, space.x * scale, space.z * scale) : [] };
      }),
    [floor, scale, named],
  );

  const line = useRef<SVGPathElement>(null);
  const walker = useRef<SVGGElement>(null);
  useEffect(() => {
    if (!track) return;
    const draw = () => {
      line.current?.setAttribute("d", track.lines.map((points) => mapPath(points)).join("") || "M0 0");
      const at = track.at;
      walker.current?.setAttribute("visibility", at ? "visible" : "hidden");
      if (!at) return;
      // Off the paper, the dot waits at its edge.
      const edge = MARGIN / 3;
      const x = Math.min(Math.max(at.x, box.x + edge), box.x + box.w - edge);
      const y = Math.min(Math.max(-at.z, box.y + edge), box.y + box.h - edge);
      walker.current?.setAttribute("transform", `translate(${x} ${y}) scale(${1 / scale}) rotate(${(at.yaw * 180) / Math.PI})`);
    };
    draw();
    return track.subscribe(draw);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `box` follows from `floor`
  }, [track, floor, scale]);

  return (
    <div className="plan-map" style={size} role="img" aria-label={label}>
      <svg viewBox={view} {...size} aria-hidden>
        {track && (
          <defs>
            {walked.map(([space]) => (
              <mask key={space} id={`${id}-${space}`} maskUnits="userSpaceOnUse" {...area}>
                <path d={floor.shape(space)} fill="#fff" stroke="#fff" strokeWidth={BLEED} />
              </mask>
            ))}
            <mask id={`${id}-ink`} maskUnits="userSpaceOnUse" {...area}>
              {walked.map(([space, spot], i) => {
                const [cx, cy] = toMap(spot);
                return (
                  <g key={space} mask={`url(#${id}-${space})`}>
                    <circle className="pm-spread" cx={cx} cy={cy} r={reach} fill="#fff" style={finished ? { animationDelay: `${0.3 + i * ROOM_DELAY}s` } : undefined} />
                  </g>
                );
              })}
            </mask>
          </defs>
        )}
        {track && <g className="pm-pencil">{drawing}</g>}
        <g mask={track ? `url(#${id}-ink)` : undefined}>
          <rect {...area} className="pm-floor" />
          <g className="pm-ink">{drawing}</g>
        </g>
        {goal && <path className="pm-goal" d={floor.shape(goal)} />}
        {names.map(({ id: room, at: [x, y], rows }) => (
          <text
            key={room}
            className={`pm-name${track && !track.entered.has(room) ? " unseen" : ""}${room === goal ? " goal" : ""}`}
            fontSize={NAME / scale}
          >
            {rows.map((row, i) => (
              <tspan key={i} x={x} y={y + ((i - (rows.length - 1) / 2) * ROW + 0.35) * (NAME / scale)}>
                {row}
              </tspan>
            ))}
          </text>
        ))}
      </svg>
      {track && (
        <svg viewBox={view} {...size} aria-hidden>
          <path ref={line} className="pm-line" />
          {!finished && (
            <g ref={walker} visibility="hidden">
              <path d="M0 0L-15 -30A34 34 0 0 1 15 -30Z" className="walker-view" />
              <circle r="5" className="walker-dot" />
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

const nothing = () => () => {};

/** The building with some paper around it, in the map's coordinates. */
export function paper({ bounds: { x0, x1, z0, z1 } }: PlanLines) {
  return { x: x0 - MARGIN, y: -z1 - MARGIN, w: x1 - x0 + 2 * MARGIN, h: z1 - z0 + 2 * MARGIN };
}

/** Walls, doors, windows and furniture. `px`: one CSS pixel in meters. */
export function Drawing({ lines, px }: { lines: PlanLines; px: number }) {
  return (
    <>
      <path className="pm-wall" d={lines.walls.map((ring) => mapPath(ring, true)).join("")} strokeWidth={px * 0.6} />
      <g className="pm-thin" strokeWidth={px}>
        {lines.furniture.map(({ id, symbol, at: [x, y], degrees }) => (
          <path key={id} d={symbol.hole + symbol.lines} transform={`translate(${x} ${y}) rotate(${degrees})`} opacity={0.6} />
        ))}
        {lines.openings.map(({ id, type, strip, leaf }) => {
          if (type === "window") {
            const [dx, dz] = [(Math.cos(strip.angle) * strip.length) / 2, (Math.sin(strip.angle) * strip.length) / 2];
            const [nx, nz] = [(-Math.sin(strip.angle) * strip.thickness) / 2, (Math.cos(strip.angle) * strip.thickness) / 2];
            const across = [1, 0, -1].map((side) =>
              mapPath([[strip.x - dx + nx * side, strip.z - dz + nz * side], [strip.x + dx + nx * side, strip.z + dz + nz * side]]),
            );
            return <path key={id} d={across.join("")} />;
          }
          if (!leaf) return null;
          const [cx, cy] = toMap(leaf.closed);
          const r = Math.hypot(leaf.open[0] - leaf.hinge[0], leaf.open[1] - leaf.hinge[1]);
          return <path key={id} d={`${mapPath([leaf.hinge, leaf.open])}A${r} ${r} 0 0 ${leaf.clockwise ? 0 : 1} ${cx} ${cy}`} />;
        })}
      </g>
    </>
  );
}

/** A name in one or two rows that fit in a space (px), or nothing when it doesn't. */
function fit(name: string, width: number, height: number): string[] {
  const wide = (text: string) => text.length * NAME * LETTER;
  if (height < NAME) return [];
  if (wide(name) <= width) return [name];
  if (height < NAME * (1 + ROW)) return [];
  const words = name.split(" ");
  let best: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const rows = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const widest = (candidate: string[]) => Math.max(...candidate.map(wide));
    if (widest(rows) <= width && (!best.length || widest(rows) < widest(best))) best = rows;
  }
  return best;
}
