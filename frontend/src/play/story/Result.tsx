import type { ReactNode } from "react";
import { formatLength, useUnits } from "../../viewer/units";
import type { LevelId, Outcome } from "../career/career";
import JobSheet, { usePlanSize } from "../career/JobSheet";
import Settled from "../career/Settled";
import Stakes from "../career/Stakes";
import type { Work } from "../career/work";
import type { Floor } from "../floor";
import PlanMap from "../PlanMap";
import type { Track } from "../track";
import type { Run } from "./run";

interface Props {
  work: Work;
  run: Run;
  /** What came of it, once it is done. */
  outcome: Outcome | null;
  floor: Floor | null;
  track: Track | null;
  touch: boolean;
  compact: boolean;
  headset: ReactNode;
  onStart(level?: LevelId): void;
  onAgain(): void;
}

/** The job's sheet: in pencil before the walk, in ink, corrected and stamped after it. */
export default function Result({ work, run, outcome, floor, track, touch, compact, headset, onStart, onAgain }: Props) {
  const units = useUnits();
  const brief = run.moment === "brief";
  const size = usePlanSize(compact, brief);
  const plan = floor && track && (
    <PlanMap
      key={brief ? "pencil" : "ink"}
      floor={floor}
      track={track}
      {...size}
      finished={!brief}
      label={brief ? "The plan, in pencil" : "The plan, inked in where you walked, with your way through it"}
    />
  );
  return (
    <JobSheet title={work.title} plan={plan} stamp={run.stamp}>
      {brief ? (
        <>
          <p>{run.job.brief}</p>
          <p>Ines drew the plan. You walk it, and then you decide: approve it or send it back.</p>
          {!touch && <p className="muted">WASD or the arrow keys walk, the mouse looks around, E opens doors. Esc gives you the mouse back.</p>}
          <Stakes work={work} go="Start walking" waiting={floor ? null : "Putting up the walls…"} headset={headset} onStart={onStart} />
        </>
      ) : (
        <>
          <p className="job-ending">{run.ending}</p>
          {track && floor && (
            <p className="muted">
              You walked {formatLength(track.meters, units)} through {rooms(floor, track)} in {minutes(track.seconds)}.
            </p>
          )}
          {outcome && <Settled work={work} corrections={run.corrections} outcome={outcome} again={{ label: "Walk it again", onClick: onAgain }} />}
        </>
      )}
    </JobSheet>
  );
}

function rooms(floor: Floor, track: Track): string {
  const count = floor.rooms.filter((room) => track.entered.has(room.id)).length;
  return count === 1 ? "one room" : `${count} rooms`;
}

function minutes(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} seconds`;
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}
