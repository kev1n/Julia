// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- This native boundary runs one osascript process, up to a time of the clock that both share.
/**
 * Fork: sends one direct message through the user's own Discord app, for a page that asks for it
 * (FORK.md "Outside pages"). The page only names an attempt. Its text and its conversation come from
 * the page's own server, for the attempt's one-use token, and the server hears how it ended.
 */
import * as NodeChildProcess from "node:child_process";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { JXA_STDIN_ARGS, sendJxaScript } from "../electron/MacJxa.ts";
import steps from "./discordSend.jxa.js?raw";

const DISCORD_APP = "com.hnc.Discord";
const SERVER_MS = 10_000;
/**
 * From before the claim is asked for until the last moment at which Enter is pressed. The page shows
 * "Sending" for this, `END_MS` and `SERVER_MS` together, so a change here is one of its contract.
 */
const ENTER_MS = 30_000;
/** What the script gets after that to end before it is stopped. */
const END_MS = 5_000;

export interface DiscordAttempt {
  readonly attemptId: string;
  readonly token: string;
}

/** What a page hands over by going to `t3code-page://discord-send`; null for any other address. */
export function discordAttempt(href: string): DiscordAttempt | null {
  const url = URL.parse(href);
  if (url?.protocol !== "t3code-page:" || url.host !== "discord-send") return null;
  const attemptId = url.searchParams.get("attempt");
  const token = url.searchParams.get("token");
  return attemptId && token ? { attemptId, token } : null;
}

const Claim = Schema.Struct({
  channelId: Schema.String.check(Schema.isPattern(/^\d+$/)),
  body: Schema.String.check(Schema.isPattern(/\S/)),
});
const decodeClaim = Schema.decodeUnknownPromise(Claim);
const Refusal = Schema.Struct({ error: Schema.String });
const isRefusal = Schema.is(Refusal);

const Outcome = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("aborted"), detail: Schema.String }),
  Schema.Struct({ outcome: Schema.Literal("submitted") }),
]);
/** `unknown`: the typing broke off, so nobody can say whether Enter was pressed. */
type Result = typeof Outcome.Type | { readonly outcome: "unknown"; readonly detail: string };
const decodeOutcome = Schema.decodeUnknownSync(Schema.fromJsonString(Outcome));

const aborted = (detail: string): Result => ({ outcome: "aborted", detail });

/** Opens the conversation, checks, pastes, checks again and presses Enter. */
export function typeInDiscord(
  { body, channelId }: typeof Claim.Type,
  /** A time of the clock, which goes on while the Mac sleeps and when this app has quit. */
  enterBefore: number,
  spawn: typeof NodeChildProcess.spawn = NodeChildProcess.spawn,
): Promise<Result> {
  const request = {
    bundleId: DISCORD_APP,
    channelId,
    url: `discord://-/channels/@me/${channelId}`,
    body,
    enterBefore,
  };
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/osascript", JXA_STDIN_ARGS, {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: Math.max(1, enterBefore - Date.now() + END_MS),
      killSignal: "SIGKILL",
    });
    const brokeOff = () =>
      resolve({ outcome: "unknown", detail: "The steps in Discord broke off. Look there." });
    let hasStarted = false;
    child.on("spawn", () => (hasStarted = true));
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (output += chunk));
    child.on("error", () =>
      hasStarted ? brokeOff() : resolve(aborted("The steps in Discord could not be started.")),
    );
    child.on("close", () => {
      try {
        resolve(decodeOutcome(output));
      } catch {
        brokeOff();
      }
    });
    sendJxaScript(
      child.stdin,
      `${steps}\nfunction run() { return JSON.stringify(sendInDiscord(${JSON.stringify(request)}, thisMac())); }`,
    );
  });
}

/** The attempt that is under way. */
let sending: string | null = null;

export async function sendThroughDiscord(input: {
  readonly page: Pick<
    Electron.WebContents,
    "getURL" | "session" | "isDestroyed" | "executeJavaScript"
  >;
  /** The folder on the page's server that answers `claim` and `result`. */
  readonly folder: string;
  readonly attempt: DiscordAttempt;
  readonly offerAccessibility: () => void;
  readonly type?: (...claim: [typeof Claim.Type, number]) => Promise<Result>;
}): Promise<void> {
  const { attempt, folder, page, type = typeInDiscord } = input;
  const { origin } = new URL(folder);
  // A press that came twice: the first one reports how it ended.
  if (sending === attempt.attemptId) return;
  // Taken now, since a page that is closed meanwhile no longer gives it.
  const { session } = page;
  const post = (action: "claim" | "result", body: object) =>
    session.fetch(`${folder}/${action}`, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SERVER_MS),
    });
  const send = async (): Promise<Result> => {
    // Asked before the claim, so that an attempt that cannot run is not used up.
    if (!Electron.systemPreferences.isTrustedAccessibilityClient(false)) {
      input.offerAccessibility();
      return aborted(
        "This app needs Accessibility in System Settings to type into Discord. Nothing was pasted.",
      );
    }
    const enterBefore = Date.now() + ENTER_MS;
    let claim: typeof Claim.Type;
    try {
      const response = await post("claim", attempt);
      const answer: unknown = await response.json().catch(() => null);
      if (!response.ok)
        return aborted(isRefusal(answer) ? answer.error : "The page's server refused to send it.");
      claim = await decodeClaim(answer);
    } catch {
      return aborted("The page's server did not say what to send. Nothing was pasted.");
    }
    return type(claim, enterBefore);
  };
  const report = async (result: Result) => {
    // An unknown fate is the user's to settle, so the server is told of none.
    if (result.outcome !== "unknown")
      await post("result", { ...attempt, ...result }).catch(() => undefined);
    return result;
  };
  let result: Result;
  if (sending !== null)
    result = await report(aborted("Another message is being sent. Nothing was pasted."));
  else {
    sending = attempt.attemptId;
    try {
      // Under way until its result has arrived, or the same attempt could report another one first.
      result = await report(await send());
    } finally {
      sending = null;
    }
  }
  if (page.isDestroyed()) return;
  const data = { type: "discord-send-result", attemptId: attempt.attemptId, ...result };
  await page
    .executeJavaScript(
      `if (location.origin === ${JSON.stringify(origin)}) window.dispatchEvent(new MessageEvent("message", ${JSON.stringify({ data, origin: "t3code://app" })})); 0`,
    )
    .catch(() => undefined);
}
