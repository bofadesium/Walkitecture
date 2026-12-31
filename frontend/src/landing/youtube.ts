/*
 * The video on the front page, from YouTube. Only the video's own id goes here (the part after "watch?v=" or "youtu.be/"):
 * while it is empty, the section isn't shown.
 */
export const VIDEO_ID = "jf48NZezYP8";

/** A YouTube video's id, from its link or the id itself; null when it isn't one. */
export function videoId(link: string): string | null {
  if (/^[\w-]{11}$/.test(link)) return link;
  return /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})(?![\w-])/.exec(link)?.[1] ?? null;
}
