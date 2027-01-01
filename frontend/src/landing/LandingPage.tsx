import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../brand/Logo";
import SiteHeader from "../brand/SiteHeader";
import { usePageTitle } from "../pageTitle";
import Modes from "../play/modes/Modes";
import { SAMPLE } from "../viewer/fixtures";
import DrawnAndBuilt from "./DrawnAndBuilt";
import Video from "./Video";
import "./landing.css";

/** What one does with a plan of one's own. */
const WITH_A_PLAN = [
  {
    title: "Upload it",
    body: "A DWG or DXF from any CAD program, a PDF, or just a photo of the plan. Up to 25 MB.",
  },
  {
    title: "Get it in 3D",
    body: "Walls, doors, windows, rooms and furniture are read from the drawing and built, in one to four minutes.",
  },
  {
    title: "Walk through it",
    body: "At your own eye height, with the keyboard, a finger or a PICO headset. Doors open, and walls stop you.",
  },
  {
    title: "Change it",
    body: "Make a window wider, move a wall, swap the sofa, or type what you want. Everything can be undone.",
  },
];

/** `/`: public landing page. */
export default function LandingPage() {
  usePageTitle();
  const { user } = useAuth();
  return (
    <div className="site front">
      <SiteHeader>
        <Link className="button ghost nav-play" to="/scan">
          Scan
        </Link>
        <Link className="button ghost nav-play" to="/play">
          Play
        </Link>
      </SiteHeader>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <h1>
              Don't just see the floor plan. <span>Walk it.</span>
            </h1>
            <p className="lede">
              Walkitecture turns a CAD drawing, a PDF or a photo of a floor plan into a 3D building with its furniture in place. You
              walk through it in your browser or a VR headset.
            </p>
            <div className="hero-actions">
              <Link className="button primary lg" to={user ? "/plans" : "/register"}>
                Upload a floor plan
              </Link>
              <a className="button lg" href={`/viewer?fixture=${SAMPLE}`}>
                Walk a sample office
              </a>
            </div>
          </div>
          <DrawnAndBuilt />
        </section>

        <Video />

        <section className="pick" aria-labelledby="pick-title">
          <h2 id="pick-title">Pick a door</h2>
          <p className="lede">Three ways to explore a floor plan, without an account or a drawing of your own.</p>
          <Modes heading="h3" />
        </section>

        <section className="own-plan" aria-labelledby="own-plan-title">
          <div>
            <h2 id="own-plan-title">With a plan of your own</h2>
            <dl>
              {WITH_A_PLAN.map(({ title, body }) => (
                <div key={title}>
                  <dt>{title}</dt>
                  <dd>{body}</dd>
                </div>
              ))}
            </dl>
          </div>
          <figure>
            <img src="/landing/inside.webp" alt="The cabin's living room: sofa, table and chairs, and a wide window to the meadow" width={1200} height={900} loading="lazy" />
            <figcaption>The cabin from the top of this page, seen by the yellow dot.</figcaption>
          </figure>
        </section>

        <section className="scan-teaser" aria-labelledby="scan-teaser-title">
          <div>
            <h2 id="scan-teaser-title">No plan? Scan your home</h2>
            <p>
              Record your house with your phone and RealityScan, and get a floor plan and a 3D model of it from a Gaussian splat. Then walk it
              here.
            </p>
          </div>
          <Link className="button primary lg" to="/scan">
            Scan your home
          </Link>
        </section>
      </main>

      <footer className="title-block">
        <div>
          <Logo to={null} />
        </div>
        <dl>
          <dt>Scale</dt>
          <dd>1 : 1. You're in it.</dd>
        </dl>
        <dl>
          <dt>First drawn at</dt>
          <dd>Capital Hacks 2026</dd>
        </dl>
      </footer>
    </div>
  );
}
