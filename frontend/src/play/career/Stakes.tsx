import type { ReactNode } from "react";
import { ToModes } from "../PlayTools";
import { earned, isOn, type LevelId, levelOf } from "./career";
import Hearts from "./Hearts";
import Levels from "./Levels";
import { dollars, payOf, someone } from "./pay";
import { useCareer } from "./store";
import type { Work } from "./work";

interface Props {
  work: Work;
  /** What starting it is called. */
  go: string;
  /** What it still waits for. */
  waiting?: string | null;
  /** The buttons to enter a headset. */
  headset?: ReactNode;
  /** `level`: for the career that begins with this job. */
  onStart(level?: LevelId): void;
}

/** The end of a job's brief: what it pays, what is at stake, and the way in. Without a career, that is a level. */
export default function Stakes({ work, go, waiting, headset, onStart }: Props) {
  const career = useCareer();
  const on = isOn(career);
  const paid = career?.paid[work.id];
  return (
    <>
      {on && paid ? (
        <p>You passed this one with {paid.points} points and were paid for it, so nothing is at stake this time.</p>
      ) : (
        <p>
          <strong className="money">{dollars(payOf(work.role))}</strong> if you pass: a month of {someone(work.role)}'s starting salary.{" "}
          {on && `On ${levelOf(career.level).name.toLowerCase()} that takes ${levelOf(career.level).pass} of 100 points. With fewer, you lose a life.`}
        </p>
      )}
      {on ? (
        !paid && (
          <p className="stakes-lives">
            <Hearts lives={career.lives} of={levelOf(career.level).lives} /> {career.lives === 1 ? "Your last life" : `${career.lives} lives left`}
          </p>
        )
      ) : (
        <div className="stakes-level">
          <p>
            {career && `Your last career ended with ${dollars(earned(career))}. `}
            Pick a level to start. End up below its points, and you lose a life.
          </p>
          <Levels disabled={!!waiting} onPick={onStart} />
        </div>
      )}
      <div className="row">
        {on ? (
          <button type="button" className="primary" disabled={!!waiting} onClick={() => onStart()}>
            {waiting ?? go}
          </button>
        ) : (
          waiting && <span className="muted">{waiting}</span>
        )}
        {headset}
        <ToModes>Back</ToModes>
      </div>
    </>
  );
}
