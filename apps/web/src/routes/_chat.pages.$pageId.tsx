import { createFileRoute } from "@tanstack/react-router";

import { OutsidePage } from "../fork/pages/OutsidePage";

export const Route = createFileRoute("/_chat/pages/$pageId")({
  validateSearch: (raw: Record<string, unknown>): { at?: string | undefined } =>
    typeof raw.at === "string" ? { at: raw.at } : {},
  component: function PageRoute() {
    return <OutsidePage pageId={Route.useParams().pageId} at={Route.useSearch().at} />;
  },
});
