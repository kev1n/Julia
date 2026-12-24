import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { TriageMarker } from "./TriageMarker";

describe("TriageMarker", () => {
  it("draws urgency and importance as bar heights on a cataloged row", async () => {
    await using screen = await render(
      <TriageMarker triage={{ urgency: "high", importance: "low", stage: "doing" }} />,
      { router: false },
    );
    const marker = screen.getByRole("img", { name: "High urgency, low importance" });
    await expect.element(marker).toBeVisible();
    const heights = [...marker.element().querySelectorAll("rect")]
      .slice(2)
      .map((bar) => bar.getAttribute("height"));
    expect(heights).toEqual(["12", "4"]);
  });

  it("draws nothing on an uncataloged row", async () => {
    await using screen = await render(<TriageMarker triage={null} />, { router: false });
    expect(screen.container.innerHTML).toBe("");
  });
});
