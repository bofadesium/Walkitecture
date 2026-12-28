import { Link } from "react-router-dom";
import type { PlanDetail } from "../api/schema";
import SiteHeader from "../brand/SiteHeader";
import { SAMPLE } from "../viewer/fixtures";
import { planName } from "./names";
import "./plans.css";
import { STEP_LABELS, stepOf } from "./steps";

/** Shown while a plan is processed in the background (status "processing") or after it failed. */
export default function Processing({ plan, onRetry, retrying }: { plan: PlanDetail; onRetry(): void; retrying: boolean }) {
  const current = stepOf(plan.stage);
  return (
    <div className="site">
      <SiteHeader />
      {plan.status === "processing" ? (
        <main className="processing">
          <h1>Building “{planName(plan.filename)}”</h1>
          <p className="muted">This usually takes one to four minutes. You can leave this page and come back.</p>
          <ol className="stages" aria-live="polite">
            {STEP_LABELS.map((label, step) => (
              <li key={label} className={step < current ? "done" : step === current ? "active" : undefined} aria-current={step === current ? "step" : undefined}>
                {label}
              </li>
            ))}
          </ol>
          <p>
            Meanwhile, you can <a href={`/viewer?fixture=${SAMPLE}`}>walk a sample office</a>.
          </p>
        </main>
      ) : (
        <main className="processing">
          <h1>“{planName(plan.filename)}” couldn't be built</h1>
          <p className="error" role="alert">
            {plan.error ?? "Something went wrong while reading the file."}
          </p>
          <div className="row">
            <button type="button" className="primary" disabled={retrying} onClick={onRetry}>
              {retrying ? "Starting…" : "Try again"}
            </button>
            <Link className="button" to="/plans">
              Choose another file
            </Link>
          </div>
        </main>
      )}
    </div>
  );
}
