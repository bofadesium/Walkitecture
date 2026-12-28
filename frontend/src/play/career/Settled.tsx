import { Link } from "react-router-dom";
import { inUnits, useUnits } from "../../viewer/units";
import { ToModes } from "../PlayTools";
import { type Correction, earned, isOn, type LevelId, levelOf, type Outcome } from "./career";
import Hearts from "./Hearts";
import Levels from "./Levels";
import Paycheck from "./Paycheck";
import { dollars } from "./pay";
import Score from "./Score";
import { startCareer, useCareer } from "./store";
import { nextUnpaid, type Work, WORK } from "./work";

interface Props {
  work: Work;
  corrections: readonly Correction[];
  outcome: Outcome;
  /** Another go at the same job. */
  again: { label: string; onClick(): void };
}

/** The end of a finished job: its points and corrections, the pay or the lost life, and where to go from here. */
export default function Settled({ work, corrections, outcome, again }: Props) {
  const units = useUnits();
  const career = useCareer();
  if (!career) return null;
  const level = levelOf(career.level);
  const next = nextUnpaid(career, WORK, work);
  const over = !isOn(career);
  const failed = outcome.kind === "failed";
  const startOver = (id: LevelId) => {
    startCareer(id);
    again.onClick();
  };
  const goOn = next ? (
    <Link key="next" className={failed ? "button" : "button play-go"} to={next.to}>
      Next: {next.title}
    </Link>
  ) : (
    <Link key="next" className={failed ? "button" : "button play-go"} to="/play/creative">
      Draw a plan of your own
    </Link>
  );
  const retry = (
    <button key="again" type="button" className={failed ? "play-go" : undefined} onClick={again.onClick}>
      {again.label}
    </button>
  );
  return (
    <>
      <Score corrections={corrections} level={level} />
      {corrections.length ? (
        <ul className="corrections" aria-label="Corrections">
          {corrections.map(({ text, cost }) => (
            <li key={text}>
              <span className="correction-cost">−{cost}</span> {inUnits(text, units)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="no-corrections">Not a single correction.</p>
      )}
      {outcome.kind === "paid" && <Paycheck work={work} amount={outcome.dollars} />}
      {outcome.kind === "paid" && !next && (
        <p>
          That was the last plan on the desk. You earned {dollars(earned(career))} with {career.lives === 1 ? "one life" : `${career.lives} lives`} left.
        </p>
      )}
      {outcome.kind === "practice" && <p>You were paid for this one before, so nothing was at stake.</p>}
      {failed && (
        <div className="life-lost" role="status">
          <Hearts lives={career.lives} of={level.lives} />
          <p>
            {over
              ? `That was your last life. This career ends with ${dollars(earned(career))}. Pick a level to start a new one.`
              : `You lost a life. ${career.lives === 1 ? "One is" : `${career.lives} are`} left.`}
          </p>
        </div>
      )}
      {over ? (
        <>
          <Levels onPick={startOver} />
          <div className="row">
            <ToModes>All modes</ToModes>
          </div>
        </>
      ) : (
        <div className="row">
          {failed ? [retry, goOn] : [goOn, retry]}
          <ToModes>All modes</ToModes>
        </div>
      )}
    </>
  );
}
