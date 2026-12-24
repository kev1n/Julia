import { createFileRoute } from "@tanstack/react-router";

import { OutsidePage } from "../fork/pages/OutsidePage";

export const Route = createFileRoute("/_chat/pages/$pageId")({
  component: function PageRoute() {
    return <OutsidePage pageId={Route.useParams().pageId} />;
  },
});
