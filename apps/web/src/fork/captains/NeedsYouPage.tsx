import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { needGroups } from "@t3tools/client-runtime/state/needs-you";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openCaptainDialog } from "./captainActions";
import { needsYouAtom, outsideAsksAtom, useCaptains } from "./captainsState";
import { NeedGroupSection } from "./NeedGroupSection";

function NothingWaits() {
  const navigate = useNavigate();
  const gt = useGT();
  const first = useCaptains().captains[0];
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>Nothing needs you</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button
          variant="outline"
          onClick={() => {
            if (!first) return openCaptainDialog(null);
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(first.thread.environmentId, first.thread.id),
              ),
            });
          }}
        >
          {first ? gt`Message ${{ name: first.captain.name }}` : gt`New captain`}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** Fork: everything that waits on the user, over all captains, threads and machines, in one list. */
export function NeedsYouPage() {
  const gt = useGT();
  const groups = needGroups(useAtomValue(needsYouAtom), useAtomValue(outsideAsksAtom));
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader backToThreads electron={isElectron}>
        <WorkspaceBreadcrumb ariaLabel={gt`Needs you`}>
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">
              <T>Needs you</T>
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto bg-background" data-testid="needs-you-list">
        <WorkspacePageContainer className="min-h-full gap-5">
          {groups.length === 0 ? <NothingWaits /> : null}
          {groups.map((group) => (
            <NeedGroupSection key={group.key} group={group} />
          ))}
        </WorkspacePageContainer>
      </div>
    </SidebarInset>
  );
}
