import { formatLength, inUnits, type Units } from "../../viewer/units.ts";
import type { Board } from "../../viewer/xrBoard";
import { type Event, hasLooked, type Run, stepOf } from "./run.ts";

/** What the board in front of someone in a headset says, and what each of its answers does. */
export interface Asking {
  board: Board;
  events: (Event | null)[];
}

/** The same moment as on the page, for a headset: there the answers are picked with the trigger. */
export function boardFor(run: Run, units: Units, actual: number | null, here: string | null): Asking | null {
  const step = stepOf(run);
  const say = (text: string) => inUnits(text, units);
  const asking = (title: string, lines: string[], choices: [string, Event | null][] = []): Asking => ({
    board: { title: say(title), lines: lines.map(say), choices: choices.length ? choices.map(([label]) => say(label)) : undefined },
    events: choices.map(([, event]) => event),
  });
  switch (run.moment) {
    case "brief":
      return asking(run.job.title, [run.job.brief], [["Start walking", { type: "start" }]]);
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
      return asking(run.stamp === "approved" ? "Approved" : "Sent back", [run.ending!, "Take the headset off to see your plan."], []);
  }
}
