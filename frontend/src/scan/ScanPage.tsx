import { type ChangeEvent, type DragEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as endpoints from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import SiteHeader from "../brand/SiteHeader";
import { usePageTitle } from "../pageTitle";
import { drawPlan, planFile } from "./drawPlan";
import { type Cloud, type FloorPlan, floorPlan } from "./floorPlan";
import "../plans/plans.css";
import "./scan.css";

// Babylon.js is large: the 3D view loads once there is a scan to show.
const SplatView = lazy(() => import("./SplatView"));

const ACCEPT = ".ply,.splat,.glb,.gltf,.obj";

/** How to record a home, from the phone to the file that goes in below. */
const STEPS = [
  {
    title: "Record it",
    body: "Walk through each room slowly with the free RealityScan app on your phone. Keep the lights on, go around each room along the walls, and keep the floor and the walls in view. Each picture should overlap the one before it.",
  },
  {
    title: "Line the pictures up",
    body: "For the best result, a Gaussian splat: open the pictures in RealityScan on a Windows PC, align them, and export the cameras in COLMAP format. RealityScan is free for anyone earning under $1 million a year, and it needs an NVIDIA graphics card.",
  },
  {
    title: "Make the splat",
    body: "Open the COLMAP folder in a splat trainer such as Brush or LichtFeld Studio, which are free, or Postshot. When it is done, export the splat as a PLY file.",
  },
  {
    title: "Bring it here",
    body: "Drop the PLY file below. No PC? The RealityScan app also makes a 3D model on its own: export it (OBJ on iPhone, GLB on Android) and drop that instead.",
  },
];

/** `/scan`: a scanned home made into a floor plan and a 3D model, and from there into a building to walk. */
export default function ScanPage() {
  usePageTitle("Scan your home");
  const { user } = useAuth();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [cloud, setCloud] = useState<{ points: Cloud; kind: "splat" | "mesh" } | null>(null);
  const [roomHeight, setRoomHeight] = useState(2.5);
  const [flip, setFlip] = useState(false);
  const [view, setView] = useState<"around" | "above">("around");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const planCanvas = useRef<HTMLCanvasElement>(null);

  const result = useMemo((): { plan: FloorPlan | null; problem: string | null } => {
    if (!cloud) return { plan: null, problem: null };
    try {
      return { plan: floorPlan(cloud.points, { roomHeight, flip }), problem: null };
    } catch (e) {
      return { plan: null, problem: e instanceof Error ? e.message : "No floor plan could be made from this scan." };
    }
  }, [cloud, roomHeight, flip]);
  const { plan } = result;

  useEffect(() => {
    if (plan && planCanvas.current) drawPlan(planCanvas.current, plan);
  }, [plan]);

  const choose = (picked: File | undefined) => {
    if (!picked) return;
    setError(null);
    if (!new RegExp(`(${ACCEPT.split(",").join("|").replace(/\./g, "\\.")})$`, "i").test(picked.name)) {
      setError("Please choose a Gaussian splat (PLY or SPLAT) or a scanned model (GLB, glTF or OBJ).");
      return;
    }
    setCloud(null);
    setFlip(false);
    setOpen(false);
    setFile(picked);
  };
  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    choose(event.target.files?.[0]);
    event.target.value = "";
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files?.[0]);
  };

  const baseName = file?.name.replace(/\.[^.]+$/, "") ?? "scan";
  const download = async () => {
    if (!plan) return;
    const png = await planFile(plan, `${baseName}-floor-plan.png`);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(png);
    link.download = png.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  const walk = async () => {
    if (!plan) return;
    setError(null);
    setBusy("Sending the floor plan…");
    try {
      const made = await endpoints.uploadPlan(await planFile(plan, `${baseName}-floor-plan.png`));
      navigate(`/plans/${made.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The floor plan could not be sent.");
    } finally {
      setBusy(null);
    }
  };

  const cutAt = open && plan ? roomHeight * 0.85 : null;

  return (
    <div className="site scan">
      <SiteHeader>
        <Link className="button ghost nav-play" to="/play">
          Play
        </Link>
      </SiteHeader>

      <main>
        <section className="scan-intro">
          <h1>Scan your home</h1>
          <p className="lede">
            Record your house with your phone, and get a floor plan and a 3D model of it. Then walk through it like any other plan, or change it
            before you change the real thing.
          </p>
        </section>

        <section className="scan-steps" aria-labelledby="scan-steps-title">
          <h2 id="scan-steps-title">How to record your house</h2>
          <ol>
            {STEPS.map(({ title, body }) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section
          className="plan-upload scan-drop"
          data-over={dragging || undefined}
          aria-labelledby="scan-drop-title"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <div>
            <h2 id="scan-drop-title">Open your scan</h2>
            <p className="muted">
              A Gaussian splat (PLY or SPLAT) or a scanned model (GLB, glTF or OBJ). It is read in your browser and stays on this device until you
              choose to walk it.
            </p>
          </div>
          <div className="row">
            <button type="button" className="primary" onClick={() => fileInput.current?.click()}>
              Choose a file
            </button>
            <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={onPick} />
          </div>
          {(error ?? result.problem) && (
            <p className="error" role="alert">
              {error ?? result.problem}
            </p>
          )}
        </section>

        {file && (
          <section className="scan-results" aria-label="Your scan">
            <figure className="scan-panel">
              <div className="scan-panel-head">
                <h2>3D model</h2>
                <div className="row" role="group" aria-label="View">
                  <button type="button" aria-pressed={view === "around"} onClick={() => setView("around")}>
                    Around
                  </button>
                  <button type="button" aria-pressed={view === "above"} onClick={() => setView("above")}>
                    From above
                  </button>
                  {cloud?.kind === "splat" && (
                    <label className="scan-check">
                      <input type="checkbox" checked={open} disabled={!plan} onChange={(e) => setOpen(e.target.checked)} /> Ceiling off
                    </label>
                  )}
                </div>
              </div>
              <Suspense fallback={<p className="scan-view-note">Loading the 3D view…</p>}>
                <SplatView
                  file={file}
                  frame={plan?.frame ?? null}
                  view={view}
                  cutAt={cutAt}
                  onCloud={(points, kind) => setCloud({ points, kind })}
                  onError={setError}
                />
              </Suspense>
            </figure>

            <figure className="scan-panel">
              <div className="scan-panel-head">
                <h2>Floor plan</h2>
                <div className="row">
                  <label className="scan-height">
                    Room height
                    <input
                      type="number"
                      min={1.8}
                      max={6}
                      step={0.05}
                      value={roomHeight}
                      onChange={(e) => {
                        const value = Number(e.target.value);
                        if (value >= 1.8 && value <= 6) setRoomHeight(value);
                      }}
                    />
                    m
                  </label>
                  <button type="button" disabled={!cloud} onClick={() => setFlip(!flip)}>
                    Upside down?
                  </button>
                </div>
              </div>
              <div className="scan-plan">
                {plan ? <canvas ref={planCanvas} aria-label="The floor plan made from the scan" /> : <p className="scan-view-note">{cloud ? "" : "The plan is made once the scan is open."}</p>}
              </div>
              <figcaption>
                {plan
                  ? "Walls are what stands between knee and head height. The room height sets the scale, so measure one room to get it right."
                  : "\u00a0"}
              </figcaption>
              <div className="row scan-actions">
                <button type="button" disabled={!plan} onClick={() => void download()}>
                  Download the plan
                </button>
                {user ? (
                  <button type="button" className="primary" disabled={!plan || !!busy} onClick={() => void walk()}>
                    Walk it in 3D
                  </button>
                ) : (
                  <Link className="button primary" to="/register" state={{ from: "/scan" }}>
                    Sign up to walk it
                  </Link>
                )}
              </div>
              {busy && <p role="status">{busy}</p>}
            </figure>
          </section>
        )}
      </main>
    </div>
  );
}
