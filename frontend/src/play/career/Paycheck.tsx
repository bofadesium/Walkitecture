import { dollars, someone } from "./pay";
import type { Work } from "./work";

/** What a job that passed earned. */
export default function Paycheck({ work, amount }: { work: Work; amount: number }) {
  return (
    <div className="paycheck" role="status">
      <p className="paycheck-to">
        Pay to you
        <strong>{dollars(amount)}</strong>
      </p>
      <p>One month of {someone(work.role)}'s starting salary</p>
      <p className="paycheck-for">
        For “{work.title}”
        <svg viewBox="0 0 96 34" role="img" aria-label="Signed by Ines">
          <path d="M9 5C8 13 6 21 3 28M1 6C6 4 12 4 16 5M-1 29C4 27 9 27 13 28M20 28C21 23 23 18 25 15C24 20 23 24 22 28C25 22 29 16 33 15C36 15 32 23 32 26C32 29 36 27 39 23C42 19 47 14 49 16C51 19 44 23 40 22C39 27 45 29 51 25C56 22 60 17 63 15C61 19 66 22 65 25C64 29 58 29 56 27C64 27 76 23 95 19" />
        </svg>
      </p>
    </div>
  );
}
