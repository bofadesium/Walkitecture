import { type CSSProperties, type MouseEvent, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { TOUCH, useMediaQuery } from "../../viewer/useMediaQuery";
import { hasBuild } from "../creative/saved";
import { presetsNow } from "../demo/presets";
import { type Mode, PAGES } from "../pages";
import "../play.css";
import { JOBS } from "../story/jobs";
import { nextJob, useProgress } from "../story/progress";
import Stamp from "../story/Stamp";
import Furniture, { LOUNGE, STUDIO } from "./Furniture";
import "./modes.css";
import Template from "./Template";

const TO_DOOR = 300; // ms along the hall
const WALK_IN = 380; // ms from the hall into the room, before its page opens
const LOADING = 1500; // ms after which it opens even if its page is still loading
const ASIDE = 30; // px the walker keeps from the walls of the hall
const FROM_FRONT_DOOR = 58; // px they have come from there at first
const INTO = 54; // px they go into a room
const DOORS: readonly Mode[] = ["story", "creative", "demo"];
/** The rooms lie one below the other (modes.css). */
const STACKED = "(max-width: 760px)";

interface Point {
  x: number;
  y: number;
}

interface Spot extends Point {
  /** Where they look: clockwise from the right (radians). */
  turn: number;
}

interface Props {
  /** The heading level of the rooms' names. */
  heading?: "h2" | "h3";
  /** The mode they come back from: they stand at its door. */
  from?: Mode;
}

/** The three modes as a floor plan: whoever looks around stands in the hall, and every room is a mode. */
export default function Modes({ heading: Heading = "h2", from }: Props) {
  const id = useId();
  const navigate = useNavigate();
  const progress = useProgress();
  const [presets] = useState(presetsNow);
  const [building] = useState(hasBuild);
  const calm = useMediaQuery("(prefers-reduced-motion: reduce)");
  const touch = useMediaQuery(TOUCH);
  const [lit, setLit] = useState<Mode | null>(null);
  const [at, setAt] = useState<Mode | null>(from ?? null);
  const [entering, setEntering] = useState<Mode | null>(null);
  const plan = useRef<HTMLDivElement>(null);
  const light = (mode: Mode | null) => {
    if (entering) return;
    setLit(mode);
    if (mode) setAt(mode);
  };

  // On a phone nothing hovers: there they walk down the hall as one scrolls, and get to every room on the way.
  const scrolls = useMediaQuery(STACKED) && touch;
  useEffect(() => {
    if (!scrolls) return;
    const look = () => {
      const { scrollTop, scrollHeight, clientHeight } = document.documentElement;
      const line = clientHeight * Math.min(1, scrollTop / Math.max(1, scrollHeight - clientHeight));
      let nearest: { mode: Mode; away: number } | null = null;
      for (const room of plan.current!.querySelectorAll<HTMLElement>("[data-mode]")) {
        const { top, bottom } = room.getBoundingClientRect();
        const away = Math.max(top - line, line - bottom, 0);
        if (bottom > 0 && top < clientHeight && (!nearest || away < nearest.away)) nearest = { mode: room.dataset.mode as Mode, away };
      }
      const mode = nearest?.mode ?? null;
      setLit(mode);
      if (mode) setAt(mode);
    };
    look();
    window.addEventListener("scroll", look, { passive: true });
    return () => window.removeEventListener("scroll", look);
  }, [scrolls]);

  const there = useRef(true);
  useEffect(() => {
    there.current = true;
    return () => void (there.current = false);
  }, []);
  /** Walks in before the page opens. */
  const enter = (mode: Mode) => async (event: MouseEvent<HTMLAnchorElement>) => {
    if (calm || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const to = event.currentTarget.getAttribute("href")!;
    const page = Promise.race([PAGES[mode]().catch(() => null), wait(LOADING)]);
    setLit(mode);
    if (at !== mode) {
      setAt(mode);
      await wait(TO_DOOR);
    }
    setEntering(mode);
    await wait(WALK_IN);
    await page;
    if (there.current) navigate(to);
  };
  const walker = useWalker(plan, at, entering);

  const next = nextJob(progress);
  const started = JOBS.some((job) => progress[job.id]);
  const room = (mode: Mode, name: string, to: string, go: string, children: ReactNode) => (
    <section
      className="mode-room"
      data-mode={mode}
      data-lit={lit === mode || undefined}
      aria-labelledby={`${id}-${mode}`}
      onPointerEnter={(event) => event.pointerType === "mouse" && light(mode)}
      onPointerLeave={(event) => event.pointerType === "mouse" && light(null)}
      onFocus={() => light(mode)}
      onBlur={() => light(null)}
    >
      <Heading id={`${id}-${mode}`}>{name}</Heading>
      {children}
      <Link className="button mode-go" to={to} onClick={enter(mode)}>
        {go}
      </Link>
    </section>
  );

  return (
    <div className="modes" ref={plan}>
      {room("story", "Story mode", `/play/story/${(next ?? JOBS[0]).id}`, started ? (next ? `Next: ${next.title}` : "Walk them again") : "Start the first job", (
        <>
          <p>You're new at a small architecture studio. Walk three buildings before anyone builds them, and sign them off.</p>
          <ul className="mode-list">
            {JOBS.map((job) => (
              <li key={job.id}>
                <Link to={`/play/story/${job.id}`} onClick={enter("story")}>
                  {job.title}
                </Link>
                {progress[job.id] && <Stamp kind={progress[job.id]!.stamp} small />}
              </li>
            ))}
          </ul>
          <Furniture pieces={STUDIO} width={8.45} depth={4.3} />
        </>
      ))}
      {room("creative", "Creative mode", "/play/creative", building ? "Keep building" : "Start building", (
        <>
          <p>Put up walls, hang doors and furnish the rooms. A room with a bed in it becomes a bedroom.</p>
          <Template />
        </>
      ))}
      {room("demo", "Demo mode", "/play/demo", "Play them all", (
        <>
          <p>Sit back. Pick a preset and it walks itself.</p>
          <ul className="mode-list">
            {presets.map((preset) => (
              <li key={preset.id}>
                <Link to={`/play/demo/${preset.id}`} onClick={enter("demo")}>
                  {preset.name}
                </Link>
              </li>
            ))}
          </ul>
          <Furniture pieces={LOUNGE} width={4.1} depth={3.6} />
        </>
      ))}
      <div className="mode-hall" aria-hidden>
        <Door entrance open />
      </div>
      {DOORS.map((mode) => (
        <Door key={mode} to={mode} open={lit === mode} />
      ))}
      {walker && <Walker {...walker} waiting={!at} />}
    </div>
  );
}

/** A door as a plan draws it: a hole in the wall above it, its leaf, and the way it swings. */
function Door({ to, entrance, open }: { to?: Mode; entrance?: boolean; open: boolean }) {
  return (
    <span className={`mode-door${entrance ? " entrance" : ""}`} data-to={to} data-open={open || undefined} aria-hidden>
      <span className="mode-gap" />
      <span className="mode-swing" />
      <span className="mode-leaf" />
    </span>
  );
}

/** Whoever looks around, and the way they came from the front door. */
function Walker({ door, spot, waiting }: { door: Point; spot: Spot; waiting: boolean }) {
  const [dx, dy] = [spot.x - door.x, spot.y - door.y];
  const way: CSSProperties = { left: door.x, top: door.y, width: Math.hypot(dx, dy), transform: `rotate(${Math.atan2(dy, dx)}rad)` };
  return (
    <div className="mode-walk" aria-hidden>
      <span className="mode-way" style={way} />
      <svg className="mode-walker" viewBox="-50 -50 100 100" style={{ transform: `translate(${spot.x}px, ${spot.y}px)` }}>
        <path className="pd-fov" d="M0 0L46 -20A50 50 0 0 1 46 20Z" style={{ transform: `rotate(${spot.turn}rad)` }} />
        <circle className="pd-halo" r="11" />
        <circle className="pd-dot" r="6" />
      </svg>
      {waiting && (
        <span className="mode-here" style={{ left: spot.x, top: spot.y }}>
          You are here
        </span>
      )}
    </div>
  );
}

/** Where the front door is and where the walker stands, in the plan's pixels: in the hall, at a door, or on their way in. */
function useWalker(plan: RefObject<HTMLDivElement | null>, at: Mode | null, entering: Mode | null): { door: Point; spot: Spot } | null {
  const [found, setFound] = useState<{ door: Point; spot: Spot } | null>(null);
  useLayoutEffect(() => {
    const element = plan.current!;
    const place = () => {
      const corner = element.getBoundingClientRect();
      /** The middle and the size of something in the plan. */
      const box = (selector: string) => {
        const { x, y, width, height } = element.querySelector(selector)!.getBoundingClientRect();
        return { x: x - corner.x + width / 2, y: y - corner.y + height / 2, width, height };
      };
      const hall = box(".mode-hall");
      const inHall = (value: number, middle: number, size: number) => {
        const most = Math.max(0, size / 2 - ASIDE);
        return Math.max(middle - most, Math.min(middle + most, value));
      };
      const door = box(".entrance .mode-gap");
      const to = at ? box(`[data-to="${at}"] .mode-gap`) : door;
      const stand = { x: inHall(to.x, hall.x, hall.width), y: inHall(to.y, hall.y, hall.height) };
      const turn = at ? Math.atan2(to.y - stand.y, to.x - stand.x) : Math.atan2(stand.y - to.y, stand.x - to.x);
      const [from, steps] = !at ? [stand, FROM_FRONT_DOOR] : entering ? [to, INTO] : [stand, 0];
      setFound({ door, spot: { x: from.x + Math.cos(turn) * steps, y: from.y + Math.sin(turn) * steps, turn } });
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(element);
    return () => watch.disconnect();
  }, [plan, at, entering]);
  return found;
}

const wait = (ms: number) => new Promise((done) => window.setTimeout(done, ms));
