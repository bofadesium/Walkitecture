import { formatLength, inUnits, type Units } from "../../viewer/units.ts";
import type { Board } from "../../viewer/xrBoard";
import { type Career, FULL, isOn, levelOf, LEVELS, type Outcome, pointsOf } from "../career/career.ts";
import { dollars } from "../career/pay.ts";
import { type Event, hasLooked, type Run, stepOf } from "./run.ts";

/** What the board in front of someone in a headset says, and what each of its answers does. */
export interface Asking {
  board: Board;
  events: (Event | null)[];
}

interface Situation {
  units: Units;
  /** The length to judge (m), while that is the question. */
  actual: number | null;
  /** The room they are in. */
  here: string | null;
  career: Career | null;
  /** What came of the job, once it is done. */
  outcome: Outcome | null;
}

/** The same moment as on the page, for a headset: there the answers are picked with the trigger. */
export function boardFor(run: Run, { units, actual, here, career, outcome }: Situation): Asking | null {
  const step = stepOf(run);
  const say = (text: string) => inUnits(text, units);
  const asking = (title: string, lines: string[], choices: [string, Event | null][] = []): Asking => ({
    board: { title: say(title), lines: lines.map(say), choices: choices.length ? choices.map(([label]) => say(label)) : undefined },
    events: choices.map(([, event]) => event),
  });
  switch (run.moment) {
    case "brief":
      if (isOn(career)) return asking(run.job.title, [run.job.brief], [["Start walking", { type: "start" }]]);
      return asking(
        run.job.title,
        [run.job.brief, "Pick a level to start. A plan that doesn't pass costs a life."],
        LEVELS.map(({ id, name, pass, lives }) => [`${name}: ${pass} points to pass, ${lives} lives`, { type: "start", level: id }]),
      );
    case "walk":
      if (step.kind === "stand" && here && step.rooms[here]) {
        return asking(`Is ${step.rooms[here].label} the one?`, [step.say], [[step.confirm, { type: "here", space: here }], ["Keep looking", null]]);
      }
      if (step.kind === "search" && hasLooked(run)) {
        return asking("Did you find a way in?", [step.say], [[step.giveUp, { type: "give up" }], ["Keep looking", null]]);
      }
      if (step.kind === "ask" && step.ready) return asking(step.goal, [step.say], [[step.ready, { type: "ready" }]]);
      return asking(step.goal, [step.say]);
    case "question":
      if (step.kind === "measure" && actual) {
        // No ruler to drag in there: three lengths to choose from, the right one in another place in every job.
        const place = run.job.id.length % 3;
        const lengths = [0, 1, 2].map((i) => actual * (1 + (i - place) * 0.3));
        return asking(step.question, [step.say], lengths.map((meters) => [formatLength(meters, units), { type: "measure", meters, actual }]));
      }
      if (step.kind === "verdict") {
        return asking(step.question, [step.say], [["Approve it", { type: "decide", approve: true }], ["Send it back", { type: "decide", approve: false }]]);
      }
      if (step.kind === "ask" || step.kind === "pick") {
        return asking(step.question, [step.say], step.answers.map(({ label }, index) => [label, { type: "answer", index }]));
      }
      return null;
    case "reasons":
      return step.kind === "verdict" ? asking("What's wrong with it?", [], step.reasons.map(({ label }, index) => [label, { type: "answer", index }])) : null;
    case "reply":
      return asking("Ines", [run.reply!.text], [["Go on", { type: "next" }]]);
    case "result":
      return asking(run.stamp === "approved" ? "Approved" : "Sent back", [run.ending!, ...settled(run, career, outcome), "Take the headset off to see your plan."]);
  }
}

/** What a finished job comes to. */
function settled(run: Run, career: Career | null, outcome: Outcome | null): string[] {
  if (!career || !outcome) return [];
  const score = `${pointsOf(run.corrections)} of ${FULL} points`;
  switch (outcome.kind) {
    case "paid":
      return [`${score}. You earned ${dollars(outcome.dollars)}.`];
    case "practice":
      return [`${score}. You were paid for this one before.`];
    case "failed":
      return [`${score}, and it takes ${levelOf(career.level).pass}. ${career.lives ? `You lost a life: ${career.lives} left.` : "That was your last life."}`];
  }
}
