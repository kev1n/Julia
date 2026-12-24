import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { useEffect, useEffectEvent, useState } from "react";

import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

type RunFold = Extract<ThreadFeedEntry, { readonly type: "run-fold" }>;

/** Opens and closes a fold, and loads the work the server left out until it is opened. */
export function useDeferredWork(props: {
  readonly fold: Pick<RunFold, "runId" | "expanded" | "deferredWorkItemIds"> | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onToggle: (runId: RunId) => void;
}) {
  const { environmentId, fold, threadId } = props;
  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const anchorsKey = fold?.deferredWorkItemIds?.join("\n") ?? "";
  const expanded = fold?.expanded === true;
  const [loadFailed, setLoadFailed] = useState(false);
  const load = () => {
    if (!anchorsKey) return;
    void Promise.all(
      anchorsKey
        .split("\n")
        .map((workAnchorId) => loadWork({ environmentId, input: { threadId, workAnchorId } })),
    ).then((results) =>
      setLoadFailed(
        results.some((result) => result._tag === "Failure" || result.value._tag === "error"),
      ),
    );
  };
  const loadOnExpand = useEffectEvent(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restored expanded folds load their deferred server history on mount.
  useEffect(() => {
    if (expanded && anchorsKey && environmentId && threadId) loadOnExpand();
  }, [expanded, anchorsKey, environmentId, threadId]);
  const failed = anchorsKey !== "" && loadFailed;
  return {
    failed,
    loading: expanded && anchorsKey !== "" && !loadFailed,
    toggle: () => {
      setLoadFailed(false);
      if (failed && expanded) load();
      else if (fold) props.onToggle(fold.runId);
    },
  };
}
