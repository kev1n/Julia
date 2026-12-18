import {
  threadTriageGroupLabel,
  type ThreadTriageGroup,
} from "@t3tools/client-runtime/state/thread-triage-order";
import { useMessages } from "gt-react";

import { SortableSidebarMarker } from "../../components/sidebar/SidebarListMarkers";
import { sidebarStageHeaderKey } from "./sidebarStages";

/** Fork: a stage's heading in the sidebar's open threads. Not a drop target. */
export function SidebarStageHeader(props: {
  stage: ThreadTriageGroup;
  count: number;
  dimmed: boolean;
}) {
  const m = useMessages();
  return (
    <SortableSidebarMarker
      marker="stage-header"
      projectKey={sidebarStageHeaderKey(props.stage)}
      dimmed={props.dimmed}
      data-testid={`sidebar-stage-${props.stage}`}
      className="flex h-8 items-center justify-between px-2 text-xs font-medium text-sidebar-muted-foreground"
    >
      <span>{threadTriageGroupLabel(props.stage, m)}</span>
      <span className="font-normal tabular-nums">{props.count}</span>
    </SortableSidebarMarker>
  );
}
