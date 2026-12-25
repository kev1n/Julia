/** One answer index.html asked for while the app's code was still downloading. */
export interface EarlyRequest {
  readonly url: string;
  readonly at: number;
  readonly response: Promise<Response | null>;
  /** How many callers startup has for it. */
  readonly readers: number;
  /** How many of them have not read it yet. */
  uses: number;
  settled?: boolean;
}

// Startup reads these within a second or two. Later calls want the server's current answer.
const EARLY_ANSWER_MAX_AGE_MS = 5_000;

function takeEarlyRequest(input: RequestInfo | URL, init?: RequestInit): EarlyRequest | undefined {
  const early = window.t3EarlyRequests;
  if (early === undefined || (init?.method ?? "GET") !== "GET" || init?.cache === "no-store") {
    return undefined;
  }
  if (input instanceof Request) return undefined;
  const url = new URL(input, window.location.href).href;
  const request = early.find((entry) => entry.url === url && entry.uses > 0);
  if (request === undefined) return undefined;
  if (performance.now() - request.at > EARLY_ANSWER_MAX_AGE_MS) return undefined;
  // A second caller may be hedging the first, so it never waits on the same open request.
  if (request.uses < request.readers && request.settled !== true) return undefined;
  request.uses -= 1;
  return request;
}

/**
 * `fetch`, answered from index.html's early requests where one matches. A failed early request
 * falls back to a real one, so callers see the same errors and retries as without it.
 */
export const fetchWithEarlyAnswers: typeof globalThis.fetch = async (input, init) => {
  const response = await takeEarlyRequest(input, init)?.response;
  if (response?.ok === true) return response.clone();
  return globalThis.fetch(input, init);
};
