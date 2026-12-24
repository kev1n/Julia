/** Fork: sends the user's answer to one ask; every other ask stays (FORK.md "Captains"). */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { createAskAnswers } from "@t3tools/client-runtime/state/asks";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import { forkAsks } from "./captainsState";

export const askAnswers = createAskAnswers({
  registry: appAtomRegistry,
  forkAsks,
  threads: threadEnvironment,
  newId: randomUUID,
  onFailure: async (error) => {
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Your answer was not sent")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  },
});
