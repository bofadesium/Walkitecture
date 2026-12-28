import type { Correction, LevelId, Stamp } from "../career/career.ts";
import type { Answer, Job, Step } from "./jobs.ts";

/** What a job shows at the moment. */
export type Moment =
  /** Before it starts: who it is for. */
  | "brief"
  /** They walk: to a room, out of the building, around a kitchen. */
  | "walk"
  | "question"
  /** They sent the plan back: why? */
  | "reasons"
  /** What Ines says to their answer. */
  | "reply"
  /** The stamp is on the plan. */
  | "result";

/** One go at a job. Everything that happens in it is `act`, so a whole job can be played without a screen. */
export interface Run {
  job: Job;
  /** The step they are at. */
  index: number;
  moment: Moment;
  /** Ines's reply to the last answer, whether that was right (null: a matter of taste), and the points it cost. */
  reply: { text: string; right: boolean | null; cost: number } | null;
  /** What went wrong, in red on the finished plan. None is a perfect job. */
  corrections: Correction[];
  /** From which spots they looked for it (`search`). */
  looked: number[];
  /** Ines's words when they gave up too soon. */
  nudge: string | null;
  stamp: Stamp | null;
  ending: string | null;
}

export type Event =
  /** `level`: for the career that begins with this job. */
  | { type: "start"; level?: LevelId }
  /** Where they are, whenever that changes; `seconds` since the step began. */
  | { type: "at"; space: string | null; x: number; z: number; outside: boolean; seconds: number }
  /** They have seen enough for the question. */
  | { type: "ready" }
  | { type: "answer"; index: number }
  | { type: "measure"; meters: number; actual: number }
  | { type: "give up" }
  | { type: "here"; space: string | null }
  | { type: "decide"; approve: boolean }
  | { type: "next" };

/** A guess this close (share of the length) needs no correction. One that is FAR off costs all the points. */
export const CLOSE = 0.12;
const FAR = 0.4;
const SPOT_ON = 0.03;
const NEAR = 1.8; // m
const ENOUGH = 2; // spots to look from before "there's no way in" counts

export function begin(job: Job): Run {
  return { job, index: 0, moment: "brief", reply: null, corrections: [], looked: [], nudge: null, stamp: null, ending: null };
}

export function stepOf(run: Run): Step {
  return run.job.steps[run.index];
}

/** The room to go to now, or null. */
export function destination(run: Run): string | null {
  const step = stepOf(run);
  return run.moment === "walk" && "room" in step ? step.room : null;
}

/** Whether they have looked for it long enough to say that it isn't there. */
export function hasLooked(run: Run): boolean {
  return run.looked.length >= ENOUGH;
}

export function act(run: Run, event: Event): Run {
  const step = stepOf(run);
  switch (event.type) {
    case "start":
      return run.moment === "brief" ? enter(run, 0) : run;

    case "at": {
      if (run.moment !== "walk") return run;
      if (step.kind === "visit" && event.space === step.room) return enter(run, run.index + 1);
      if (step.kind === "measure" && event.space === step.room) return { ...run, moment: "question" };
      if (step.kind === "search") {
        const spot = step.around.findIndex(([x, z]) => Math.hypot(event.x - x, event.z - z) < NEAR);
        return spot < 0 || run.looked.includes(spot) ? run : { ...run, looked: [...run.looked, spot], nudge: null };
      }
      if (step.kind === "outside" && event.outside) return enter(run, run.index + 1);
      if (step.kind === "drill" && event.outside) {
        const { within, points } = step;
        const took = Math.round(event.seconds);
        if (took <= within) return answered(run, `Out in ${took} seconds. That's everybody safe, and the balloons too.`, true);
        const correction = { text: `The way out took ${took} seconds, not ${within}.`, cost: Math.min(points, took - within) };
        return answered(run, `That took ${took} seconds. It should be ${within} at most, so the exits need better signs.`, false, correction);
      }
      return run;
    }

    case "ready":
      return run.moment === "walk" && step.kind === "ask" ? { ...run, moment: "question" } : run;

    case "answer": {
      if (run.moment === "reasons" && step.kind === "verdict") {
        if (step.reasons[event.index]?.right) return finish(run, "returned", step.endings.right);
        return finish(run, "returned", step.endings.wrongReason ?? step.endings.wrong, { text: step.correction, cost: step.points / 2 });
      }
      if (run.moment !== "question") return run;
      if (step.kind === "pick") return answered(run, step.answers[event.index].reply, null);
      if (step.kind !== "ask") return run;
      return judged(run, step.answers[event.index], step);
    }

    case "measure": {
      if (run.moment !== "question" || step.kind !== "measure") return run;
      const off = Math.abs(event.meters - event.actual) / event.actual;
      const length = `${event.actual.toFixed(2)} m`;
      const verdict = off <= SPOT_ON ? `${length}. You have a tape measure for an eye.` : off <= CLOSE ? `${length}, so you were close.` : `It's ${length}.`;
      const reply = `${verdict} ${step.then}`;
      if (off <= CLOSE) return answered(run, reply, true);
      const cost = Math.ceil(step.points * Math.min(1, (off - CLOSE) / (FAR - CLOSE)));
      return answered(run, reply, false, { text: `${roomName(step)} is ${length} long, not ${event.meters.toFixed(2)} m.`, cost });
    }

    case "give up":
      if (run.moment !== "walk" || step.kind !== "search") return run;
      return hasLooked(run) ? answered(run, step.reply, true) : { ...run, nudge: step.tooSoon };

    case "here": {
      if (run.moment !== "walk" || step.kind !== "stand") return run;
      const room = event.space ? step.rooms[event.space] : undefined;
      return room ? judged(run, room, step) : run;
    }

    case "decide":
      if (run.moment !== "question" || step.kind !== "verdict") return run;
      if (event.approve !== step.approve) {
        return finish(run, event.approve ? "approved" : "returned", step.endings.wrong, { text: step.correction, cost: step.points });
      }
      return event.approve ? finish(run, "approved", step.endings.right) : { ...run, moment: "reasons" };

    case "next":
      return run.moment === "reply" ? enter(run, run.index + 1) : run;
  }
}

/** How a measured room is called in a correction. */
function roomName(step: Extract<Step, { kind: "measure" }>): string {
  return step.goal.replace(/^(Walk into|Stay in) /, "").replace(/^the/, "The");
}

function enter(run: Run, index: number): Run {
  const step = run.job.steps[index];
  const asks = step.kind === "pick" || step.kind === "verdict" || (step.kind === "ask" && !step.ready);
  return { ...run, index, moment: asks ? "question" : "walk", reply: null, looked: [], nudge: null };
}

/** One of the answers a step knows: right, or worth its correction. */
function judged(run: Run, { reply, right }: Answer, { correction, points }: { correction: string; points: number }): Run {
  return right ? answered(run, reply, true) : answered(run, reply, false, { text: correction, cost: points });
}

function answered(run: Run, text: string, right: boolean | null, correction?: Correction): Run {
  return { ...run, moment: "reply", nudge: null, reply: { text, right, cost: correction?.cost ?? 0 }, corrections: corrected(run, correction) };
}

function finish(run: Run, stamp: Stamp, ending: string, correction?: Correction): Run {
  return { ...run, moment: "result", stamp, ending, reply: null, corrections: corrected(run, correction) };
}

function corrected({ corrections }: Run, correction?: Correction): Correction[] {
  return correction ? [...corrections, correction] : corrections;
}
