import { type Captain, type CrewJob } from "@t3tools/contracts/captain";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ThreadTriage } from "@t3tools/contracts/threadTriage";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { describe, expect, it } from "vite-plus/test";

import { captainStatusLine, deriveCaptains, isUnderCaptains, reorderCaptains } from "./captains.ts";
import { answeredAsk, crewReportLines } from "./crewReports.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { needsYou, type OutsideAsks } from "./needsYou.ts";

const environmentId = EnvironmentId.make("environment-1");
const NOW = "2026-06-01T12:00:00.000Z";

interface Fields {
  readonly captain?: Captain;
  readonly crew?: CrewJob;
  readonly triage?: ThreadTriage;
  readonly working?: boolean;
  readonly createdAt?: string;
  readonly settledOverride?: "settled";
  readonly archivedAt?: string;
  readonly lineage?: { readonly relationshipToParent: "subagent" | "fork" | null };
}

const thread = (id: string, { working, ...fields }: Fields = {}) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    createdAt: NOW,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    latestRun: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default",
    runtime: working
      ? { status: "running", providerInstanceId: ProviderInstanceId.make("codex") }
      : null,
    source: { latestVisibleMessage: null },
    lineage: { relationshipToParent: null },
    ...fields,
  }) as unknown as EnvironmentThreadShell;

const captain = (name: string, position: number): Captain => ({
  name,
  position,
  face: "captain",
  role: name,
});
const crewOf = (id: string, job: Partial<CrewJob> = {}): CrewJob => ({
  captain: { environmentId, threadId: ThreadId.make(id) },
  state: "open",
  ...job,
});
const asks = (...texts: string[]): ThreadTriage => ({
  urgency: "high",
  importance: "high",
  stage: "waiting_on_user",
  needs: texts.map((text) => ({ kind: "choice", text })),
});
const ids = (threads: ReadonlyArray<{ readonly thread: EnvironmentThreadShell }>) =>
  threads.map((entry) => entry.thread.id);

describe("deriveCaptains", () => {
  const threads = [
    thread("growth", { captain: captain("Growth", 1) }),
    thread("ops", { captain: captain("Ops", 0) }),
    thread("delivered", {
      crew: crewOf("ops", { state: "delivered", outcome: "Live" }),
      triage: asks("Left over"),
    }),
    thread("open", { crew: crewOf("ops") }),
    thread("running", { crew: crewOf("ops"), working: true }),
    thread("asking", { crew: crewOf("ops"), triage: asks("Ship it?") }),
    thread("far", { crew: crewOf("on-a-machine-out-of-reach") }),
    thread("ordinary"),
  ];
  const view = deriveCaptains(threads);

  it("orders captains by position and a crew by who needs the user, runs, is open, is closed", () => {
    expect(ids(view.captains)).toEqual(["ops", "growth"]);
    const ops = view.captains[0]!;
    expect(ops.crew.map((member) => [member.thread.id, member.group])).toEqual([
      ["asking", "needs_you"],
      ["running", "running"],
      ["open", "open"],
      ["delivered", "closed"],
    ]);
    expect(ops.asks.map(({ ask }) => ask.key)).toEqual(["Ship it?"]);
    expect(captainStatusLine(ops)).toBe("running");
  });

  it("takes captains and their crews out of the ordinary list, but no crew without its captain", () => {
    expect(threads.filter((each) => !isUnderCaptains(view, each)).map((each) => each.id)).toEqual([
      "far",
      "ordinary",
    ]);
    const archived = threads.map((each) =>
      each.id === "ops" ? { ...each, archivedAt: NOW } : each,
    );
    expect(isUnderCaptains(deriveCaptains(archived), threads[3]!)).toBe(false);
  });

  it("lists no child of a thread that copied its parent's marks, but a captain that moved", () => {
    const child = { lineage: { relationshipToParent: "subagent" } } as const;
    const moved = { lineage: { relationshipToParent: "fork" } } as const;
    const copies = deriveCaptains([
      thread("ops", { captain: captain("Ops", 0), ...moved }),
      thread("task", { captain: captain("Ops", 0), ...child }),
      thread("step", { crew: crewOf("ops"), ...child }),
    ]);
    expect(copies.captains.map((entry) => [entry.thread.id, entry.crew.length])).toEqual([
      ["ops", 0],
    ]);
  });

  it("keeps every entry that a change elsewhere leaves alone", () => {
    expect(deriveCaptains([...threads, thread("another")], view)).toBe(view);
    const next = deriveCaptains(
      threads.map((each) => (each.id === "open" ? { ...each, title: "Renamed" } : each)),
      view,
    );
    expect(next.captains[0]).not.toBe(view.captains[0]);
    expect(next.captains[1]).toBe(view.captains[1]);
  });

  it("writes only the positions that a move changes", () => {
    const [ops, growth] = view.captains;
    expect(reorderCaptains(view.captains, growth!.key, ops!.key)).toEqual([
      { entry: growth, position: 0 },
      { entry: ops, position: 1 },
    ]);
    expect(reorderCaptains(view.captains, ops!.key, ops!.key)).toEqual([]);
  });
});

describe("needsYou", () => {
  it("puts what the captains ask first, then threads, then sources", () => {
    const threads = [
      thread("ops", { captain: captain("Ops", 0), triage: asks("Ship it?", "Pay for it?") }),
      // A captain passes on what its crew asks; the user reads it once.
      thread("fix", { crew: crewOf("ops"), triage: asks("Ship it?") }),
      thread("later", { triage: asks("Second"), createdAt: "2026-06-01T11:00:00.000Z" }),
      thread("first", { triage: asks("First"), createdAt: "2026-06-01T10:00:00.000Z" }),
      thread("done", { triage: asks("Old"), settledOverride: "settled" }),
    ];
    const ask = (id: string, name?: string) => ({
      id,
      question: id,
      allowText: true,
      ...(name ? { captain: name } : {}),
    });
    const outside: OutsideAsks[] = [
      {
        environmentId,
        sources: [
          { id: "a", label: "Decisions", asks: [ask("named", "ops"), ask("nobody", "Ghost")] },
        ],
      },
    ];
    const view = deriveCaptains(threads);
    // Its portrait counts only what it says itself; the list has what its crew and others ask too.
    expect(view.captains[0]!.ownAsks.map(({ key }) => key)).toEqual(["Ship it?", "Pay for it?"]);
    const needs = needsYou(view, threads, outside, NOW);
    const words = (need: (typeof needs)[number]) =>
      need.type === "outside" ? need.ask.question : need.ask.key;
    expect(needs.map(words)).toEqual([
      "Ship it?",
      "Pay for it?",
      "named",
      "First",
      "Second",
      "nobody",
    ]);
  });
});

// The text is written by apps/server/src/fork/captains (crewInbox.ts, threadAsk.ts).
describe("messages the server writes to a captain", () => {
  const link = (id: string, title: string) =>
    formatThreadLink({ environmentId, threadId: ThreadId.make(id) }, title);

  it("reads a crew report as one line for each thread", () => {
    const text = [
      "[Crew report: 3 threads]",
      `## ${link("fix", "Form fix")}: run completed, job open`,
      "Open asks:\n- (choice) Ship it?\n- (money) Pay for it?",
      "Last reply:\n\n## Done: run completed, job open\n\nMerged.",
      `## ${link("audit", "Other [forms]")}: run failed, job open`,
      "Last reply:\n\n**Nothing** to change.\n\nMore below.",
      `## ${link("audit", "Other [forms]")}: run completed, job open`,
      "Last reply:\n\nAll clean.",
    ].join("\n\n");
    expect(crewReportLines({ text, creationSource: "server" }, environmentId)).toEqual([
      {
        thread: { environmentId, threadId: "fix" },
        title: "Form fix",
        text: "Ship it?",
        more: 1,
      },
      {
        thread: { environmentId, threadId: "audit" },
        title: "Other [forms]",
        text: "All clean.",
        more: 1,
      },
    ]);
    // Typed by the user, the same words are the user's.
    expect(crewReportLines({ text, creationSource: "web" }, environmentId)).toEqual([]);
  });

  it("reads the question and the answer out of an answered ask", () => {
    const text =
      "You asked (choice): Ship it?\n\nThe user's answer: Yes.\n\nTomorrow.\n\nStill waiting for an answer, so repeat them when you end your turn:\n- Needs you (money): Pay for it?";
    expect(answeredAsk({ text, creationSource: "server" })).toEqual({
      question: "Ship it?",
      answer: "Yes.\n\nTomorrow.",
    });
    expect(answeredAsk({ text, creationSource: "web" })).toBeNull();
  });
});
