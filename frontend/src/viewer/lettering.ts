/** The site's typeface (--font in styles.css), for text that is drawn into the 3D view: labels, boards and cards. */
const FACES = 'Futura, "Futura PT", Jost, "Century Gothic", "Avenir Next", system-ui, sans-serif';

type Weight = 400 | 500 | 700;

/** A canvas font. */
export function lettering(px: number, weight: Weight = 400): string {
  return `${weight} ${Math.round(px)}px ${FACES}`;
}

/** Resolves once the typeface has arrived, or won't: what was drawn before that has to be drawn again. */
export async function lettered(): Promise<void> {
  await Promise.allSettled(([400, 500, 700] as const).map((weight) => document.fonts.load(lettering(16, weight))));
}
