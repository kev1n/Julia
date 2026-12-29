// oxlint-disable effecttsgo/node-builtin-import -- stands in for the process that types
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import type * as Electron from "electron";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mac = vi.hoisted(() => ({ isTrusted: true }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- macOS itself says whether the app may type
vi.mock("electron", () => ({
  systemPreferences: { isTrustedAccessibilityClient: () => mac.isTrusted },
}));

import { discordAttempt, sendThroughDiscord, typeInDiscord } from "./discordSend.ts";
import steps from "./discordSend.jxa.js?raw";

interface Seen {
  bundleId: string;
  pid: number;
  element: string;
  role: string;
  names: ReadonlyArray<string>;
  text: string | null;
  page: string | null;
}

const BODY = "Hi Ada\n\nsecond line";
const sendInDiscord = new Function(`${steps}; return sendInDiscord;`)() as (
  request: object,
  mac: object,
) => { readonly outcome: string; readonly detail?: string };

/** Runs the script's own steps on a made-up Mac that shows the right box, but for what `change` says. */
function run(change: {
  readonly before?: Partial<Seen>;
  readonly after?: Partial<Seen>;
  /** Holds from the look right before Enter on. */
  readonly atLast?: Partial<Seen>;
  readonly trusted?: boolean;
  readonly failsAt?: "setClipboard" | "restoreClipboard";
  /** The Mac sleeps for an hour during the n-th look, or the n-th after pasting. */
  readonly sleepsAt?: { readonly look: number; readonly pasted: boolean };
  /** What changes while the old clipboard is saved. */
  readonly whileSaving?: Partial<Seen>;
  /** The look, before or after pasting, during which the keyboard goes elsewhere. */
  readonly losesFocusAt?: { readonly look: number; readonly pasted: boolean };
  readonly quitsAfterPaste?: boolean;
}) {
  const box: Seen = {
    bundleId: "app",
    pid: 7,
    element: "box",
    role: "AXTextArea",
    names: ["Message @ada"],
    text: "\uFEFF",
    page: "https://discord.example.com/channels/@me/42",
  };
  const done: string[] = [];
  let clipboard = "before";
  let now = 0;
  /** Looks that asked their last question, before and after pasting. */
  const looks = { before: 0, pasted: 0 };
  let isSaving = false;
  const phase = () => (done.includes("paste") ? "pasted" : "before");
  const isAt = (at: { readonly look: number; readonly pasted: boolean } | undefined) =>
    at !== undefined && at.pasted === (phase() === "pasted") && at.look === looks[phase()] + 1;
  const seen = (): Seen => {
    if (!done.includes("paste"))
      return { ...box, ...change.before, ...(isSaving ? change.whileSaving : {}) };
    const last = looks.pasted > 0 ? change.atLast : {};
    return { ...box, text: `${clipboard}\n`, ...change.after, ...last };
  };
  const failing = (name: string) => {
    if (change.failsAt === name) throw new Error("no");
  };
  const result = sendInDiscord(
    {
      bundleId: "app",
      channelId: "42",
      url: "discord://-/channels/@me/42",
      body: BODY,
      enterBefore: 30_000,
    },
    {
      now: () => now,
      sleep: (ms: number) => (now += ms),
      trusted: () => change.trusted ?? true,
      open: (url: string) => done.push(`open ${url}`),
      front: () => {
        const { bundleId, pid } = seen();
        return { bundleId, pid };
      },
      focused: () => {
        if (isAt(change.sleepsAt)) now += 3_600_000;
        return seen();
      },
      isOrphan: () => change.quitsAfterPaste === true && done.includes("paste"),
      hasFocus: (_pid: number, element: string) => {
        const has = element === seen().element && !isAt(change.losesFocusAt);
        looks[phase()] += 1;
        return has;
      },
      same: (a: string, b: string) => a === b,
      saveClipboard: () => {
        isSaving = true;
        return clipboard;
      },
      setClipboard: (text: string) => {
        failing("setClipboard");
        clipboard = text;
      },
      restoreClipboard: (saved: string) => {
        failing("restoreClipboard");
        clipboard = saved;
      },
      pressPaste: (pid: number) => {
        expect(pid).toBe(box.pid);
        done.push("paste");
      },
      pressEnter: (pid: number) => {
        expect(pid).toBe(box.pid);
        done.push("enter");
      },
    },
  );
  return { result, done, clipboard: () => clipboard, elapsed: () => now };
}

describe("the steps in Discord", () => {
  it("opens the conversation, pastes the text, presses Enter and puts the clipboard back", () => {
    const { result, done, clipboard } = run({});
    expect(result).toEqual({ outcome: "submitted" });
    expect(done).toEqual(["open discord://-/channels/@me/42", "paste", "enter"]);
    expect(clipboard()).toBe("before");
  });

  it.each<[string, Partial<Seen>, string]>([
    ["another app is in front", { bundleId: "other" }, "not in front"],
    ["no text box has the keyboard", { role: "AXButton" }, "did not have the keyboard"],
    ["it is a server's channel", { names: ["Message #general"] }, "did not have the keyboard"],
    ["it edits a sent message", { names: ["Edit message"] }, "did not have the keyboard"],
    ["another conversation is open", { page: "https://d.example/channels/@me/421" }, "not show"],
    ["the id is only in the query", { page: "https://d.example/x?/channels/@me/42" }, "not show"],
    ["the page cannot be read", { page: null }, "not show that conversation"],
    ["the box cannot be read", { text: null }, "could not be read"],
    ["something is typed already", { text: "half a thought" }, "was not empty"],
  ])("pastes nothing when %s", (_, before, reason) => {
    const { result, done, clipboard } = run({ before });
    expect(result.outcome).toBe("aborted");
    expect(result.detail).toContain(reason);
    expect(done).toEqual(["open discord://-/channels/@me/42"]);
    expect(clipboard()).toBe("before");
  });

  it("does not even open Discord while Accessibility is off", () => {
    const { result, done } = run({ trusted: false });
    expect(result.outcome).toBe("aborted");
    expect(done).toEqual([]);
  });

  const changes: ReadonlyArray<[string, Partial<Seen>, string]> = [
    ["the text is not exactly the approved one", { text: `${BODY}!` }, "exactly the approved text"],
    ["the box can no longer be read", { text: null }, "could not be read"],
    ["another box has the keyboard", { element: "other" }, "Another message box"],
    ["Discord was started anew", { pid: 8 }, "Another message box"],
    ["another conversation is open", { page: "https://d.example/channels/@me/43" }, "not show"],
    ["another app is in front", { bundleId: "other" }, "not in front"],
  ];
  it.each(changes)("does not press Enter when after pasting %s", (_, after, reason) => {
    const { result, done, clipboard } = run({ after });
    expect(result.outcome).toBe("aborted");
    expect(result.detail).toContain(reason);
    expect(done).not.toContain("enter");
    expect(clipboard()).toBe("before");
  });
  it.each(changes)("does not press Enter when at the last look %s", (_, atLast, reason) => {
    const { result, done } = run({ atLast });
    expect(result.detail).toContain(reason);
    expect(done).not.toContain("enter");
  });

  it("pastes nothing, and never presses Enter, once its time is over", () => {
    const early = run({ sleepsAt: { look: 1, pasted: false } });
    expect(early.result.detail).toContain("took too long");
    expect(early.done).not.toContain("paste");
    for (const look of [1, 2]) {
      const late = run({ sleepsAt: { look, pasted: true } });
      expect(late.result.detail).toContain("took too long");
      expect(late.done).toContain("paste");
      expect(late.done).not.toContain("enter");
    }
  });

  it("pastes nothing when the box changes while the old clipboard is saved", () => {
    const changes: ReadonlyArray<Partial<Seen>> = [
      { page: "https://d.example/channels/@me/43" },
      { element: "other" },
      { text: "typed meanwhile" },
    ];
    for (const whileSaving of changes) {
      const { result, done, clipboard } = run({ whileSaving });
      expect(result.detail).toContain("Nothing was pasted");
      expect(done).not.toContain("paste");
      expect(clipboard()).toBe("before");
    }
  });

  it("presses no key when the keyboard goes elsewhere while the box is read", () => {
    expect(run({ losesFocusAt: { look: 2, pasted: false } }).done).not.toContain("paste");
    expect(run({ losesFocusAt: { look: 2, pasted: true } }).done).not.toContain("enter");
  });

  it("ends without Enter, and puts the clipboard back, once the app was quit", () => {
    const { result, done, clipboard, elapsed } = run({ quitsAfterPaste: true });
    expect(result.detail).toContain("The app was quit");
    expect(elapsed()).toBeLessThan(1_000);
    expect(done).not.toContain("enter");
    expect(clipboard()).toBe("before");
  });

  it("never calls a message aborted once Enter was pressed", () => {
    expect(run({ failsAt: "setClipboard" }).result.outcome).toBe("aborted");
    expect(run({ failsAt: "restoreClipboard" }).result).toEqual({ outcome: "submitted" });
  });
});

describe("an attempt of a page", () => {
  beforeEach(() => {
    mac.isTrusted = true;
  });
  const folder = "https://tools.example.com/api/discord-send";
  const attempt = { attemptId: "a-1", token: "t-1" };

  function open(
    claim: () => Promise<Response>,
    attemptId = attempt.attemptId,
    result = async () => new Response(null, { status: 204 }),
  ) {
    const calls: Array<readonly [string, unknown]> = [];
    const heard: MessageEvent[] = [];
    let isClosed = false;
    const session = {
      fetch: async (url: string, init: RequestInit) => {
        expect(init).toMatchObject({ method: "POST", credentials: "include", redirect: "error" });
        calls.push([url.slice(folder.length), JSON.parse(init.body as string)]);
        return url.endsWith("/claim") ? claim() : result();
      },
    };
    const page = {
      getURL: () => "https://tools.example.com/mail",
      isDestroyed: () => isClosed,
      executeJavaScript: async (code: string) => {
        const window = { dispatchEvent: (event: MessageEvent) => heard.push(event) };
        new Function("window", "location", code)(window, { origin: "https://tools.example.com" });
      },
      // As Electron does once the page is gone.
      get session() {
        if (isClosed) throw new TypeError("Object has been destroyed");
        return session;
      },
    } as unknown as Electron.WebContents;
    const type = vi.fn(async (_claim: object, _enterBefore: number) => ({
      outcome: "submitted" as const,
    }));
    const offerAccessibility = vi.fn();
    const send = () =>
      sendThroughDiscord({
        page,
        folder,
        attempt: { ...attempt, attemptId },
        offerAccessibility,
        type,
      });
    const close = () => (isClosed = true);
    return { calls, close, heard, offerAccessibility, send, type };
  }
  const answer =
    (body: unknown, status = 200) =>
    async () =>
      new Response(JSON.stringify(body), { status });
  const claimed = { channelId: "42", body: BODY };

  it("is named by the app's own address and nothing else", () => {
    expect(discordAttempt("t3code-page://discord-send?attempt=a-1&token=t-1&body=x")).toEqual(
      attempt,
    );
    for (const href of [
      "t3code-page://discord-send?attempt=a-1",
      "t3code-page://other?attempt=a-1&token=t-1",
      "https://discord-send/?attempt=a-1&token=t-1",
    ])
      expect(discordAttempt(href)).toBeNull();
  });

  it("types what the page's server hands out, and tells the server and the page", async () => {
    using now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const page = open(() => {
      // The time counts from before the claim was asked for, however long the answer takes.
      now.mockReturnValue(9_000);
      return answer({ ...claimed, url: "https://evil.example.com" })();
    });
    await page.send();
    expect(page.type).toHaveBeenCalledExactlyOnceWith(claimed, 31_000);
    expect(page.calls).toEqual([
      ["/claim", attempt],
      ["/result", { ...attempt, outcome: "submitted" }],
    ]);
    expect(page.heard.map(({ data, origin }) => [origin, data])).toEqual([
      ["t3code://app", { type: "discord-send-result", attemptId: "a-1", outcome: "submitted" }],
    ]);
  });

  it.each([
    ["refuses", answer({ error: "The draft changed." }, 409), "The draft changed."],
    ["does not answer", () => Promise.reject(new Error("offline")), "did not say what to send"],
    ["names no conversation", answer({ ...claimed, channelId: "../7" }), "did not say"],
    ["names no text", answer({ ...claimed, body: " \n" }), "did not say what to send"],
  ])("types nothing when the server %s", async (_, claim, reason) => {
    const page = open(claim);
    await page.send();
    expect(page.type).not.toHaveBeenCalled();
    expect(page.calls.at(-1)).toEqual([
      "/result",
      { ...attempt, outcome: "aborted", detail: expect.stringContaining(reason) },
    ]);
  });

  it("claims nothing while Accessibility is off, and offers the switch", async () => {
    mac.isTrusted = false;
    const page = open(answer(claimed));
    await page.send();
    expect(page.offerAccessibility).toHaveBeenCalledTimes(1);
    expect(page.type).not.toHaveBeenCalled();
    expect(page.calls).toEqual([
      [
        "/result",
        { ...attempt, outcome: "aborted", detail: expect.stringContaining("Accessibility") },
      ],
    ]);
  });

  it("sends one at a time", async () => {
    const page = open(answer(claimed));
    const typed = Promise.withResolvers<{ readonly outcome: "submitted" }>();
    page.type.mockReturnValueOnce(typed.promise);
    const first = page.send();
    const second = open(answer(claimed), "a-2");
    await second.send();
    expect(second.calls.map(([path]) => path)).toEqual(["/result"]);
    typed.resolve({ outcome: "submitted" });
    await first;
    await second.send();
    expect(second.type).toHaveBeenCalledTimes(1);
  });

  it("ignores the same attempt while it is under way", async () => {
    const page = open(answer(claimed));
    const typed = Promise.withResolvers<{ readonly outcome: "submitted" }>();
    page.type.mockReturnValueOnce(typed.promise);
    const first = page.send();
    await page.send();
    typed.resolve({ outcome: "submitted" });
    await first;
    expect(page.calls).toEqual([
      ["/claim", attempt],
      ["/result", { ...attempt, outcome: "submitted" }],
    ]);
    expect(page.heard).toHaveLength(1);
  });

  it("keeps an attempt under way until its result was answered or failed", async () => {
    const answered = Promise.withResolvers<Response>();
    const page = open(answer(claimed), attempt.attemptId, () => answered.promise);
    const first = page.send();
    await vi.waitFor(() => expect(page.calls).toHaveLength(2));
    const again = page.send();
    expect(page.calls).toHaveLength(2);
    answered.reject(new Error("offline"));
    await Promise.all([first, again]);
    await page.send();
    expect(page.calls.map(([path]) => path)).toEqual(["/claim", "/result", "/claim", "/result"]);
  });

  it("tells the server the result of a page that was closed meanwhile", async () => {
    const page = open(answer(claimed));
    page.type.mockImplementationOnce(async () => {
      page.close();
      return { outcome: "submitted" };
    });
    await page.send();
    expect(page.calls.at(-1)).toEqual(["/result", { ...attempt, outcome: "submitted" }]);
    expect(page.heard).toEqual([]);
  });

  it.each([
    [true, "unknown"],
    [false, "aborted"],
  ])("calls an error of the typing process that has started (%s) %s", async (started, outcome) => {
    const child = Object.assign(new NodeEvents.EventEmitter(), {
      stdin: new NodeStream.PassThrough(),
      stdout: new NodeStream.PassThrough(),
    });
    const result = typeInDiscord(claimed, 30_000, (() => child) as never);
    if (started) child.emit("spawn");
    child.emit("error", new Error("kill EPERM"));
    expect((await result).outcome).toBe(outcome);
  });
});
