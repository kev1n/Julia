import {
  THREAD_TRIAGE_GROUP_LABEL,
  type ThreadTriageGroup,
} from "@t3tools/client-runtime/state/thread-triage-order";

import { SortableSidebarMarker } from "../../components/sidebar/SidebarListMarkers";
import { CollapsibleSectionHeader } from "../../components/ui/collapsible-section-header";

/**
 * Fork: a stage's small heading inside a project folder of the open threads.
 * Clicking it collapses or expands the stage. Not a drop target.
 */
export function SidebarStageHeader(props: {
  projectKey: string;
  stage: ThreadTriageGroup;
  expanded: boolean;
  onToggle: () => void;
  dimmed: boolean;
}) {
  return (
    <SortableSidebarMarker
      marker="stage-header"
      projectKey={props.projectKey}
      stage={props.stage}
      dimmed={props.dimmed}
      data-testid={`sidebar-stage-${props.stage}`}
      className="relative pl-5"
    >
      <CollapsibleSectionHeader expanded={props.expanded} onClick={props.onToggle}>
        {THREAD_TRIAGE_GROUP_LABEL[props.stage]}
      </CollapsibleSectionHeader>
    </SortableSidebarMarker>
  );
}
