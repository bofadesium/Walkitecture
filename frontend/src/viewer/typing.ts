const NO_TEXT = ["radio", "checkbox", "range", "button", "submit"];

/** Whether a key pressed here goes into a text field or a menu, and isn't meant for the plan. */
export function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !NO_TEXT.includes(target.type);
  return target instanceof HTMLElement && (target.isContentEditable || target.matches("textarea, select"));
}
