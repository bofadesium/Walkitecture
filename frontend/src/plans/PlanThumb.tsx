import { useEffect, useRef, useState } from "react";
import { untilAnswered } from "../api/client";
import * as endpoints from "../api/endpoints";
import { linesOf, type PlanLines } from "../play/floor";
import { Drawing, paper } from "../play/PlanMap";
import "../play/play.css";

/** About how large it is shown (px): its lines are one pixel wide then. */
const SHOWN = { width: 300, height: 190 };
const SOON = "300px"; // from here to the visible part of the page, it begins to load

/** A plan as line work. Each is a request of its own, so it waits until the plan comes into view. */
export default function PlanThumb({ id }: { id: string }) {
  const place = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<PlanLines | null>(null);
  useEffect(() => {
    let wanted = true;
    const watch = new IntersectionObserver(
      (seen) => {
        if (!seen.some(({ isIntersecting }) => isIntersecting)) return;
        watch.disconnect();
        const over = () => !wanted;
        untilAnswered(() => endpoints.getScene(id), over).then((scene) => wanted && setLines(linesOf(scene)), () => {}); // the sheet stays empty
      },
      { rootMargin: SOON },
    );
    watch.observe(place.current!);
    return () => {
      wanted = false;
      watch.disconnect();
    };
  }, [id]);
  const box = lines && paper(lines);
  return (
    <div className="plan-thumb" ref={place}>
      {lines && box && (
        <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} aria-hidden>
          <Drawing lines={lines} px={Math.max(box.w / SHOWN.width, box.h / SHOWN.height)} />
        </svg>
      )}
    </div>
  );
}
