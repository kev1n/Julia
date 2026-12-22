import { describe, expect, it } from "vite-plus/test";

import { coverageOf, mergeSnapshot } from "./fleetIndex.ts";
import type { FleetSnapshot, FleetThread } from "./model.ts";

const REPO = "github.com/example-org/catalog";

function thread(env: string, id: string, overrides: Partial<FleetThread> = {}): FleetThread {
  return {
    environmentId: env,
    threadId: id,
    title: id,
    projectId: "p",
    repoKey: REPO,
    branch: `t3/${id}`,
    checkoutKey: `${env}:/wt/${id}`,
    lifecycle: "running",
    runtimeMode: "full-access",
    providerInstanceId: "claudeAgent",
    model: "claude-opus-5-5",
    lastActivityAt: 1,
    ...overrides,
  };
}

function snapshot(env: string, overrides: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    environmentId: env,
    label: env,
    baseUrl: `https://${env}`,
    incarnation: "i1",
    seq: 1,
    complete: true,
    threads: [],
    ...overrides,
  };
}

describe("mergeSnapshot", () => {
  it("ignores an older snapshot from the same incarnation", () => {
    const first = mergeSnapshot(undefined, snapshot("studio", { seq: 5 }), 10);
    if (!first.accepted) throw new Error("first rejected");
    expect(mergeSnapshot(first.entry, snapshot("studio", { seq: 4 }), 11)).toMatchObject({
      accepted: false,
    });
    // A restarted server (new incarnation) starts its sequence again.
    expect(
      mergeSnapshot(first.entry, snapshot("studio", { seq: 1, incarnation: "i2" }), 11),
    ).toMatchObject({ accepted: true });
  });

  it("a complete snapshot drops threads it no longer lists", () => {
    const first = mergeSnapshot(
      undefined,
      snapshot("studio", { threads: [thread("studio", "a"), thread("studio", "b")] }),
      10,
    );
    if (!first.accepted) throw new Error();
    const next = mergeSnapshot(
      first.entry,
      snapshot("studio", { seq: 2, threads: [thread("studio", "a")] }),
      11,
    );
    if (!next.accepted) throw new Error();
    expect(next.entry.snapshot.threads.map((t) => t.threadId)).toEqual(["a"]);
  });

  it("a partial snapshot never erases", () => {
    const first = mergeSnapshot(
      undefined,
      snapshot("studio", { threads: [thread("studio", "a"), thread("studio", "b")] }),
      10,
    );
    if (!first.accepted) throw new Error();
    const next = mergeSnapshot(
      first.entry,
      snapshot("studio", {
        seq: 2,
        complete: false,
        threads: [thread("studio", "a", { lifecycle: "idle" })],
      }),
      11,
    );
    if (!next.accepted) throw new Error();
    expect(next.entry.snapshot.threads.map((t) => [t.threadId, t.lifecycle])).toEqual([
      ["a", "idle"],
      ["b", "running"],
    ]);
  });
});

describe("coverageOf", () => {
  it("marks an environment stale after its heartbeat is too old, and keeps its records", () => {
    const entries = [
      { snapshot: snapshot("studio", { threads: [thread("studio", "a")] }), receivedAt: 100 },
      { snapshot: snapshot("office", { threads: [thread("office", "b")] }), receivedAt: 10 },
    ];
    expect(
      coverageOf(entries, 120, 30).map((row) => [row.environmentId, row.status, row.threadCount]),
    ).toEqual([
      ["studio", "fresh", 1],
      ["office", "stale", 1],
    ]);
  });
});
