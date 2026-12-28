import { type LevelId, LEVELS } from "./career";
import Hearts from "./Hearts";

interface Props {
  disabled?: boolean;
  /** Begins a career on this level. */
  onPick(level: LevelId): void;
}

/** The three levels, side by side: how good a plan has to be, and how often it may fail. */
export default function Levels({ disabled = false, onPick }: Props) {
  return (
    <div className="levels" role="group" aria-label="Level">
      {LEVELS.map(({ id, name, pass, lives }) => (
        <button key={id} type="button" className="level" disabled={disabled} onClick={() => onPick(id)}>
          <strong>{name}</strong>
          <span>{pass} to pass</span>
          <Hearts lives={lives} of={lives} />
        </button>
      ))}
    </div>
  );
}
