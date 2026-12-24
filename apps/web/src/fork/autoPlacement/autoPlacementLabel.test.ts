import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { autoPlacementLabel } from "./autoPlacementLabel";

const environments = [
  { environmentId: "studio-a", label: "studio-a" },
  { environmentId: "studio-b", label: "studio-b" },
];

describe("autoPlacementLabel", () => {
  it("names the machine on the chip and why Auto chose it in the tooltip", () => {
    expect(
      autoPlacementLabel(mSource, {
        placement: {
          pending: false,
          failed: false,
          lastChosen: { environmentId: "studio-b", reason: "most free memory" },
        },
        environmentId: "studio-b",
        environments,
      }),
    ).toEqual({ chip: "studio-b", detail: "Auto chose studio-b: most free memory" });
  });

  it("says so when no machine is eligible", () => {
    expect(
      autoPlacementLabel(mSource, {
        placement: { pending: false, failed: true, lastChosen: null },
        environmentId: null,
        environments,
      }).chip,
    ).toBe("Auto · no eligible machine online");
  });
});
