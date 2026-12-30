import { RetryStrategy, Tools, WebRequest } from "@babylonjs/core";
import { notNow } from "../../api/client";

/** How often a model or a picture is asked for again, and after how many ms: twice as long every time. */
const TRIES = 8;
const WAIT = { first: 500, longest: 8000 };
/** What a wall has when its picture never comes: a light gray pixel. Babylon.js would paint it with red and black squares. */
const PLAIN = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mPYsmULAAQ8Ah3EvDrLAAAAAElFTkSuQmCC";
/** For files from elsewhere, such as the models of a headset's controllers: there are others to use instead. */
const elsewhere = RetryStrategy.ExponentialBackoff();

/**
 * Asks again for our models and pictures when they are refused for the moment, as by a tunnel that is busy with other visitors.
 * Babylon.js itself gives up on them at once: one bumped into furniture that wasn't there, in rooms of red and black squares.
 */
export function waitForFiles(): void {
  Tools.DefaultRetryStrategy = (url, request, tries) => {
    if (new URL(url, location.href).origin !== location.origin) return elsewhere(url, request, tries);
    if (tries >= TRIES || !notNow(request.status)) return -1;
    return Math.min(WAIT.first * 2 ** tries, WAIT.longest) * (0.75 + Math.random() / 2); // not all of them at the same moment
  };
  // Babylon.js only loads pictures in the same way when there is something to do with every request.
  if (!WebRequest.IsCustomRequestAvailable) WebRequest.CustomRequestModifiers.push(() => {});
  Tools.fallbackTexture = PLAIN;
}
