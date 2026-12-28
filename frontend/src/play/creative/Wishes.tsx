import { inUnits, useUnits } from "../../viewer/units";
import { FULL, type Level } from "../career/career";
import Standing from "../career/Standing";
import type { Finding } from "./check";
import type { Client } from "./clients";

interface Props {
  client: Client;
  level: Level;
  /** What the last check found. */
  findings: Finding[] | null;
  onHandIn(): void;
  /** Back to the plan as the client gave it. */
  onReset(): void;
}

/** What a client asks for, next to the plan: what leaving it out costs, and what the last check said. */
export default function Wishes({ client, level, findings, onHandIn, onReset }: Props) {
  const units = useUnits();
  return (
    <section className="wishes" aria-labelledby="wishes-title">
      <h1 id="wishes-title">{client.title}</h1>
      <Standing />
      <p>
        You start with {FULL} points and need {level.pass}. What's missing costs some:
      </p>
      <ul>
        {client.wishes.map(({ text, points }, i) => {
          const correction = findings?.[i].correction;
          const granted = findings && !correction;
          return (
            <li key={text} className={correction ? "missing" : undefined}>
              <span>
                {inUnits(text, units)}
                {correction && <em>{inUnits(correction.text, units)}</em>}
              </span>
              {granted ? (
                <svg className="wish-tick" viewBox="0 0 16 14" role="img" aria-label="Done">
                  <path d="M1 8L6 13L15 1" />
                </svg>
              ) : (
                <span className="wish-points">−{correction?.cost ?? points}</span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="row">
        <button type="button" className="play-go" onClick={onHandIn}>
          Hand it in
        </button>
        <button type="button" onClick={onReset}>
          Reset the plan
        </button>
      </div>
    </section>
  );
}
