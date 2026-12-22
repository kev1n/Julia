import { describe, expect, it } from "vite-plus/test";

import { autoWeight, chooseAutoMachine, type MachineFacts } from "./machineChoice.ts";

const GB = 1024 ** 3;
const machine = (
  label: string,
  memoryGb: number,
  running: number,
  diskGb: number | null,
  busyCiJobs: number | null = null,
  totalGb = 32,
): MachineFacts => ({
  environmentId: label,
  label,
  totalMemoryBytes: totalGb * GB,
  availableMemoryBytes: memoryGb * GB,
  busyCiJobs,
  runningThreadCount: running,
  freeDiskBytes: diskGb === null ? null : diskGb * GB,
});

describe("chooseAutoMachine", () => {
  it("prefers the fewest running threads for the machine's size", () => {
    // One more makes 5 on 40 GB, against 3 on 17 GB.
    expect(
      chooseAutoMachine([
        machine("mini", 11, 2, 500, null, 17),
        machine("pc", 7, 4, 100, null, 40),
      ]),
    ).toEqual({ kind: "chosen", environmentId: "pc", reason: "fewest agents for its size" });
  });

  it("then the most available memory, equal machines reporting slightly different totals", () => {
    expect(
      chooseAutoMachine([
        machine("pc-a", 7.4, 1, 500, null, 37.91),
        machine("pc-b", 11.4, 1, 100, null, 37.9),
      ]),
    ).toEqual({ kind: "chosen", environmentId: "pc-b", reason: "most free memory" });
  });

  it("then fewer busy CI jobs, an unknown count never deciding", () => {
    expect(
      chooseAutoMachine([machine("studio-a", 8, 1, 500, 2), machine("studio-b", 8, 1, 100, 0)]),
    ).toEqual({ kind: "chosen", environmentId: "studio-b", reason: "fewest busy CI jobs" });
    expect(
      chooseAutoMachine([machine("studio-a", 8, 1, 50, null), machine("studio-b", 8, 1, 100, 0)]),
    ).toMatchObject({ environmentId: "studio-b", reason: "most free disk" });
  });

  it("then more free disk, with unknown disk last", () => {
    expect(
      chooseAutoMachine([
        machine("old", 8, 1, null),
        machine("studio-a", 8, 1, 50),
        machine("studio-b", 8, 1, 145),
      ]),
    ).toEqual({ kind: "chosen", environmentId: "studio-b", reason: "most free disk" });
  });

  it("says when only one machine is eligible", () => {
    expect(chooseAutoMachine([machine("studio-a", 1, 9, 1)])).toMatchObject({
      environmentId: "studio-a",
      reason: "only eligible machine",
    });
  });

  it("reports an error when no machine is eligible", () => {
    expect(chooseAutoMachine([])).toEqual({
      kind: "none",
      reason: "No eligible machine is online",
    });
  });
});

describe("autoWeight", () => {
  it("leaves a laptop out until its preference is set", () => {
    expect(autoWeight(null, "laptop")).toBe(0);
    expect(autoWeight(50, "laptop")).toBe(50);
    expect(autoWeight(null, "mac-mini")).toBe(50);
    expect(autoWeight(0, "mac-mini")).toBe(0);
  });
});
