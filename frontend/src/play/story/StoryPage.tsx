import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { usePageTitle } from "../../pageTitle";
import type { Viewer } from "../../viewer/engine";
import type { Point } from "../../viewer/roomSizes";
import { inUnits, useUnits } from "../../viewer/units";
import { TOUCH, useMediaQuery } from "../../viewer/useMediaQuery";
import ViewerPage, { type ViewControls } from "../../viewer/ViewerPage";
import type { Outcome } from "../career/career";
import Standing from "../career/Standing";
import { handIn, startCareer, useCareer } from "../career/store";
import { nextUnpaid, WORK, workById } from "../career/work";
import { doorsteps, Floor } from "../floor";
import "../play.css";
import PlanMap from "../PlanMap";
import PlayTools from "../PlayTools";
import { Track } from "../track";
import { useGuide, useKeys, useMouse, useSample, useTrack } from "../usePlay";
import { boardFor } from "./board";
import { type Job, jobById } from "./jobs";
import Result from "./Result";
import Ruler from "./Ruler";
import { act, begin, destination, type Event, hasLooked, type Run, stepOf } from "./run";

/** The whole house at a slant, for choosing its roof: radians around it and down from straight above, and how much
 * farther away than for the plan. */
const FROM_ABOVE = { alpha: -Math.PI / 2 - 0.5, beta: 0.95, farther: 1.22 };
const ALARM_EVERY = 1100; // ms
const LINE = 11_000; // ms that Ines's words stay when there is nothing to answer

const WALKS = WORK.filter(({ mode }) => mode === "story");

/** `/play/story/:job`; without a job, the next one that hasn't been paid. */
export default function StoryPage() {
  const { job: id } = useParams();
  const job = jobById(id);
  const next = nextUnpaid(useCareer(), WALKS);
  if (!job) return <Navigate to={(next ?? WALKS[0]).to} replace />;
  return <JobPage key={job.id} job={job} />;
}

function JobPage({ job }: { job: Job }) {
  usePageTitle(job.title);
  const { scene, error } = useSample(job.plan);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [go, setGo] = useState(0);
  const units = useUnits();
  const touch = useMediaQuery(TOUCH);
  const mouse = useMouse(viewer, touch);
  const floor = useMemo(() => (scene ? new Floor(scene) : null), [scene]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new go starts with an empty map
  const track = useMemo(() => (floor ? new Track(floor) : null), [floor, go]);

  // The run changes many times a second at most, and is read from the render loop: kept in a ref, shown from state.
  const [run, setRun] = useState<Run>(() => begin(job));
  const latest = useRef(run);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const career = useCareer();
  const work = workById(job.id);
  const began = useRef(0); // seconds on the track when this step began
  const send = useCallback(
    (event: Event) => {
      const before = latest.current;
      const after = act(before, event);
      if (after === before) return;
      latest.current = after;
      if (event.type === "start" && event.level) startCareer(event.level);
      if (after.index !== before.index || before.moment === "brief") began.current = track?.seconds ?? 0;
      if (after.moment === "result") {
        const settled = handIn(work, after.corrections, after.stamp!);
        setOutcome(settled);
        viewer?.sounds.stamp();
        viewer?.sounds.settled(settled.kind);
      } else if (after.index > before.index || (after.moment !== before.moment && after.moment === "question")) viewer?.sounds.tick();
      setRun(after);
    },
    [work, track, viewer],
  );

  const step = stepOf(run);
  const walking = run.moment === "walk";
  const over = run.moment === "brief" || run.moment === "result";
  const [here, setHere] = useState<string | null>(null);
  const [clock, setClock] = useState(0);
  useTrack(viewer, track, !over, (walk) => {
    setHere(walk.here);
    const { at } = walk;
    if (!at || latest.current.moment !== "walk") return;
    const seconds = walk.seconds - began.current;
    setClock(Math.floor(seconds));
    send({ type: "at", space: walk.here, x: at.x, z: at.z, outside: floor!.isOutside(at.x, at.z), seconds });
  });

  // The mouse looks around while they walk and is free to answer; a click on the view takes it again.
  useEffect(() => {
    if (!walking) mouse.free();
  }, [walking, mouse]);
  /** Goes on with the walk from a button, which may take the mouse. */
  const goOn = (event: Event) => {
    send(event);
    if (latest.current.moment === "walk") mouse.take();
    else viewer?.engine.getRenderingCanvas()?.focus({ preventScroll: true });
  };

  // What they choose shows at once.
  const choose = (index: number) => {
    const { moment } = latest.current;
    if (moment === "question" && step.kind === "pick") viewer?.setFinishes({ [step.change]: step.answers[index].value });
    send({ type: "answer", index });
  };

  // The roof can't be seen well from the ground: lift off for that question.
  const roof = step.kind === "pick" && step.change === "roof" && !over;
  useEffect(() => {
    if (!roof || !viewer || viewer.xr.current) return;
    const { overhead } = viewer.cameras;
    const { alpha, beta, radius } = overhead;
    Object.assign(overhead, { alpha: FROM_ABOVE.alpha, beta: FROM_ABOVE.beta, radius: radius * FROM_ABOVE.farther });
    viewer.setFinishes({ roofFromAbove: true });
    viewer.setMode("top-down");
    return () => {
      Object.assign(overhead, { alpha, beta, radius });
      viewer.setFinishes({ roofFromAbove: false });
      viewer.setMode("first-person");
    };
  }, [roof, viewer]);

  const drill = walking && step.kind === "drill";
  useEffect(() => {
    if (!drill || !viewer) return;
    viewer.sounds.alarm();
    const timer = window.setInterval(() => viewer.sounds.alarm(), ALARM_EVERY);
    return () => window.clearInterval(timer);
  }, [drill, viewer]);

  // The way there, when they ask for it; in a headset always, as there is no map.
  const [guided, setGuided] = useState(false);
  const [inHeadset, setInHeadset] = useState(false);
  useEffect(() => setGuided(false), [run.index]);
  const goals = useMemo<Point[]>(() => {
    if (!floor || !walking) return [];
    if (step.kind === "outside" || step.kind === "drill") return doorsteps(floor);
    if (!("room" in step)) return [];
    const room = floor.room(step.room);
    return room ? [room.spot] : [];
  }, [floor, walking, step]);
  const secret = step.kind === "visit" && !!step.secret;
  useGuide(viewer, scene, goals, goals.length > 0 && (guided || (inHeadset && !secret)));

  const actual = step.kind === "measure" ? (floor?.room(step.room)?.length ?? null) : null;
  const answers = step.kind === "ask" || step.kind === "pick" ? step.answers : step.kind === "verdict" ? step.reasons : [];
  const answering = (run.moment === "question" && step.kind !== "verdict" && step.kind !== "measure") || run.moment === "reasons";
  const digit = (index: number) => answering && !!answers[index] && (() => choose(index));
  useKeys({
    KeyG: goals.length > 0 && (() => setGuided((on) => !on)),
    Digit1: digit(0),
    Digit2: digit(1),
    Digit3: digit(2),
    Enter: run.moment === "reply" ? () => goOn({ type: "next" }) : walking && step.kind === "ask" && (() => goOn({ type: "ready" })),
  });

  // Someone in a headset doesn't see the page: the same words and answers on a board in front of them.
  useEffect(() => {
    if (!viewer || !inHeadset) return;
    const asking = boardFor(run, { units, actual, here, career, outcome });
    viewer.xr.onAnswer = (index) => {
      const event = asking?.events[index];
      if (event?.type === "answer" && latest.current.moment === "question") choose(event.index);
      else if (event) send(event);
      else viewer.xr.say(null);
    };
    viewer.xr.say(asking?.board ?? null);
    return () => {
      viewer.xr.onAnswer = null;
      viewer.xr.say(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new board only for something new to say
  }, [viewer, inHeadset, run, outcome, units, step.kind === "stand" || (step.kind === "search" && hasLooked(run)) ? here : null]);

  const again = () => {
    latest.current = begin(job);
    setRun(latest.current);
    viewer?.setFinishes(job.look.finishes);
    setGo(go + 1);
  };

  const say = (text: string) => inUnits(text, units);

  const overlay = (view: ViewControls) => (
    <div className={`play${view.compact ? " compact" : ""}${drill ? " alarm" : ""}`}>
      <Headset view={view} onChange={setInHeadset} />
      {!over && (
        <section className="play-goal" aria-label="What to do">
          <h1>{job.title}</h1>
          <Standing />
          <p className="play-now" role="status">
            {step.goal}
          </p>
          <Steps count={job.steps.length} at={run.index} />
          {walking && (
            <div className="row">
              {drill && (
                <span className="play-clock">
                  {clock} s of {step.within}
                </span>
              )}
              {step.kind === "ask" && (
                <button type="button" className="primary" onClick={() => goOn({ type: "ready" })}>
                  {step.ready}
                </button>
              )}
              {step.kind === "search" && (
                <button type="button" className={hasLooked(run) ? "primary" : ""} onClick={() => goOn({ type: "give up" })}>
                  {step.giveUp}
                </button>
              )}
              {step.kind === "stand" && (
                <button type="button" className="primary" disabled={!here || !step.rooms[here]} onClick={() => goOn({ type: "here", space: here })}>
                  {step.confirm}
                </button>
              )}
              {goals.length > 0 && (
                <button type="button" aria-pressed={guided} onClick={() => { setGuided(!guided); mouse.take(); }}>
                  {guided ? "Hide the way" : "Show the way"}
                  {!view.touch && <kbd>G</kbd>}
                </button>
              )}
            </div>
          )}
        </section>
      )}
      {!over && <PlayTools view={view} />}
      <div className="play-stage" data-stage />
      {!over && track && view.mode === "first-person" && (
        <PlanMap
          floor={floor!}
          track={track}
          width={view.compact ? 132 : 268}
          height={view.compact ? 120 : 210}
          goal={secret ? null : destination(run)}
          label={`Map: you have been in ${track.entered.size} of ${floor!.spaces.length} rooms and hallways`}
        />
      )}
      {!over && (
        <div className="play-talk">
          {walking && <Line key={`${run.index}:${run.nudge}`} text={say(run.nudge ?? step.say)} />}
          {(run.moment === "question" || run.moment === "reasons") && (
            <div className="play-ask" role="group" aria-label="Question">
              {run.moment === "question" && <p className="play-line">{say(step.say)}</p>}
              <h2>{say(run.moment === "reasons" ? "What's wrong with it?" : "question" in step ? step.question : "")}</h2>
              {step.kind === "measure" && actual !== null && (
                <Ruler from={step.from} to={step.to} units={units} onAnswer={(meters) => send({ type: "measure", meters, actual })} />
              )}
              {answering && (
                <div className="play-answers">
                  {answers.map(({ label }, index) => (
                    <button key={label} type="button" onClick={() => choose(index)}>
                      {!view.touch && <kbd>{index + 1}</kbd>}
                      {say(label)}
                    </button>
                  ))}
                </div>
              )}
              {step.kind === "verdict" && run.moment === "question" && (
                <div className="play-answers">
                  <button type="button" onClick={() => send({ type: "decide", approve: true })}>
                    Approve it
                  </button>
                  <button type="button" onClick={() => send({ type: "decide", approve: false })}>
                    Send it back
                  </button>
                </div>
              )}
            </div>
          )}
          {run.moment === "reply" && (
            <div className="play-ask" role="status">
              <p className={`play-reply${run.reply!.right === false ? " wrong" : ""}`}>
                {say(run.reply!.text)}
                {run.reply!.cost > 0 && <span className="correction-cost">−{run.reply!.cost} points</span>}
              </p>
              <div className="play-answers">
                <button type="button" className="primary" onClick={() => goOn({ type: "next" })}>
                  Go on
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {over && (
        <Result
          work={work}
          run={run}
          outcome={outcome}
          floor={floor}
          track={track}
          touch={view.touch}
          compact={view.compact}
          headset={view.headset}
          onStart={(level) => goOn({ type: "start", level })}
          onAgain={again}
        />
      )}
    </div>
  );

  if (error) {
    return (
      <main className="page">
        <p className="error">This job's plan didn't load: {error}</p>
        <p>
          <Link to="/play">Back to the modes</Link>
        </p>
      </main>
    );
  }
  return (
    <ViewerPage
      scene={scene}
      loadKey={`${job.id}:${go}`}
      startView={job.start}
      look={job.look}
      roomSizes="none"
      takesMouse={walking}
      onReady={setViewer}
      onSelect={(meta) => {
        if (meta?.openingId) viewer?.toggleDoor();
      }}
      overlay={overlay}
    />
  );
}

/** Tells the page when a headset session begins and ends. */
function Headset({ view, onChange }: { view: ViewControls; onChange: (on: boolean) => void }) {
  const on = !!view.xr;
  useEffect(() => onChange(on), [on, onChange]);
  return null;
}

/** Ines's words over the view, gone after a while. */
function Line({ text }: { text: string }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setGone(true), LINE);
    return () => window.clearTimeout(timer);
  }, []);
  return gone ? null : (
    <p className="play-line said" role="status">
      <strong>Ines</strong> {text}
    </p>
  );
}

/** How far the job is, as a dimension line: a stroke per step, and the walker's dot at this one. */
function Steps({ count, at }: { count: number; at: number }) {
  const place = (i: number) => 7 + (i * 226) / count;
  return (
    <svg className="play-steps" viewBox="0 0 240 16" role="img" aria-label={`Step ${at + 1} of ${count}`}>
      <path className="ahead" d={`M${place(0)} 8H${place(count)}`} />
      <path className="done" d={`M${place(0)} 8H${place(at)}`} />
      {Array.from({ length: count + 1 }, (_, i) => (
        <path key={i} className={i <= at ? "done" : "ahead"} d={`M${place(i) - 4} 12l8 -8`} />
      ))}
      <circle className="walker-dot" r="4.5" cy="8" style={{ cx: place(at + 0.5) }} />
    </svg>
  );
}
