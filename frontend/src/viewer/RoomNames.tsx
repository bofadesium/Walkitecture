import { useEffect, useRef } from "react";
import type { Viewer } from "./engine";
import { type ShownSizes, sizeLines } from "./load/labels";
import { NameSpots, reachOf } from "./nameSpots";
import type { Point, RoomSize } from "./roomSizes";
import type { SceneResponse } from "./types";
import type { Units } from "./units";

/** What a room shows of its name and sizes, best first: the first that covers at most this share of anything. */
const CHOICES = [
  { shows: "all", covers: 0.04 },
  { shows: "name", covers: 0.04 },
  { shows: "all", covers: 0.2 },
  { shows: "name", covers: 0.45 },
  { shows: "small", covers: 1 },
] as const;
type Shows = (typeof CHOICES)[number]["shows"];

const ZOOMED = 0.05; // of the scale: from this change on, the names look for their place again
const STILL = 160; // ms without a move of the camera: they do then, too

interface Text {
  room: RoomSize;
  element: HTMLElement;
  /** Width and height (CSS px) of each way to show it. */
  size: Record<Shows, Point>;
}

interface Props {
  viewer: Viewer | null;
  /** The plan that the rooms were measured in. */
  scene: SceneResponse | null;
  rooms: RoomSize[];
  units: Units;
  sizes: ShownSizes;
}

/**
 * The rooms' names and sizes on the plan seen from above. They are ordinary text over the picture, as sharp as the rest of the
 * page, and lie on the free floor of their rooms. Walking and in the headset, they hang in the rooms (load/labels.ts).
 */
export default function RoomNames({ viewer, scene, rooms, units, sizes }: Props) {
  const box = useRef<HTMLDivElement>(null);
  /** Where each name lies on the floor, by room: it stays there for as long as that is a good place. */
  const places = useRef(new Map<string, Point>());

  useEffect(() => {
    const element = box.current;
    if (!viewer || !scene || !element || !rooms.length) return;
    const spots = new NameSpots(rooms, scene.babylon);
    let texts: Text[] = [];
    let seen = "";
    let scale = 0;
    let settleAt = 0;

    const settle = () => {
      const picture = spots.look(viewer.sight());
      for (const { room, element, size } of texts) {
        const near = viewer.project(places.current.get(room.id) ?? room.spot);
        const reach = reachOf(room) * scale;
        const found = CHOICES.map(({ shows, covers }) => ({ shows, covers, spot: picture.find(room.id, ...size[shows], near, reach) }));
        const best = found.find(({ covers, spot }) => spot && spot.covers <= covers);
        element.dataset.shows = best?.shows ?? "nothing"; // too small for its name: zooming in helps
        if (best) places.current.set(room.id, best.spot!.floor);
        else places.current.delete(room.id);
      }
    };

    const follow = () => {
      element.hidden = !viewer.openPlan;
      if (element.hidden) return;
      const [origin, east, north] = [viewer.project([0, 0]), viewer.project([1, 0]), viewer.project([0, 1])];
      const now = [...origin, ...east, ...north].map((v) => v.toFixed(1)).join();
      const time = performance.now();
      const moved = now !== seen;
      if (!moved && (!settleAt || time < settleAt)) return;
      const wide = Math.hypot(east[0] - origin[0], east[1] - origin[1]);
      const zoomed = Math.abs(wide / scale - 1) > ZOOMED;
      if (zoomed || !moved) {
        scale = wide;
        settle();
      }
      settleAt = moved ? time + STILL : 0;
      seen = now;
      for (const { room, element, size } of texts) {
        const place = places.current.get(room.id);
        if (!place) continue;
        const [x, y] = viewer.project(place);
        const [width, height] = size[element.dataset.shows as Shows];
        element.style.transform = `translate(${Math.round(x - width / 2)}px, ${Math.round(y - height / 2)}px)`;
      }
    };

    const measure = () => {
      element.hidden = false;
      texts = [...element.children].map((child) => {
        const one = child as HTMLElement;
        const sizeAs = (shows: Shows): Point => {
          one.dataset.shows = shows;
          return [one.offsetWidth, one.offsetHeight];
        };
        const size = { small: sizeAs("small"), name: sizeAs("name"), all: sizeAs("all") };
        return { room: rooms.find(({ id }) => id === one.dataset.room)!, element: one, size };
      });
      seen = "";
      scale = 0;
    };
    measure();
    // The site's typeface may arrive after the plan.
    let alive = true;
    void document.fonts.ready.then(() => alive && measure());
    const observer = viewer.scene.onAfterRenderObservable.add(follow);
    return () => {
      alive = false;
      viewer.scene.onAfterRenderObservable.remove(observer);
    };
  }, [viewer, scene, rooms, units, sizes]);

  if (sizes === "hidden") return null;
  return (
    <div className="room-names" ref={box}>
      {rooms
        .filter((room) => !room.repeated)
        .map((room) => (
          <div key={room.id} data-room={room.id} className="room-name">
            <strong>{room.name}</strong>
            {sizeLines(room, units, sizes === "all" ? "sides" : sizes).map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        ))}
    </div>
  );
}
