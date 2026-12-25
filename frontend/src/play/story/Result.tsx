import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { formatLength, inUnits, useUnits } from "../../viewer/units";
import type { Floor } from "../floor";
import PlanMap from "../PlanMap";
import type { Track } from "../track";
import { type Job, JOBS } from "./jobs";
import { nextJob, useProgress } from "./progress";
import type { Run } from "./run";
import Stamp from "./Stamp";

interface Props {
  job: Job;
  run: Run;
  floor: Floor | null;
  track: Track | null;
  touch: boolean;
  compact: boolean;
  headset: ReactNode;
  onStart(): void;
  onAgain(): void;
}

/** The job's sheet: in pencil before the walk, in ink, corrected and stamped after it. */
export default function Result({ job, run, floor, track, touch, compact, headset, onStart, onAgain }: Props) {
  const units = useUnits();
  const progress = useProgress();
  const next = nextJob(progress, job);
  const brief = run.moment === "brief";
  const size = compact ? { width: 300, height: 190 } : { width: 500, height: 380 };
  return (
    <div className="job-sheet-back">
      <article className="job-sheet" aria-labelledby="job-title">
        <div className="job-plan">
          {floor && track ? (
            <PlanMap
              key={brief ? "pencil" : "ink"}
              floor={floor}
              track={track}
              {...size}
              finished={!brief}
              label={brief ? "The plan, in pencil" : "The plan, inked in where you walked, with your way through it"}
            />
          ) : (
            <p className="muted">Unrolling the plan…</p>
          )}
          {run.stamp && <Stamp kind={run.stamp} date={new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} />}
        </div>
        <div className="job-text">
          <h1 id="job-title">{job.title}</h1>
          {brief ? (
            <>
              <p>{job.brief}</p>
              <p>Ines drew the plan. You walk it before anybody builds it, and at the end you decide: approve it or send it back.</p>
              <p className="muted">
                {touch
                  ? "Drag up to walk and sideways to turn. Two fingers look up and down."
                  : "WASD or the arrow keys walk, the mouse looks around, E opens doors. Esc gives you the mouse back."}
              </p>
              <div className="row">
                <button type="button" className="play-go" disabled={!floor} onClick={onStart}>
                  {floor ? "Start walking" : "Putting up the walls…"}
                </button>
                {headset}
                <Link className="button" to="/play">
                  Back
                </Link>
              </div>
            </>
          ) : (
            <>
              <p className="job-ending">{run.ending}</p>
              {run.corrections.length ? (
                <div className="job-corrections">
                  <h2>{run.corrections.length === 1 ? "One correction" : `${run.corrections.length} corrections`}</h2>
                  <ul>
                    {run.corrections.map((text) => (
                      <li key={text}>{inUnits(text, units)}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="job-perfect">Not a single correction.</p>
              )}
              {track && floor && (
                <p className="muted">
                  You walked {formatLength(track.meters, units)} through {rooms(floor, track)} in {minutes(track.seconds)}.
                </p>
              )}
              {!next && <p>{JOBS.every(({ id }) => progress[id]) && "That was the last plan on the desk. Want to draw the next one yourself?"}</p>}
              <div className="row">
                {next ? (
                  <Link className="button play-go" to={`/play/story/${next.id}`}>
                    Next: {next.title}
                  </Link>
                ) : (
                  <Link className="button play-go" to="/play/creative">
                    Open creative mode
                  </Link>
                )}
                <button type="button" onClick={onAgain}>
                  Walk it again
                </button>
                <Link className="button" to="/play">
                  All modes
                </Link>
              </div>
            </>
          )}
        </div>
      </article>
    </div>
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
