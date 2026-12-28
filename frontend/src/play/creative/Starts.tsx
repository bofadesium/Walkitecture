import { useEffect, useState } from "react";
import Jobs from "../career/Jobs";
import { type Plan, sceneOf } from "../plans/build";
import { type Start, STARTS } from "../plans/starts";
import { Floor } from "../floor";
import PlanMap from "../PlanMap";

const PAPER = 1.4; // m that a map adds around its plan
/** Pixels per meter: all plans are drawn at one scale, so that one sees how large they are. Two rows of them fit most
 * windows: 22 m of plans, and 500 px of everything else. */
const SCALE = { most: 22, least: 11, narrow: 15 };
const TWO_ROWS = { meters: 22, rest: 500 };

interface Props {
  compact: boolean;
  onPick(start: Start, plan: Plan): void;
  /** Back to the plan there already is. */
  onBack?: () => void;
}

/** The plans to begin from, side by side at one scale. */
export default function Starts({ compact, onPick, onBack }: Props) {
  const [drawn, setDrawn] = useState<Record<string, { plan: Plan; floor: Floor }>>({});
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    for (const { id, load } of STARTS) {
      load().then(
        (plan) => alive && setDrawn((others) => ({ ...others, [id]: { plan, floor: new Floor(sceneOf(plan)) } })),
        () => alive && setFailed(true),
      );
    }
    return () => void (alive = false);
  }, []);
  const scale = compact ? SCALE.narrow : Math.min(SCALE.most, Math.max(SCALE.least, (window.innerHeight - TWO_ROWS.rest) / TWO_ROWS.meters));
  return (
    <div className="job-sheet-back">
      <section className="starts" aria-labelledby="starts-title">
        <h1 id="starts-title">What do you want to build on?</h1>
        <p>All drawn at one scale. You can change or undo anything, and your plan stays in this browser.</p>
        {failed && <p className="error">Some of the plans didn't load. Check your connection and open this page again.</p>}
        <div className="starts-plans">
          {STARTS.map((start) => {
            const ready = drawn[start.id];
            const { x0, x1, z0, z1 } = ready?.floor.bounds ?? { x0: 0, x1: 8, z0: 0, z1: 6 };
            const [width, height] = [(x1 - x0 + PAPER) * scale, (z1 - z0 + PAPER) * scale];
            return (
              <button key={start.id} type="button" className="start" disabled={!ready} onClick={() => ready && onPick(start, ready.plan)}>
                {ready ? <PlanMap floor={ready.floor} width={width} height={height} label="" /> : <span className="start-blank" style={{ width, height }} />}
                <strong>{start.name}</strong>
                <span>{start.about}</span>
              </button>
            );
          })}
        </div>
        <h2>Or draw for a client who pays</h2>
        <Jobs mode="creative" />
        {onBack && (
          <p>
            <button type="button" onClick={onBack}>
              Back to my plan
            </button>
          </p>
        )}
      </section>
    </div>
  );
}
