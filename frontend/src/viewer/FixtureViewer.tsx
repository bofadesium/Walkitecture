import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BackIcon } from "../brand/Icons";
import { usePageTitle } from "../pageTitle";
import type { Viewer } from "./engine";
import { FIXTURE_NAMES, loadFixture, SAMPLE, START_VIEWS, titleOf } from "./fixtures";
import type { SceneResponse } from "./types";
import ViewerPage from "./ViewerPage";

/** `/viewer[?fixture=<name>][&view=top]`: walk the sample office, or another committed fixture, without logging in or a running backend. */
export default function FixtureViewer() {
  const params = new URLSearchParams(window.location.search);
  const name = params.get("fixture") ?? SAMPLE;
  usePageTitle(titleOf(name));
  const initialMode = params.get("view") === "top" ? "top-down" : undefined;
  const [scene, setScene] = useState<SceneResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);

  useEffect(() => {
    loadFixture(name).then(setScene, (e: Error) => setError(e.message));
  }, [name]);

  if (error) {
    return (
      <main className="page">
        <p className="error">{error}</p>
        <ul>
          {FIXTURE_NAMES.map((n) => (
            <li key={n}>
              <a href={`/viewer?fixture=${encodeURIComponent(n)}`}>{titleOf(n)}</a>
            </li>
          ))}
        </ul>
      </main>
    );
  }
  return (
    <ViewerPage
      scene={scene}
      loadKey={name}
      title={titleOf(name)}
      initialMode={initialMode}
      startView={START_VIEWS[name]}
      onReady={setViewer}
      onSelect={(meta) => viewer?.select(meta?.objectId ?? null)}
      back={
        <Link to="/" className="hud-back" aria-label="To the front page" title="To the front page">
          <BackIcon />
        </Link>
      }
      extra={
        <p className="hud-extra">
          Your turn: <Link to="/plans">upload a floor plan</Link> or <Link to="/play/creative">draw one</Link>
        </p>
      }
    />
  );
}
