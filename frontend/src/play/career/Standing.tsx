import { dollars } from "./pay";
import { earned, levelOf } from "./career";
import Hearts from "./Hearts";
import { useCareer } from "./store";

/** Lives and money, while someone is at work. */
export default function Standing() {
  const career = useCareer();
  if (!career) return null;
  return (
    <p className="standing">
      <Hearts lives={career.lives} of={levelOf(career.level).lives} />
      <span>
        <span className="unseen">Earned: </span>
        {dollars(earned(career))}
      </span>
    </p>
  );
}
