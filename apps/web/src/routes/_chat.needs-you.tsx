import { createFileRoute } from "@tanstack/react-router";

import { NeedsYouPage } from "../fork/captains/NeedsYouPage";

export const Route = createFileRoute("/_chat/needs-you")({
  component: NeedsYouPage,
  /** The captain whose questions come first, by its key. */
  validateSearch: (raw: Record<string, unknown>): { captain?: string } =>
    typeof raw.captain === "string" ? { captain: raw.captain } : {},
});
