/**
 * Fork: opening a thread whose history is in Azure starts its restore; this says so, and
 * says plainly when Azure was unreachable, in the composer's activity slot in place of "Syncing
 * messages". What a thread lost for good, its own timeline says (server `keptMessages.ts`).
 */
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { ForkThreadHistoryStatus } from "@t3tools/contracts/forkThreadHistory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { CloudDownloadIcon, CloudOffIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "../../components/chat/ComposerBannerStack";
import { InlineButton } from "../../components/ui/button";
import { serverEnvironment } from "../../state/server";

const NO_THREAD = Atom.make(AsyncResult.initial<ForkThreadHistoryStatus, never>());

export function useThreadHistoryBanner(
  threadRef: ScopedThreadRef | null,
): ComposerBannerStackItem | null {
  const atom =
    threadRef === null
      ? NO_THREAD
      : serverEnvironment.threadHistory({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        });
  const status = Option.getOrNull(AsyncResult.value(useAtomValue(atom)));
  const retry = useAtomRefresh(atom);
  const gt = useGT();
  switch (status?.state) {
    case "restoring":
      return {
        id: "fork-thread-history",
        variant: "info",
        group: "environment",
        icon: <CloudDownloadIcon />,
        title: gt`Restoring this thread's history`,
        description: gt`It was moved to Azure when the thread settled.`,
      };
    case "unavailable":
      return {
        id: "fork-thread-history",
        variant: "error",
        group: "environment",
        icon: <CloudOffIcon />,
        title: gt`History unavailable`,
        description: status.message ?? gt`Azure could not be reached.`,
        actions: (
          <InlineButton onClick={retry}>
            <T>Retry</T>
          </InlineButton>
        ),
      };
    default:
      return null;
  }
}
