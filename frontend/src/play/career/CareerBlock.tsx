import { useState } from "react";
import { earned, isOn, type LevelId, levelOf } from "./career";
import "./career.css";
import Hearts from "./Hearts";
import Levels from "./Levels";
import { dollars } from "./pay";
import { startCareer, useCareer } from "./store";
import { WORK } from "./work";

/** How the career is going, as the title block of a drawing; before one, and after it is over, the levels to begin on. */
export default function CareerBlock() {
  const career = useCareer();
  const [restarting, setRestarting] = useState(false);
  const pick = (level: LevelId) => {
    startCareer(level);
    setRestarting(false);
  };
  const on = isOn(career);
  const level = career && levelOf(career.level);
  return (
    <section className="career" aria-label="Your career">
      {career && level && (
        <dl className="career-block">
          <div>
            <dt>Level</dt>
            <dd>{level.name}</dd>
          </div>
          <div>
            <dt>Lives</dt>
            <dd>
              <Hearts lives={career.lives} of={level.lives} />
            </dd>
          </div>
          <div>
            <dt>Plans passed</dt>
            <dd>
              {Object.keys(career.paid).length} of {WORK.length}
            </dd>
          </div>
          <div>
            <dt>Earned</dt>
            <dd>{dollars(earned(career))}</dd>
          </div>
        </dl>
      )}
      {(!on || restarting) && (
        <>
          <p>
            {restarting
              ? "Pick a level to start over, with all lives and no money."
              : career
                ? "That was your last life. Pick a level to start a new career."
                : "A plan can get 100 points. With enough of them you are paid, with too few you lose a life. Pick a level:"}
          </p>
          <Levels onPick={pick} />
        </>
      )}
      {on && (
        <button type="button" className="link" onClick={() => setRestarting(!restarting)}>
          {restarting ? "Go on with this career" : "Start over"}
        </button>
      )}
    </section>
  );
}
