import { Link } from "react-router-dom";
import type { PlanSummary } from "../api/schema";
import { planKind, planName } from "./names";
import PlanThumb from "./PlanThumb";
import { STEP_LABELS, stepOf } from "./steps";

interface Props {
  plan: PlanSummary;
  onDelete(): void;
  /** Reads the file once more, after that failed. */
  onRetry(): void;
}

/** One of the person's plans: its drawing, and the way in. What is in the way of that stands in the drawing's place. */
export default function PlanCard({ plan, onDelete, onRetry }: Props) {
  const name = planName(plan.filename);
  const added = new Date(plan.createdAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const processing = plan.status === "processing";
  const ready = plan.status === "parsed" && plan.hasModel;
  return (
    <li className="plan">
      {ready ? (
        <PlanThumb id={plan.id} />
      ) : processing ? (
        <p className="plan-thumb">{STEP_LABELS[stepOf(plan.stage)]}…</p>
      ) : (
        <p className="plan-thumb error">{plan.error ?? "This file hasn't been read yet."}</p>
      )}
      <h2 className="plan-name">{name}</h2>
      <p className="muted">
        {planKind(plan.filename)}, added {added}
      </p>
      <div className="row">
        {ready || processing ? (
          <Link className="button plan-go" to={`/plans/${plan.id}`} aria-label={`${ready ? "Walk through" : "See how far"} ${name}${ready ? "" : " is"}`}>
            {ready ? "Walk through it" : "See how far it is"}
          </Link>
        ) : (
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        )}
        <button type="button" className="quiet" onClick={onDelete} aria-label={`Delete ${name}`}>
          Delete
        </button>
      </div>
    </li>
  );
}
