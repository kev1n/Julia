import { it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";

import { eligibilityOf } from "./load.ts";
import { FleetSnapshot, type FleetEnvironmentEntry, type FleetLoad } from "./model.ts";
import { EVERY_MACHINE_UNDER_PRESSURE, makePlacer, type PlaceRequest } from "./placement.ts";
import { GB, NOW, REPO, machine, twoMinisThreePcs } from "./placement.testkit.ts";

const request = (key: string): PlaceRequest => ({
  key,
  repoKey: REPO,
  providerInstanceId: "claudeAgent",
});

const placedOn = (answer: ReturnType<ReturnType<typeof makePlacer>["place"]>) =>
  answer.ok ? answer.environmentId : answer.reason;

describe("fleet snapshot placement fields", () => {
  it("round-trip, and an older peer's snapshot without them still decodes", () => {
    const entry = machine("studio-a", { runningAgents: 3, busyCiJobs: 2, placements: ["k"] });
    const decode = Schema.decodeUnknownSync(FleetSnapshot);
    const encode = Schema.encodeSync(FleetSnapshot);
    const wire = JSON.parse(JSON.stringify(encode(entry.snapshot)));
    expect(decode(wire)).toEqual(entry.snapshot);
    const { load: _load, eligibility: _eligibility, ...older } = wire;
    expect(decode(older)).toMatchObject({ label: "studio-a" });
    expect(decode(older).load).toBeUndefined();
  });
});

describe("Auto placement on the hub", () => {
  it("admits only fresh, Auto-on, calm machines with the repository, provider and code transfer", () => {
    const placer = makePlacer();
    const entries = [
      { ...machine("stale", { availableMemoryBytes: 64 * GB }), receivedAt: NOW - 31_000 },
      machine("manual", { availableMemoryBytes: 64 * GB }, { autoWeight: 0 }),
      machine(
        "other-repo",
        { availableMemoryBytes: 64 * GB },
        {
          repositories: [
            { repoKey: "x", providers: [{ instanceId: "claudeAgent", driver: "claudeAgent" }] },
          ],
        },
      ),
      machine(
        "no-claude",
        { availableMemoryBytes: 64 * GB },
        { repositories: [{ repoKey: REPO, providers: [] }] },
      ),
      machine("old-server", { availableMemoryBytes: 64 * GB }, { capabilities: [] }),
      machine("memory", { availableMemoryBytes: 64 * GB, memory: "elevated" }),
      machine("cpu", { availableMemoryBytes: 64 * GB, cpu: "severe" }),
      machine("io", { availableMemoryBytes: 64 * GB, io: "severe" }),
      machine("studio-a", { availableMemoryBytes: 8 * GB }),
      // CI alone raises IO this far.
      machine("studio-b", { availableMemoryBytes: 12 * GB, io: "elevated" }),
    ];
    expect(placedOn(placer.place(entries, request("one"), NOW))).toBe("env-studio-b");
    expect(
      placedOn(placer.place(entries, { ...request("linked"), among: ["env-studio-a"] }, NOW)),
    ).toBe("env-studio-a");
    const older = machine("older", { availableMemoryBytes: 64 * GB });
    const { load: _load, ...withoutLoad } = older.snapshot;
    expect(
      placedOn(placer.place([{ ...older, snapshot: withoutLoad }], request("two"), NOW)),
    ).toMatch(/No fresh fleet machine/);
  });

  it("admits a machine only for a provider its repository's project has enabled", () => {
    const claude = ProviderInstanceId.make("claudeAgent");
    const app = ProjectId.make("project-app");
    // Claude is on for the machine but switched off in the project the child would start in.
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      autoWeight: 50,
      providerInstances: {
        [claude]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
      },
      projectSettingsOverrides: { [app]: { providerInstances: { [claude]: { enabled: false } } } },
    };
    const eligibility = eligibilityOf({
      descriptor: { platform: { machine: "mac-mini" } } as ExecutionEnvironmentDescriptor,
      settings,
      projects: [
        { projectId: app, repoKey: REPO },
        // A later project of the same repository: a child would never start there.
        { projectId: ProjectId.make("project-app-2"), repoKey: REPO },
      ],
      providers: [
        {
          instanceId: claude,
          driver: "claudeAgent",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        } as unknown as ServerProvider,
      ],
    });
    const answer = makePlacer().place(
      [machine("studio-a", {}, eligibility), machine("studio-b", { availableMemoryBytes: GB })],
      request("k"),
      NOW,
    );
    expect(placedOn(answer)).toBe("env-studio-b");
  });

  it("ranks by agents for the machine's size, then free memory, busy CI jobs and free disk", () => {
    const rank = (entries: FleetEnvironmentEntry[]) =>
      placedOn(makePlacer().place(entries, request("k"), NOW));
    // One more agent makes 3 on 40 GB, against 2 on 17 GB.
    expect(
      rank([
        machine("mini", { totalMemoryBytes: 17 * GB, runningAgents: 1 }),
        machine("pc", {
          totalMemoryBytes: 40 * GB,
          runningAgents: 2,
          availableMemoryBytes: 8 * GB,
        }),
      ]),
    ).toBe("env-pc");
    expect(rank([machine("a"), machine("b", { availableMemoryBytes: 20 * GB })])).toBe("env-b");
    expect(rank([machine("a", { busyCiJobs: 2 }), machine("b", { busyCiJobs: 1 })])).toBe("env-b");
    expect(rank([machine("a", { freeDiskBytes: 10 * GB }), machine("b")])).toBe("env-b");
  });

  it("refuses with T3's pressure grades when every machine is under pressure", () => {
    const answer = makePlacer().place(
      [
        machine("a", { memory: "severe" }),
        machine("b", { cpu: "elevated" }),
        machine("c", { io: "severe" }),
      ],
      request("k"),
      NOW,
    );
    expect(answer).toEqual({
      ok: false,
      reason: EVERY_MACHINE_UNDER_PRESSURE,
      underPressure: true,
    });
  });

  // The burst failure: every child of a burst placed on one machine against the same heartbeats.
  it("shares a burst of 50 by machine size against unchanged heartbeats", () => {
    const placer = makePlacer();
    const entries = twoMinisThreePcs();
    const counts: Record<string, number> = {};
    for (let index = 0; index < 50; index += 1) {
      const chosen = placedOn(placer.place(entries, request(`burst-${index}`), NOW));
      counts[chosen] = (counts[chosen] ?? 0) + 1;
    }
    // 154 GB in all: 5.5 for each 17 GB, 13 for each 40 GB.
    expect(counts).toEqual({
      "env-mini-a": 5,
      "env-mini-b": 5,
      "env-pc-a": 14,
      "env-pc-b": 13,
      "env-pc-c": 13,
    });
  });

  it("gives a retried key the same machine, and stops counting a child its machine reports", () => {
    const placer = makePlacer();
    const entries = [machine("a", { availableMemoryBytes: 20 * GB }), machine("b")];
    expect(placedOn(placer.place(entries, request("k"), NOW))).toBe("env-a");
    expect(placedOn(placer.place(entries, request("k"), NOW + 1))).toBe("env-a");
    // Reserved: a would run two children now, b one.
    expect(placedOn(placer.place(entries, request("k2"), NOW + 2))).toBe("env-b");
    // a's heartbeat now lists k and its load counts that child; the reservation is dropped.
    const reported = [
      {
        ...machine("a", {
          availableMemoryBytes: 20 * GB,
          runningAgents: 1,
          placements: ["k"],
        }),
        receivedAt: NOW + 3,
      },
      machine("b", { runningAgents: 1, placements: ["k2"] }),
    ].map((entry) => ({ ...entry, receivedAt: NOW + 3 }));
    expect(placedOn(placer.place(reported, request("k3"), NOW + 4))).toBe("env-a");
  });

  it("gives a retried key its machine for the child's life, past the staleness window", () => {
    const placer = makePlacer();
    const entries = [machine("a", { availableMemoryBytes: 20 * GB }), machine("b")];
    expect(placedOn(placer.place(entries, request("k"), NOW))).toBe("env-a");
    const later = NOW + 30_001;
    const heartbeat = (a: Partial<FleetLoad>) =>
      [machine("a", { availableMemoryBytes: 1 * GB, ...a }), machine("b")].map((entry) => ({
        ...entry,
        receivedAt: later,
      }));
    // Still fetching the parent's code on a, then running there: a retry lands on a both times.
    expect(placedOn(placer.place(heartbeat({ starting: ["k"] }), request("k"), later))).toBe(
      "env-a",
    );
    expect(placedOn(placer.place(heartbeat({ placements: ["k"] }), request("k"), later))).toBe(
      "env-a",
    );
    // Delivered: a no longer lists it, and the key is free again.
    expect(placedOn(placer.place(heartbeat({}), request("k"), later + 1))).toBe("env-b");
  });

  it("names the instance it admitted when only a driver is requested", () => {
    const placer = makePlacer();
    // Two instances of one driver; the project here has only the second enabled.
    const entries = [
      machine(
        "a",
        {},
        {
          repositories: [
            { repoKey: REPO, providers: [{ instanceId: "claude-work", driver: "claudeAgent" }] },
          ],
        },
      ),
    ];
    const byDriver = { key: "k", repoKey: REPO, driver: "claudeAgent" };
    const answer = placer.place(entries, byDriver, NOW);
    expect(answer).toMatchObject({ ok: true, providerInstanceId: "claude-work" });
    expect(placer.place(entries, byDriver, NOW + 1)).toMatchObject({
      providerInstanceId: "claude-work",
    });
  });

  it("re-binds a key whose machine, briefly stale, lists it again", () => {
    const placer = makePlacer();
    const at = (receivedAt: number, load: Partial<FleetLoad> = {}) => [
      { ...machine("a", { availableMemoryBytes: 20 * GB, ...load }), receivedAt },
      // b joins at 40,001 with the most room, so only the binding can send k back to a.
      { ...machine("b", { availableMemoryBytes: 64 * GB }), receivedAt: 40_001 },
    ];
    expect(placedOn(placer.place(at(0).slice(0, 1), request("k"), 0))).toBe("env-a");
    // a confirms k at 10,000; at 40,001 a is stale and an unrelated placement settles.
    expect(
      placedOn(placer.place(at(10_000, { placements: ["k"] }).slice(0, 1), request("k"), 10_000)),
    ).toBe("env-a");
    expect(
      placedOn(placer.place(at(10_000, { placements: ["k"] }), request("other"), 40_001)),
    ).toBe("env-b");
    // a is fresh again and still runs k: a retry of k returns a.
    expect(placedOn(placer.place(at(40_002, { placements: ["k"] }), request("k"), 40_002))).toBe(
      "env-a",
    );
  });

  it("forgets a reservation released by the parent", () => {
    const placer = makePlacer();
    const entries = [machine("a", { availableMemoryBytes: 20 * GB }), machine("b")];
    expect(placedOn(placer.place(entries, request("k"), NOW))).toBe("env-a");
    placer.release("k");
    expect(placedOn(placer.place(entries, request("k2"), NOW))).toBe("env-a");
  });
});
