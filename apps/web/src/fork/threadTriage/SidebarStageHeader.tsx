import {
  threadTriageGroupLabel,
  type ThreadTriageGroup,
} from "@t3tools/client-runtime/state/thread-triage-order";
import { useMessages } from "gt-react";

import { SortableSidebarMarker } from "../../components/sidebar/SidebarListMarkers";

/** Fork: a stage's small heading inside a project folder of the open threads. Not a drop target. */
export function SidebarStageHeader(props: {
  projectKey: string;
  stage: ThreadTriageGroup;
  count: number;
  dimmed: boolean;
}) {
  const m = useMessages();
  return (
    <SortableSidebarMarker
      marker="stage-header"
      projectKey={props.projectKey}
      stage={props.stage}
      dimmed={props.dimmed}
      data-testid={`sidebar-stage-${props.stage}`}
      className="flex h-6 items-center justify-between pr-2 pl-7 text-xs text-sidebar-muted-foreground"
    >
      <span>{threadTriageGroupLabel(props.stage, m)}</span>
      <span className="tabular-nums">{props.count}</span>
    </SortableSidebarMarker>
  );
}
