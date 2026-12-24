import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it } from "vite-plus/test";

import {
  behindBy,
  formatSize,
  machineCard,
  machineNote,
  machineSummary,
  offlineText,
} from "./machineCards";

const GIB = 1024 ** 3;
const snapshot: HostResourcesSnapshot = {
  sampledAt: 1_000_000,
  cpuUtilization: 0.374,
  cpuCount: 10,
  availableMemoryBytes: 8 * GIB,
  totalMemoryBytes: 32 * GIB,
  freeDiskBytes: 400e9,
  totalDiskBytes: 1_000e9,
};

describe("machineCard", () => {
  it("shows CPU, memory used of total and disk used of total for a connected machine", () => {
    expect(machineCard({ connected: true, resources: snapshot, failed: false }, null)).toEqual({
      kind: "online",
      cpu: { percent: 37, detail: "10 cores", short: "37%" },
      memory: { percent: 75, detail: "24 GB of 32 GB", short: "24/32 GB" },
      disk: { percent: 60, detail: "600 GB of 1 TB", short: "600 GB/1 TB" },
    });
  });

  it("leaves disk out for a server that predates total disk", () => {
    const { totalDiskBytes: _, ...old } = snapshot;
    const card = machineCard({ connected: true, resources: old, failed: false }, null);
    expect(card.kind === "online" && card.disk).toBeNull();
  });

  it("is loading until the first snapshot arrives", () => {
    expect(machineCard({ connected: true, resources: null, failed: false }, null)).toEqual({
      kind: "loading",
    });
  });

  it("is offline with the newest snapshot time it saw when the connection drops", () => {
    expect(machineCard({ connected: false, resources: snapshot, failed: false }, 900_000)).toEqual({
      kind: "offline",
      lastSeenAt: 1_000_000,
    });
    expect(machineCard({ connected: false, resources: null, failed: false }, 900_000)).toEqual({
      kind: "offline",
      lastSeenAt: 900_000,
    });
  });

  it("is offline when a connected server stops answering", () => {
    expect(machineCard({ connected: true, resources: snapshot, failed: true }, null)).toEqual({
      kind: "offline",
      lastSeenAt: 1_000_000,
    });
  });

  it("is offline and never seen when the client has no snapshot at all", () => {
    expect(machineCard({ connected: false, resources: null, failed: false }, null)).toEqual({
      kind: "offline",
      lastSeenAt: null,
    });
  });
});

describe("behindBy", () => {
  const build = (day: number) =>
    `0.1.18-nightly.20261220.6517.fork.${Date.UTC(2026, 11, day) / 1000}+fork.abc1234`;

  it("tells of a machine once its build is three days older than the newest one", () => {
    const versions = [build(20), build(22), build(23), undefined];
    expect(behindBy(build(20), versions)).toBe(3 * 86_400_000);
    expect(behindBy(build(22), versions)).toBeNull();
    expect(behindBy(build(23), versions)).toBeNull();
  });

  it("says nothing without a build time to compare", () => {
    expect(behindBy("0.1.17", [build(23)])).toBeNull();
    expect(behindBy(undefined, [build(23)])).toBeNull();
    expect(behindBy(build(20), ["0.1.17", undefined])).toBeNull();
  });
});

describe("machineNote", () => {
  const behindMs = 76 * 3_600_000;

  it("says how far a machine is behind, and nothing for one that is up to date", () => {
    const card = machineCard({ connected: true, resources: snapshot, failed: false }, null);
    expect(machineNote(card, behindMs, 0)).toBe("3d 4h behind the newest version");
    expect(machineNote({ kind: "loading" }, behindMs, 0)).toBe("3d 4h behind the newest version");
    expect(machineNote(card, null, 0)).toBeNull();
  });

  it("says only that an offline machine is offline", () => {
    const card = machineCard({ connected: false, resources: null, failed: false }, null);
    expect(machineNote(card, behindMs, 0)).toBe("Offline · not seen since the app opened");
  });
});

describe("formatSize", () => {
  it("counts memory in binary units and disk in decimal ones", () => {
    expect(formatSize(16 * GIB, "memory")).toBe("16 GB");
    expect(formatSize(494.4e9, "disk")).toBe("494 GB");
    expect(formatSize(12.34e9, "disk")).toBe("12.3 GB");
    expect(formatSize(2e12, "disk")).toBe("2 TB");
  });
});

describe("offlineText", () => {
  it("says how long ago the machine was last seen", () => {
    expect(offlineText(null, 0)).toBe("Offline · not seen since the app opened");
    expect(offlineText(1_000, 30_000)).toBe("Offline · last seen just now");
    expect(offlineText(0, 3 * 3_600_000 + 12 * 60_000)).toBe("Offline · last seen 3h 12m ago");
  });
});

describe("machineSummary", () => {
  it("puts CPU, memory and disk on one line, one unit when both sides share it", () => {
    const card = machineCard(
      {
        connected: true,
        resources: {
          ...snapshot,
          cpuUtilization: 0.08,
          availableMemoryBytes: 6.4 * GIB,
          totalMemoryBytes: 16 * GIB,
          freeDiskBytes: 138e9,
          totalDiskBytes: 245e9,
        },
        failed: false,
      },
      null,
    );
    expect(machineSummary(card, 0)).toBe("CPU 8% · Mem 9.6/16 GB · Disk 107/245 GB");
  });

  it("marks readings an older server does not report", () => {
    const { totalDiskBytes: _, ...old } = snapshot;
    const card = machineCard(
      { connected: true, resources: { ...old, cpuUtilization: null }, failed: false },
      null,
    );
    expect(machineSummary(card, 0)).toBe("CPU - · Mem 24/32 GB · Disk -");
  });

  it("says offline the same way the Machines cards do", () => {
    const card = machineCard({ connected: true, resources: snapshot, failed: true }, null);
    expect(machineSummary(card, 1_030_000)).toBe("Offline · last seen just now");
  });
});
