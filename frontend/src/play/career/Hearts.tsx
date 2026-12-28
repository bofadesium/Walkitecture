const APART = 24;

/** Lives: hearts in ink, and the lost ones crossed out by the reviewer. */
export default function Hearts({ lives, of }: { lives: number; of: number }) {
  return (
    <svg className="hearts" viewBox={`-1 0 ${of * APART - 2} 20`} role="img" aria-label={`${lives} of ${of} lives`}>
      {Array.from({ length: of }, (_, i) => (
        <g key={i} className={i < lives ? "heart" : "heart lost"} transform={`translate(${i * APART} 0)`}>
          <path d="M10 18C4.4 13.6 1 10.2 1 6.4C1 3.6 3.1 1.6 5.6 1.6C7.5 1.6 9.1 2.6 10 4.3C10.9 2.6 12.5 1.6 14.4 1.6C16.9 1.6 19 3.6 19 6.4C19 10.2 15.6 13.6 10 18Z" />
          {i >= lives && <path className="heart-out" d="M0 17.5L20 2.5" pathLength="1" />}
        </g>
      ))}
    </svg>
  );
}
