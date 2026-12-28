import { type Correction, FULL, type Level, pointsOf } from "./career";

/** The points of a plan on a scale of 100: what the reviewer took off in red, and how many it takes to pass. */
export default function Score({ corrections, level }: { corrections: readonly Correction[]; level: Level }) {
  const points = pointsOf(corrections);
  let left = FULL;
  const taken = corrections.map(({ cost }) => {
    const width = Math.min(cost, left);
    left -= width;
    return { from: left, width };
  });
  return (
    <div className="score">
      <p>
        <strong>{points}</strong> {points === 1 ? "point" : "points"}
      </p>
      <div className="score-scale" role="img" aria-label={`${points} of ${FULL} points. ${level.name} takes ${level.pass} to pass.`}>
        <span className="score-kept" style={{ width: `${points}%` }} />
        {taken.map(({ from, width }, i) => (
          <span key={i} className="score-taken" style={{ left: `${from}%`, width: `${width}%`, animationDelay: `${0.7 + i * 0.12}s` }} />
        ))}
        <span className={points >= level.pass ? "score-pass passed" : "score-pass"} style={{ right: `${FULL - level.pass}%` }}>
          {level.pass} to pass
        </span>
      </div>
    </div>
  );
}
