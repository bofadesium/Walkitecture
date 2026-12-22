import { formatLength, type Units } from "./units";

/**
 * Whose eyes you see the plan through: the walker's height (stature, m). `null` is the default: the plan's own
 * body height (6 ft) on the desktop, and your real height in the headset.
 *
 * Presets are U.S. adult averages, 20 and older (CDC FastStats, Body Measurements, NHANES Aug 2021 – Aug 2023):
 * men 175.0 cm, women 161.3 cm. https://www.cdc.gov/nchs/fastats/body-measurements.htm
 */
export interface HeightPreset {
  id: string;
  /** Shown in front of the preset's height. */
  label: string;
  /** Stature in meters, or null for the default. */
  height: number | null;
}

export const HEIGHT_PRESETS: HeightPreset[] = [
  { id: "default", label: "Default", height: null },
  { id: "woman", label: "Average woman", height: 1.613 },
  { id: "man", label: "Average man", height: 1.75 },
];

/** Custom heights: the slider's range (m). */
export const MIN_HEIGHT = 1.0;
export const MAX_HEIGHT = 2.1;
/** Eyes sit about 12 cm below the top of the head (the plan's own 6 ft body has its eyes at 1.709 m). */
export const EYES_BELOW_TOP = 0.12;

const DEFAULT_HEIGHT = 6 * 0.3048; // the plan's own walker

const KEY = "walkitecture.height";

export function eyeHeightOf(height: number): number {
  return height - EYES_BELOW_TOP;
}

export function clampHeight(height: number): number {
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height));
}

/** The preset a height matches, or null for a custom height. */
export function presetOf(height: number | null): HeightPreset | null {
  return HEIGHT_PRESETS.find((preset) => preset.height === height) ?? null;
}

export function loadHeight(): number | null {
  try {
    const value = Number.parseFloat(localStorage.getItem(KEY) ?? "");
    return Number.isFinite(value) ? clampHeight(value) : null;
  } catch {
    return null;
  }
}

export function saveHeight(height: number | null): void {
  try {
    if (height === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(height));
  } catch {
    // private mode: not remembered
  }
}

/** A person's height: "175 cm" or "5′ 9″". */
export function formatHeight(height: number, units: Units): string {
  return units === "imperial" ? formatLength(height, units) : `${Math.round(height * 100)} cm`;
}

/** "Average man · 175 cm"; the default is the plan's 6 ft walker, or yourself in the headset. */
export function presetLabel(preset: HeightPreset, units: Units): string {
  if (preset.height === null) return `${preset.label} (${formatHeight(DEFAULT_HEIGHT, units)} · your own height in the headset)`;
  return `${preset.label} · ${formatHeight(preset.height, units)}`;
}
