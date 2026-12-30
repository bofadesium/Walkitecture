import { useEffect, useState } from "react";
import type { Building, EditCommand } from "../api/schema";
import { type OpeningSelection, type Selection, titleCase, wallLength } from "./selection";
import { formatLength, formatShort, type Units, useUnits } from "../viewer/units";
import { TOUCH, useMediaQuery } from "../viewer/useMediaQuery";

interface Props {
  model: Building;
  selection: Selection | null;
  busy: boolean;
  onEdit(command: EditCommand): void;
  onUndo(): void;
  onClearSelection(): void;
}

const CEILING_MIN = 2.1;
const CEILING_MAX = 6.0;
const WALL_STEP = { metric: 0.25, imperial: 10 * 0.0254 }; // m per "move wall" click: 25 cm or 10 in

/** Sliders and buttons that call the same allowlisted edit operations the AI uses. */
export default function EditPanel({ model, selection, busy, onEdit, onUndo, onClearSelection }: Props) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h3>Edit</h3>
        <button onClick={onUndo} disabled={busy} title="Revert the latest change">
          Undo
        </button>
      </header>
      <SelectionEditor selection={selection} busy={busy} onEdit={onEdit} onClear={onClearSelection} />
      <CeilingEditor model={model} busy={busy} onEdit={onEdit} />
      <div className="field">
        <span className="label">All windows</span>
        <div className="row">
          <button disabled={busy} onClick={() => onEdit({ operation: "resize_windows", targetId: null, parameters: { factor: 0.8 } })}>
            20% narrower
          </button>
          <button disabled={busy} onClick={() => onEdit({ operation: "resize_windows", targetId: null, parameters: { factor: 1.2 } })}>
            20% wider
          </button>
        </div>
      </div>
    </section>
  );
}

function SelectionEditor({
  selection,
  busy,
  onEdit,
  onClear,
}: {
  selection: Selection | null;
  busy: boolean;
  onEdit(command: EditCommand): void;
  onClear(): void;
}) {
  const units = useUnits();
  const touch = useMediaQuery(TOUCH);
  if (!selection) {
    return <p className="muted">{touch ? "Tap" : "Click"} a window, a wall or a piece of furniture to change it.</p>;
  }
  return (
    <div className="selection">
      <div className="row">
        <strong>{selectionTitle(selection, units)}</strong>
        <span className="spacer" />
        <button className="link" onClick={onClear}>
          Done
        </button>
      </div>
      {selection.kind === "window" && <WindowEditor selection={selection} busy={busy} onEdit={onEdit} />}
      {selection.kind === "door" && (
        <p className="muted">
          {formatLength(selection.opening.width, units)} wide and {formatLength(selection.opening.height, units)} high. A door's size
          can't be changed yet.
        </p>
      )}
      {selection.kind === "wall" && (
        <>
          <p className="muted">
            {formatLength(wallLength(selection.wall), units)} long and {formatShort(selection.wall.thickness, units)} thick
          </p>
          <span className="label">Move it by {formatShort(WALL_STEP[units], units)}</span>
          <div className="row">
            <button
              disabled={busy}
              onClick={() => onEdit({ operation: "move_selected_wall", targetId: selection.id, parameters: { offset: -WALL_STEP[units] } })}
            >
              One way
            </button>
            <button
              disabled={busy}
              onClick={() => onEdit({ operation: "move_selected_wall", targetId: selection.id, parameters: { offset: WALL_STEP[units] } })}
            >
              The other way
            </button>
          </div>
          <p className="hint">Only a wall that touches no other wall can move.</p>
          <DeleteButton busy={busy} label="Delete wall" onDelete={() => onEdit(deleteCommand(selection)!)} />
        </>
      )}
      {selection.kind === "furniture" && (
        <>
          <p className="muted">
            {formatLength(selection.furniture.width, units)} × {formatLength(selection.furniture.depth, units)}
            {selection.furniture.sourceBlock ? `, called “${selection.furniture.sourceBlock}” in the drawing` : ""}
          </p>
          <DeleteButton busy={busy} label={`Delete ${selection.furniture.category}`} onDelete={() => onEdit(deleteCommand(selection)!)} />
        </>
      )}
    </div>
  );
}

/** The edit that deletes a selected wall or piece of furniture (null for windows and doors). */
export function deleteCommand(selection: Selection | null): EditCommand | null {
  if (selection?.kind === "wall") return { operation: "delete_wall", targetId: selection.id, parameters: {} };
  if (selection?.kind === "furniture") return { operation: "delete_furniture", targetId: selection.id, parameters: {} };
  return null;
}

function DeleteButton({ busy, label, onDelete }: { busy: boolean; label: string; onDelete(): void }) {
  return (
    <div className="row">
      <button className="danger" disabled={busy} onClick={onDelete} title="Or press Delete">
        {label}
      </button>
      <span className="hint">Undo brings it back.</span>
    </div>
  );
}

function WindowEditor({
  selection,
  busy,
  onEdit,
}: {
  selection: OpeningSelection;
  busy: boolean;
  onEdit(command: EditCommand): void;
}) {
  const units = useUnits();
  const current = selection.opening.width;
  const max = Math.max(current, Math.min(wallLength(selection.wall) - 0.2, 8));
  const [width, setWidth] = useState(current);
  useEffect(() => {
    if (!busy) setWidth(current); // also after a change that wasn't possible
  }, [current, selection.id, busy]);

  const commit = () => {
    if (Math.abs(width - current) > 0.005) {
      onEdit({ operation: "resize_selected_window", targetId: selection.id, parameters: { width: round(width) } });
    }
  };
  const factor = (f: number) =>
    onEdit({ operation: "resize_selected_window", targetId: selection.id, parameters: { factor: f } });

  return (
    <>
      <label className="field">
        <span className="label">
          Width <span className="muted">{formatLength(width, units)}</span>
        </span>
        <input
          type="range"
          min={0.3}
          max={round(max)}
          step={0.05}
          value={width}
          disabled={busy}
          onChange={(e) => setWidth(Number(e.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
        />
      </label>
      <div className="row">
        <button disabled={busy} onClick={() => factor(0.75)}>
          25% narrower
        </button>
        <button disabled={busy} onClick={() => factor(1.25)}>
          25% wider
        </button>
        <button disabled={busy} onClick={() => factor(1.5)}>
          50% wider
        </button>
      </div>
      <p className="muted">
        {formatLength(selection.opening.height, units)} high, {formatLength(selection.opening.sillHeight ?? 0, units)} above the floor
      </p>
    </>
  );
}

function CeilingEditor({ model, busy, onEdit }: { model: Building; busy: boolean; onEdit(command: EditCommand): void }) {
  const units = useUnits();
  const current = model.ceilingHeight;
  const [height, setHeight] = useState(current);
  useEffect(() => {
    if (!busy) setHeight(current); // also after a change that wasn't possible
  }, [current, busy]);
  const commit = () => {
    if (Math.abs(height - current) > 0.005) {
      onEdit({ operation: "set_ceiling_height", targetId: null, parameters: { height: round(height) } });
    }
  };
  return (
    <label className="field">
      <span className="label">
        Ceiling height <span className="muted">{formatLength(height, units)}</span>
      </span>
      <input
        type="range"
        min={CEILING_MIN}
        max={CEILING_MAX}
        step={0.05}
        value={height}
        disabled={busy}
        onChange={(e) => setHeight(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
      />
    </label>
  );
}

function selectionTitle(selection: Selection, units: Units): string {
  switch (selection.kind) {
    case "window":
      return `Window, ${formatLength(selection.opening.width, units)} wide`;
    case "door":
      return "Door";
    case "wall":
      return "Wall";
    case "furniture":
      return titleCase(selection.furniture.category);
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
