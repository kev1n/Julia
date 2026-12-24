/** Fork: every write a captain's screens make, and the dialog that makes or changes one. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { reorderCaptains, type CaptainEntry } from "@t3tools/client-runtime/state/captains";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type Captain, type CrewJob } from "@t3tools/contracts/captain";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentScopeDenied } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { readCaptains } from "./captainsState";

/** Says why a write failed. Returns whether it went through. */
async function writeThread(
  ref: ScopedThreadRef,
  change: { readonly captain?: Captain | null; readonly crew?: CrewJob | null },
): Promise<boolean> {
  const m = await getMessages();
  const failed = (description: string) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("The change was not saved")),
        description,
      }),
    );
    return false;
  };
  if (readEnvironmentScopeDenied(ref.environmentId, AuthOrchestrationOperateScope))
    return failed(m(msg("This connection cannot change threads.")));
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.updateMetadata,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, ...change } },
    { reportFailure: false },
  );
  if (result._tag === "Success") return true;
  if (isAtomCommandInterrupted(result)) return false;
  return failed(
    thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
  );
}

/** A captain is in no crew, so a thread that becomes one leaves its own. */
export const saveCaptain = (ref: ScopedThreadRef, captain: Captain | null) =>
  writeThread(ref, captain === null ? { captain } : { captain, crew: null });

export const addToCrew = (ref: ScopedThreadRef, captain: CaptainEntry) =>
  writeThread(ref, {
    crew: {
      captain: scopeThreadRef(captain.thread.environmentId, captain.thread.id),
      state: "open",
    },
  });

export const removeFromCrew = (ref: ScopedThreadRef) => writeThread(ref, { crew: null });

export async function moveCaptain(movedKey: string, overKey: string): Promise<void> {
  await Promise.all(
    reorderCaptains(readCaptains().captains, movedKey, overKey).map(({ entry, position }) =>
      saveCaptain(scopeThreadRef(entry.thread.environmentId, entry.thread.id), {
        ...entry.captain,
        position,
      }),
    ),
  );
}

/** A new captain goes last. */
export const nextCaptainPosition = () =>
  Math.max(-1, ...readCaptains().captains.map((entry) => entry.captain.position)) + 1;

/** `thread` null makes a new thread for the captain. */
export type CaptainDialogRequest = { readonly thread: ScopedThreadRef | null };

export const useCaptainDialog = create<{ readonly request: CaptainDialogRequest | null }>(() => ({
  request: null,
}));

export const openCaptainDialog = (thread: ScopedThreadRef | null) =>
  useCaptainDialog.setState({ request: { thread } });
