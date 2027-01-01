import { useSyncExternalStore } from "react";

/**
 * The units every measurement in the viewer is shown in. The plan itself is always in meters; this only changes
 * how lengths are written. Remembered in the browser; the first time, countries that use feet get feet.
 */
export type Units = "metric" | "imperial";

const KEY = "walkitecture.units";
const INCH = 0.0254; // m
const SQUARE_FOOT = 0.3048 * 0.3048; // m²
const IMPERIAL_REGIONS = new Set(["US", "LR", "MM"]);

let current: Units = load();
const listeners = new Set<() => void>();

function load(): Units {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "metric" || saved === "imperial") return saved;
  } catch {
    // private mode: not remembered
  }
  try {
    return IMPERIAL_REGIONS.has(new Intl.Locale(navigator.language).region ?? "") ? "imperial" : "metric";
  } catch {
    return "metric";
  }
}

export function getUnits(): Units {
  return current;
}

export function setUnits(units: Units): void {
  if (units === current) return;
  current = units;
  try {
    localStorage.setItem(KEY, units);
  } catch {
    // private mode: not remembered
  }
  for (const listener of [...listeners]) listener();
}

export function toggleUnits(): void {
  setUnits(current === "metric" ? "imperial" : "metric");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The chosen units, for components that show measurements. */
export function useUnits(): Units {
  return useSyncExternalStore(subscribe, getUnits);
}

/** "3.05 m" or "10′ 0″" (to the nearest inch). */
export function formatLength(meters: number, units: Units): string {
  if (units === "metric") return `${meters.toFixed(2)} m`;
  const inches = Math.round(meters / INCH);
  return `${Math.floor(inches / 12)}′ ${inches % 12}″`;
}

/** Small sizes such as a wall's thickness: "15 cm" or "6″" (to the nearest half inch). */
export function formatShort(meters: number, units: Units): string {
  return units === "metric" ? `${Math.round(meters * 100)} cm` : `${Math.round((meters / INCH) * 2) / 2}″`;
}

/** "5.85 × 3.90 m" or "19′ 2″ × 12′ 10″": length, then width. */
export function formatSides(length: number, width: number, units: Units): string {
  if (units === "metric") return `${length.toFixed(2)} × ${width.toFixed(2)} m`;
  return `${formatLength(length, units)} × ${formatLength(width, units)}`;
}

/** Lengths written out by the server ("0.90 m", "2.1-6.0 m", "30 cm", "12 m²"), which are always metric. */
const WRITTEN = /(?<![\w.])(?:(\d+(?:\.\d+)?)(\s*[-–x×]\s*))?(\d+(?:\.\d+)?) ?(m²|cm|m|meters?)(?![\w²])/g;

/** A message from the server with its measurements in the chosen units. */
export function inUnits(text: string, units: Units): string {
  if (units === "metric") return text.replace(/(?<![\w.+-])0\.00 m(?![\w²])/g, "less than 1 cm");
  return text.replace(WRITTEN, (_, first: string | undefined, between: string | undefined, second: string, unit: string) => {
    const convert = (value: string) => {
      if (unit === "m²") return String(Math.round(Number(value) / SQUARE_FOOT));
      if (unit === "cm") return formatShort(Number(value) / 100, units);
      const length = formatLength(Number(value), units);
      return length === "0′ 0″" ? "less than 1″" : length;
    };
    const range = first === undefined ? "" : `${convert(first)}${between?.trim() === "-" ? " – " : between}`;
    return `${range}${convert(second)}${unit === "m²" ? " ft²" : ""}`;
  });
}
