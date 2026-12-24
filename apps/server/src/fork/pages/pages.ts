/**
 * Fork: the user's own web apps. `fork-pages.json` beside the server's own files names them; the
 * clients show each at its own address. For signed-in clients only, never for agents.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the folder of the server's own files
import * as NodePath from "node:path";

import { ForkPage, type ForkPages } from "@t3tools/contracts/forkPages";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";

const FILE = "fork-pages.json";

const decodePages = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(ForkPage)));

const isWebAddress = (url: string) => /^https?:$/.test(URL.parse(url)?.protocol ?? "");

export const listPages = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const { environmentIdPath } = yield* ServerConfig.ServerConfig;
  const path = NodePath.join(NodePath.dirname(environmentIdPath), FILE);
  if (!(yield* files.exists(path))) return { pages: [] };
  const pages = yield* files.readFileString(path).pipe(Effect.flatMap(decodePages));
  return { pages: pages.filter(({ url }) => isWebAddress(url)) };
}).pipe(
  Effect.catch((error) =>
    Effect.succeed({ pages: [], error: `${FILE} could not be read: ${error.message}` }),
  ),
  Effect.map((read): ForkPages => read),
);
