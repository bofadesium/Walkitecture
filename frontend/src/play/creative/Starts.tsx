import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { dollars, payOf, ROLES } from "../career/pay";
import Stamp from "../career/Stamp";
import { useCareer } from "../career/store";
import { workById } from "../career/work";
import { Floor } from "../floor";
import PlanMap, { MARGIN } from "../PlanMap";
import { type Plan, sceneOf } from "../plans/build";
import { type Start, STARTS } from "../plans/starts";
import { CLIENTS } from "./clients";

/** Side by side, all plans are drawn at one scale, so that one sees how large they are: so many meters of plans in a row,
 * between these widths of the window (px). */
const ROW = { meters: 68, taken: 205, most: 1120 };
/** In a list on a phone, each one fills its place (px). */
const PLACE = { width: 112, height: 68 };

interface Props {
  compact: boolean;
  onPick(start: Start, plan: Plan): void;
  /** Back to the plan there already is. */
  onBack?: () => void;
}

/** What to draw on: a plan to begin from, or a client who pays. */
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
  const scale = (Math.min(window.innerWidth, ROW.most) - ROW.taken) / ROW.meters;
  const sizeOf = ({ x0, x1, z0, z1 }: Floor["bounds"]) =>
    compact ? PLACE : { width: (x1 - x0 + 2 * MARGIN) * scale, height: (z1 - z0 + 2 * MARGIN) * scale };
  return (
    <div className="job-sheet-back">
      <section className="starts" aria-labelledby="starts-title">
        <h1 id="starts-title">What do you want to build on?</h1>
        <p>You can change everything, and undo everything. Your plan stays in this browser.</p>
        {failed && <p className="error">Some of the plans didn't load. Check your connection and open this page again.</p>}
        <div className="starts-plans">
          {STARTS.map((start) => {
            const ready = drawn[start.id];
            return (
              <button key={start.id} type="button" className="start" disabled={!ready} onClick={() => ready && onPick(start, ready.plan)}>
                <span className="start-drawing">{ready && <PlanMap floor={ready.floor} {...sizeOf(ready.floor.bounds)} names={false} label="" />}</span>
                <strong>{start.name}</strong>
                <span className="start-about">{start.about}</span>
              </button>
            );
          })}
        </div>
        <h2>Or draw for a client who pays</h2>
        <Clients />
        {onBack && (
          <p className="starts-back">
            <button type="button" onClick={onBack}>
              Back to my plan
            </button>
          </p>
        )}
      </section>
    </div>
  );
}

/** The clients: what they want, whose work it is, and what it pays or how it went. */
function Clients() {
  const career = useCareer();
  return (
    <ul className="clients">
      {CLIENTS.map(({ id, title, asks }) => {
        const { role, to } = workById(id);
        const paid = career?.paid[id];
        return (
          <li key={id}>
            <Link to={to}>
              <strong>{title}</strong>
              <span>{asks}</span>
              <span>{ROLES[role].name}</span>
              {paid ? <Stamp kind={paid.stamp} small /> : <span className="client-pay">{dollars(payOf(role))}</span>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
