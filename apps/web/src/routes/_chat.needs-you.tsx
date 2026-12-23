import { createFileRoute } from "@tanstack/react-router";

import { NeedsYouPage } from "../fork/captains/NeedsYouPage";

export const Route = createFileRoute("/_chat/needs-you")({
  component: NeedsYouPage,
});
