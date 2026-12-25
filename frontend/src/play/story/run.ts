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

export type Stamp = "approved" | "returned";

/** One go at a job. Everything that happens in it is `act`, so a whole job can be played without a screen. */
export interface Run {
  job: Job;
  /** The step they are at. */
  index: number;
  moment: Moment;
  /** Ines's reply to the last answer, and whether that was right (null: a matter of taste). */
  reply: { text: string; right: boolean | null } | null;
  /** What went wrong, in red on the finished plan. None is a perfect job. */
  corrections: string[];
  /** From which spots they looked for it (`search`). */
  looked: number[];
  /** Ines's words when they gave up too soon. */
  nudge: string | null;
  stamp: Stamp | null;
  ending: string | null;
}

export type Event =
  | { type: "start" }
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

/** A guess this close (share of the length) needs no correction. */
export const CLOSE = 0.12;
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
      if (step.kind === "outside" && event.outside) {
        if (!step.within) return enter(run, run.index + 1);
        const took = Math.round(event.seconds);
        return took <= step.within
          ? answered(run, `Out in ${took} seconds. That's everybody safe, and the balloons too.`, true)
          : answered(run, `That took ${took} seconds. It should be ${step.within} at most, so the exits need better signs.`, false, `The way out took ${took} seconds, not ${step.within}.`);
      }
      return run;
    }

    case "ready":
      return run.moment === "walk" && step.kind === "ask" ? { ...run, moment: "question" } : run;

    case "answer": {
      if (run.moment === "reasons" && step.kind === "verdict") {
        const right = !!step.reasons[event.index]?.right;
        return finish(run, "returned", right ? step.endings.right : (step.endings.wrongReason ?? step.endings.wrong), right ? null : step.correction);
      }
      if (run.moment !== "question") return run;
      if (step.kind === "pick") return answered(run, step.answers[event.index].reply, null);
      if (step.kind !== "ask") return run;
      const answer: Answer = step.answers[event.index];
      return answered(run, answer.reply, !!answer.right, step.correction);
    }

    case "measure": {
      if (run.moment !== "question" || step.kind !== "measure") return run;
      const off = Math.abs(event.meters - event.actual) / event.actual;
      const length = `${event.actual.toFixed(2)} m`;
      const verdict = off <= SPOT_ON ? `${length}. You have a tape measure for an eye.` : off <= CLOSE ? `${length}, so you were close.` : `It's ${length}.`;
      return answered(run, `${verdict} ${step.then}`, off <= CLOSE, `${roomName(step)} is ${length} long, not ${event.meters.toFixed(2)} m.`);
    }

    case "give up":
      if (run.moment !== "walk" || step.kind !== "search") return run;
      return hasLooked(run) ? answered(run, step.reply, true) : { ...run, nudge: step.tooSoon };

    case "here": {
      if (run.moment !== "walk" || step.kind !== "stand") return run;
      const room = event.space ? step.rooms[event.space] : undefined;
      return room ? answered(run, room.reply, !!room.right, step.correction) : run;
    }

    case "decide":
      if (run.moment !== "question" || step.kind !== "verdict") return run;
      if (event.approve) return finish(run, "approved", step.approve ? step.endings.right : step.endings.wrong, step.approve ? null : step.correction);
      return step.approve ? finish(run, "returned", step.endings.wrong, step.correction) : { ...run, moment: "reasons" };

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

function answered(run: Run, text: string, right: boolean | null, correction = ""): Run {
  return { ...run, moment: "reply", nudge: null, reply: { text, right }, corrections: right === false ? [...run.corrections, correction] : run.corrections };
}

function finish(run: Run, stamp: Stamp, ending: string, correction: string | null): Run {
  return { ...run, moment: "result", stamp, ending, reply: null, corrections: correction ? [...run.corrections, correction] : run.corrections };
}
