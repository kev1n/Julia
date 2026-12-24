import { createForkPagesAtom } from "@t3tools/client-runtime/state/fork-pages";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentIdentitiesAtom } from "../../state/presentation";

/** Fork: the user's own web apps, of every machine (FORK.md "Outside pages"). */
export const pagesAtom = createForkPagesAtom(
  connectionAtomRuntime,
  Atom.make((get) => get(environmentIdentitiesAtom).map(({ environmentId }) => environmentId)),
);
