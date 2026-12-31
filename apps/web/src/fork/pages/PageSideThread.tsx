import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadForPageLink } from "@t3tools/client-runtime/state/fork-pages";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { SubagentPaneHeader } from "../../components/chat/SideThreadPane";
import { PreviewPanelShell } from "../../components/preview/PreviewPanelShell";
import { ConnectedWorkflowThreadPane } from "../../components/workflows/WorkflowThreadPane";
import { useRightPanelSheetLayout } from "../../hooks/useRightPanelSheetLayout";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { pageThreadEnvironmentsAtom } from "./pagesState";

/** Wide enough for the message box with its model and send button. */
const DEFAULT_WIDTH = 460;

/** Fork: the thread that belongs to what a page shows, as the chat it is anywhere (FORK.md "Outside pages"). */
export function PageSideThread(props: { readonly href: string; readonly onClose: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const thread = threadForPageLink(useAtomValue(pageThreadEnvironmentsAtom), props.href);
  const title = useQuietThreadShell(thread)?.title;
  // No room for both: the chat covers the page until it is closed.
  const covers = useRightPanelSheetLayout();
  const pane = (
    <>
      <SubagentPaneHeader
        title={title ?? gt`Thread`}
        onOpenInMainView={
          thread === null
            ? undefined
            : () =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(thread),
                })
        }
        onClose={props.onClose}
      />
      {thread === null ? (
        <p className="p-4 text-sm text-muted-foreground" role="status">
          {props.href === ""
            ? gt`This has no thread yet.`
            : gt`This thread is on a machine that is not connected here.`}
        </p>
      ) : (
        <ConnectedWorkflowThreadPane key={scopedThreadKey(thread)} threadRef={thread} />
      )}
    </>
  );
  return covers ? (
    <div className="absolute inset-0 z-10 flex flex-col bg-background">{pane}</div>
  ) : (
    <PreviewPanelShell
      mode="inline"
      widthStorageKey="fork-page-side-thread-width"
      defaultWidth={DEFAULT_WIDTH}
    >
      {pane}
    </PreviewPanelShell>
  );
}
