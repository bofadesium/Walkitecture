import { type ReactNode, useMemo } from "react";
import type { SceneResponse } from "../../viewer/types";
import type { Correction, LevelId, Outcome, Stamp } from "../career/career";
import JobSheet, { usePlanSize } from "../career/JobSheet";
import Settled from "../career/Settled";
import Stakes from "../career/Stakes";
import type { Work } from "../career/work";
import { Floor } from "../floor";
import PlanMap from "../PlanMap";
import type { Client } from "./clients";

/** What a check came to. */
export interface Checked {
  corrections: Correction[];
  stamp: Stamp;
  outcome: Outcome;
}

interface Props {
  client: Client;
  work: Work;
  /** The plan as it is now. */
  scene: SceneResponse | null;
  /** Null before the work begins. */
  checked: Checked | null;
  /** They have drawn on it before. */
  begun: boolean;
  compact: boolean;
  headset: ReactNode;
  onStart(level?: LevelId): void;
  onBack(): void;
}

/** A client's sheet: what they want before the work, and what Ines says to it once it is handed in. */
export default function ClientSheet({ client, work, scene, checked, begun, compact, headset, onStart, onBack }: Props) {
  const floor = useMemo(() => scene && new Floor(scene), [scene]);
  const size = usePlanSize(compact, !checked);
  const passed = checked?.stamp === "approved";
  // Before the work begins it is a small picture on a phone, too small for the names of the rooms.
  const plan = floor && <PlanMap floor={floor} {...size} names={!compact || !!checked} label={checked ? "Your plan" : "The plan so far"} />;
  return (
    <JobSheet title={client.title} plan={plan} stamp={checked?.stamp}>
      {checked ? (
        <>
          <p className="job-ending">{passed ? client.endings.passed : client.endings.failed}</p>
          <Settled {...checked} work={work} again={{ label: passed ? "Keep drawing" : "Back to the drawing board", onClick: onBack }} />
        </>
      ) : (
        <>
          <p>{client.brief}</p>
          <p>There is a list of what they want. Draw a plan that has it, and Ines checks it.</p>
          <Stakes work={work} go={begun ? "Go on drawing" : "Start drawing"} waiting={floor ? null : "Unrolling the plan…"} headset={headset} onStart={onStart} />
        </>
      )}
    </JobSheet>
  );
}
