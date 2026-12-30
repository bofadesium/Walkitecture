import { type ChangeEvent, type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { errorMessage } from "../api/client";
import * as endpoints from "../api/endpoints";
import type { PlanSummary } from "../api/schema";
import SiteHeader from "../brand/SiteHeader";
import { TOUCH, useMediaQuery } from "../viewer/useMediaQuery";
import { planName } from "./names";
import PlanCard from "./PlanCard";
import "./plans.css";

const MAX_MB = 25;

/** `/plans`: a person's own plans, and where new ones come in. */
export default function PlanListPage() {
  const touch = useMediaQuery(TOUCH);
  const navigate = useNavigate();
  const [plans, setPlans] = useState<PlanSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  /** Why the list may be out of date: gone as soon as it loads again. */
  const [stale, setStale] = useState<string | null>(null);

  const refresh = useCallback(() => {
    endpoints.listPlans().then(
      (list) => {
        setPlans(list);
        setStale(null);
      },
      (e) => setStale(errorMessage(e)),
    );
  }, []);
  useEffect(refresh, [refresh]);
  // Plans being processed in the background: refresh until they are done. Also when the list didn't come.
  const processing = !!stale || (plans?.some((p) => p.status === "processing") ?? false);
  useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [processing, refresh]);

  const upload = async (file: File) => {
    setError(null);
    if (!/\.(dwg|dxf|pdf|png|jpe?g|webp)$/i.test(file.name)) {
      setError("Please choose a DWG or DXF drawing, a PDF, or a picture of a floor plan (PNG, JPG, WebP).");
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`That file is larger than ${MAX_MB} MB.`);
      return;
    }
    setBusy(`Uploading ${file.name}…`);
    try {
      // The drawing is processed in the background; its page shows the progress.
      const plan = await endpoints.uploadPlan(file);
      navigate(`/plans/${plan.id}`);
    } catch (e) {
      setError(errorMessage(e));
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void upload(file);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void upload(file);
  };

  const addSample = async () => {
    setError(null);
    setBusy("Opening the sample apartment…");
    try {
      const result = await endpoints.createDemoPlan();
      navigate(`/plans/${result.plan.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (plan: PlanSummary) => {
    if (!window.confirm(`Delete "${planName(plan.filename)}"? This can't be undone.`)) return;
    try {
      await endpoints.deletePlan(plan.id);
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const retry = async (plan: PlanSummary) => {
    try {
      await endpoints.processPlan(plan.id);
      navigate(`/plans/${plan.id}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="site">
      <SiteHeader own>
        <Link className="button ghost" to="/play">
          Play
        </Link>
      </SiteHeader>
      <main className="plans">
        <h1>Your plans</h1>
        <section
          className="plan-upload"
          data-over={dragging || undefined}
          aria-labelledby="upload-title"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <div>
            <h2 id="upload-title">Upload a floor plan</h2>
            <p className="muted">
              A CAD drawing (DWG or DXF), a PDF or a photo of the plan.{!touch && " Drop it here or choose a file."} In a few minutes you can walk through
              it.
            </p>
          </div>
          <div className="row">
            <button type="button" className="primary" disabled={!!busy} onClick={() => fileInput.current?.click()}>
              Choose a file
            </button>
            <button type="button" disabled={!!busy} onClick={addSample}>
              Open a sample apartment
            </button>
            <input ref={fileInput} type="file" accept=".dwg,.dxf,.pdf,.png,.jpg,.jpeg,.webp" hidden onChange={onPick} />
          </div>
          {busy && <p role="status">{busy}</p>}
          {(error ?? stale) && (
            <p className="error" role="alert">
              {error ?? stale}
            </p>
          )}
        </section>

        {plans === null && !stale && <p className="muted">Loading your plans…</p>}
        {plans?.length === 0 && <p className="muted">Nothing here yet. The plans you upload will show up here.</p>}
        {!!plans?.length && (
          <ul className="plan-list">
            {plans.map((plan) => (
              <PlanCard key={plan.id} plan={plan} onDelete={() => void remove(plan)} onRetry={() => void retry(plan)} />
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
