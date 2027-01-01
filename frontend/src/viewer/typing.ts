const NO_TEXT = ["radio", "checkbox", "range", "button", "submit"];

/**
 * Which key was pressed, by the names of `KeyboardEvent.code`. A letter is the one that is written on the key, as the page
 * shows it: on a German keyboard, Z lies where Y is on an English one, and on a French one A where Q is. Where the keys have
 * other letters than ours, their place counts. The number pad's digits and Enter are like the others.
 */
export function keyOf({ code, key }: Pick<KeyboardEvent, "code" | "key">): string {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (code.startsWith("Key") && /^[!-~]$/.test(key)) return key; // a comma, say, in the place of a letter
  if (code.startsWith("Numpad") && /^(\d|Enter)$/.test(key)) return key === "Enter" ? key : `Digit${key}`;
  return code;
}

/** Whether a key pressed here goes into a text field or a menu, and isn't meant for the plan. */
export function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !NO_TEXT.includes(target.type);
  return target instanceof HTMLElement && (target.isContentEditable || target.matches("textarea, select"));
}
