import type { ReactNode } from "react";
import { ON_ITS_SIDE, useMediaQuery } from "../../viewer/useMediaQuery";
import "./career.css";
import type { Stamp as Kind } from "./career";
import Stamp from "./Stamp";

interface Props {
  title: string;
  /** The plan it is about. */
  plan: ReactNode;
  stamp?: Kind | null;
  /** What there is to say, and where to go from here. */
  children: ReactNode;
}

/** The most that a plan may take on a sheet (px); play.css gives its column the same width. */
export function usePlanSize(compact: boolean, brief: boolean): { width: number; height: number } {
  const onItsSide = useMediaQuery(ON_ITS_SIDE);
  if (compact && onItsSide) return { width: window.innerWidth * 0.32, height: 190 };
  if (compact) return { width: 300, height: brief ? 100 : 190 };
  const width = Math.min(500, window.innerWidth * 0.42 - 42);
  return { width, height: width * 0.76 };
}

/** The sheet of a job, over the view: before it begins and when it is done. */
export default function JobSheet({ title, plan, stamp, children }: Props) {
  return (
    <div className="job-sheet-back">
      <article className="job-sheet" aria-labelledby="job-title">
        <div className="job-plan">
          {plan ?? <p className="muted">Unrolling the plan…</p>}
          {stamp && <Stamp kind={stamp} date={new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} />}
        </div>
        <div className="job-text">
          <h1 id="job-title">{title}</h1>
          {children}
        </div>
      </article>
    </div>
  );
}
