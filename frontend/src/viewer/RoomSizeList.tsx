import type { RoomSize } from "./roomSizes";
import { formatLength, type Units } from "./units";

/** What to know about a room whose length and width aren't simply those of a rectangle. */
function note(room: RoomSize): string | null {
  if (room.length === null) return "not closed in by walls";
  if (room.openTo.length) return `one open area with ${room.openTo.join(", ")}`;
  return room.irregular ? "not a rectangle: widest points" : null;
}

/** Length, width and height of every room, as a list. */
export default function RoomSizeList({ rooms, units }: { rooms: RoomSize[]; units: Units }) {
  const { height, heightAssumed } = rooms[0]; // one wall height for the whole plan
  const side = (meters: number | null) => (meters === null ? "–" : formatLength(meters, units));
  return (
    <div className="room-sizes" tabIndex={0} role="region" aria-label="Room sizes">
      <table>
        <thead>
          <tr>
            <th scope="col">Room</th>
            <th scope="col">Length</th>
            <th scope="col">Width</th>
            <th scope="col">Height</th>
          </tr>
        </thead>
        <tbody>
          {rooms
            .filter((room) => !room.repeated)
            .map((room) => (
              <tr key={room.id}>
                <th scope="row">
                  {room.name}
                  {note(room) && <small>{note(room)}</small>}
                </th>
                <td>{side(room.length)}</td>
                <td>{side(room.width)}</td>
                <td>
                  {side(height)}
                  {heightAssumed && "*"}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      <p>Length and width are between the walls.</p>
      {heightAssumed && <p>* Assumed: floor plans don't give a wall height, so every plan starts at {side(height)}.</p>}
    </div>
  );
}
