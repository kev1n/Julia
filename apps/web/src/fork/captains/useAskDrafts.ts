import {
  type AskDrafts,
  type AskDraftStore,
  listedDrafts,
} from "@t3tools/client-runtime/state/ask-drafts";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useState } from "react";

/** Fork: the unfinished answers of all questions, kept while the page that calls it is open. */
export function useAskDrafts(needs: ReadonlyArray<Need>): AskDraftStore {
  const [all, update] = useState<AskDrafts>({});
  const [onWay] = useState(() => new Set<string>());
  const drafts = listedDrafts(all, new Set(needs.map(({ key }) => key)));
  if (drafts !== all) update(drafts);
  return { drafts, update, onWay };
}
