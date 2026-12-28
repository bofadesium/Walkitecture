import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import type { Mode } from "../pages";
import "./career.css";
import { dollars, payOf } from "./pay";
import Stamp from "./Stamp";
import { useCareer } from "./store";
import { WORK } from "./work";

/** The paid work in a mode: what each job pays, or its stamp once it has. */
export default function Jobs({ mode, onClick }: { mode: Mode; onClick?(event: MouseEvent<HTMLAnchorElement>): void }) {
  const career = useCareer();
  return (
    <ul className="jobs">
      {WORK.filter((work) => work.mode === mode).map(({ id, title, role, to }) => {
        const paid = career?.paid[id];
        return (
          <li key={id}>
            <Link to={to} onClick={onClick}>
              {title}
            </Link>
            {paid ? <Stamp kind={paid.stamp} small /> : <span className="job-pay">{dollars(payOf(role))}</span>}
          </li>
        );
      })}
    </ul>
  );
}
