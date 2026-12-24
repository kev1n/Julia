/** Fork: a captain that starts with a thread of its own instead of taking one over. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { Captain } from "@t3tools/contracts/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { readEnvironmentProviders } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { saveCaptain } from "./captainActions";

function newThreadDefaults(project: EnvironmentProject) {
  const config = appAtomRegistry
    .get(environmentPresentations.serverConfigsAtom)
    .get(project.environmentId);
  if (!config) return null;
  const { settings } = resolveProjectSettings(config.settings, project.id, project);
  const modelSelection =
    settings.defaultModelSelection ??
    resolveProjectDefaultProviderModelSelection(
      readEnvironmentProviders(project.environmentId) ?? [],
      config.settings,
      project.id,
    );
  return modelSelection && { modelSelection, runtimeMode: settings.defaultRuntimeMode };
}

/** The new captain's thread, or null after saying why there is none. */
export async function createCaptain(
  project: EnvironmentProject,
  captain: Captain,
): Promise<ScopedThreadRef | null> {
  const m = await getMessages();
  const failed = (description: string) => {
    toastManager.add(
      stackedThreadToast({ type: "error", title: m(msg("Could not create thread")), description }),
    );
    return null;
  };
  const defaults = newThreadDefaults(project);
  if (!defaults) return failed(m(msg("Enable a provider in Settings to send a message")));
  const ref = scopeThreadRef(project.environmentId, newThreadId());
  const created = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.create,
    {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        projectId: project.id,
        title: captain.name,
        ...defaults,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      },
    },
    { reportFailure: false },
  );
  if (created._tag === "Failure") {
    if (isAtomCommandInterrupted(created)) return null;
    return failed(
      thrownErrorMessage(squashAtomCommandFailure(created), m) ?? m(msg("An error occurred.")),
    );
  }
  return (await saveCaptain(ref, captain)) ? ref : null;
}
