// Which key was pressed, on keyboards from different countries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyOf } from "../src/viewer/typing.ts";

const pressed = (key, code) => keyOf({ key, code });

test("a letter is the one that is written on the key", () => {
  assert.equal(pressed("z", "KeyZ"), "KeyZ");
  assert.equal(pressed("z", "KeyY"), "KeyZ", "a German keyboard: undo isn't redo");
  assert.equal(pressed("Y", "KeyZ"), "KeyY", "with Shift, too");
  assert.equal(pressed("a", "KeyQ"), "KeyA", "a French keyboard: a step to the left doesn't open the template");
  assert.equal(pressed("m", "Semicolon"), "KeyM");
  assert.equal(pressed(",", "KeyM"), ",", "and what lies in the place of M there is no M");
});

test("where keys have other letters than ours, their place counts", () => {
  assert.equal(pressed("я", "KeyZ"), "KeyZ");
  assert.equal(pressed("ц", "KeyW"), "KeyW");
  assert.equal(pressed("Dead", "KeyE"), "KeyE");
});

test("the number pad's digits and Enter are like the others", () => {
  assert.equal(pressed("2", "Numpad2"), "Digit2");
  assert.equal(pressed("ArrowDown", "Numpad2"), "Numpad2", "without Num Lock, it isn't a digit");
  assert.equal(pressed("Enter", "NumpadEnter"), "Enter");
  assert.equal(pressed("&", "Digit1"), "Digit1", "a French keyboard has its digits above other signs");
  for (const code of ["Space", "Escape", "ArrowLeft", "Delete", "ShiftLeft"]) assert.equal(pressed(code === "Space" ? " " : code, code), code);
});
