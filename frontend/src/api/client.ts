import type { Problem } from "./schema";

const TOKEN_KEY = "walkitecture.token";

/** Error body of every failed API call: {"error": {"code", "message", "problems"}}. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly problems: Problem[] = [],
  ) {
    super(message);
  }

  /** Message plus the validation problems, for display. */
  get details(): string {
    const extra = this.problems.map((p) => p.message).filter((m) => m && m !== this.message);
    return [this.message, ...extra].join(" ");
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the session simply won't persist */
  }
}

/** Whether an answer (its HTTP status) means "not now": no connection, a server that is starting again, or a tunnel with too much to do. */
export function notNow(status: number): boolean {
  return [0, 408, 429].includes(status) || status >= 500;
}

const TRY_AGAIN = { first: 1000, last: 15_000 }; // ms until the next try, twice as long every time

/** Asks the server, and asks again for as long as it doesn't answer. `over`: nobody is waiting for it any more. */
export async function untilAnswered<T>(ask: () => Promise<T>, over: () => boolean, onWait?: () => void): Promise<T> {
  for (let wait = TRY_AGAIN.first; ; wait = Math.min(2 * wait, TRY_AGAIN.last)) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof ApiError && notNow(error.status)) || over()) throw error;
      onWait?.();
      await new Promise((done) => setTimeout(done, wait));
      if (over()) throw error;
    }
  }
}

/** Called when the server rejects our token (expired / user deleted). Set by AuthProvider. */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

type Query = Record<string, string | number | boolean | undefined>;

interface RequestOptions {
  method?: string;
  query?: Query;
  json?: unknown;
  form?: FormData;
  /** Don't treat 401 as an expired session (login/register forms). */
  anonymous?: boolean;
}

export async function api<T>(path: string, { method = "GET", query, json, form, anonymous }: RequestOptions = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token && !anonymous) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }

  let response: Response;
  try {
    response = await fetch(url, { method, headers, body });
  } catch {
    throw new ApiError(0, "network_error", "Cannot reach the server. Check your connection and try again.");
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const data = text ? safeJson(text) : null;
  if (data === undefined) {
    // Not from our server: a proxy's own page, as when the server behind it is starting again.
    throw new ApiError(response.ok ? 502 : response.status, "bad_response", unreadable(response.status));
  }
  if (!response.ok) {
    const err = (data as { error?: { code?: string; message?: string; problems?: Problem[] } } | null)?.error;
    const detail = (data as { detail?: unknown } | null)?.detail;
    const message = err?.message ?? (typeof detail === "string" ? detail : `Request failed (HTTP ${response.status}).`);
    // An answer to a login that has been replaced since says nothing about the new one.
    if (response.status === 401 && !anonymous && token === getToken()) onUnauthorized?.();
    throw new ApiError(response.status, err?.code ?? `http_${response.status}`, message, err?.problems ?? []);
  }
  return data as T;
}

/** What a JSON text says; undefined when it isn't one. */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function unreadable(status: number): string {
  if (status === 413) return "That is too large for the server.";
  if (status === 429) return "Too many requests at once. Try again in a minute.";
  return "The server isn't answering right now. Try again in a minute.";
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.details;
  if (error instanceof Error) return error.message;
  return String(error);
}
