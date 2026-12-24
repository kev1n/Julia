/** Fork: sends the user's answer to one ask; every other ask stays (FORK.md "Captains"). */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { createAskAnswers } from "@t3tools/client-runtime/state/asks";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";
import { forkAsks } from "./captainsState";

export const askAnswers = createAskAnswers({
  registry: appAtomRegistry,
  forkAsks,
  threads: threadEnvironment,
  newId: uuidv4,
  onFailure: async (error) => {
    const m = await getMessages();
    Dialog.alert(
      m(msg("Your answer was not sent")),
      thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    );
  },
});
