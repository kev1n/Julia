/**
 * Fork: `t3 tickets connect` saves the ticket service on the running server as Settings does, for
 * machines that are set up by a script. The token comes from a file, since arguments are visible to
 * every process on the machine.
 */
import * as NodeWS from "@effect/platform-node/NodeWS";
import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { IssueTrackerConnectionError } from "@t3tools/contracts/issue";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { TICKETS_KIND } from "@t3tools/issue-tracker-tickets/shared/ticketLinks";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { baseDirFlag, resolveCliAuthConfig } from "../../cli/config.ts";
import { serverClient } from "../../cli/runningServer.ts";
import * as ServerConfig from "../../config.ts";
import { readLiveServerRuntimeState } from "../../serverRuntimeState.ts";

class TicketsCommandError extends Schema.TaggedError<TicketsCommandError>()("TicketsCommandError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override readonly [Runtime.errorReported] = false;
}
const isTicketsCommandError = Schema.is(TicketsCommandError);
const isConnectionError = Schema.is(IssueTrackerConnectionError);

/** The running server's RPC, signed in for as long as the scope lasts. */
const rpcClient = Effect.fn("cli.tickets.rpcClient")(function* (origin: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* Effect.acquireRelease(
    auth.issueSession({
      scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope],
      subject: "cli",
      label: "t3 tickets cli",
      ttl: Duration.minutes(2),
    }),
    ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
  );
  const url = new URL("/ws", origin);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(url.toString(), {
          headers: { authorization: `Bearer ${session.token}` },
        }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(protocol));
});

const connectCommand = Command.make("connect", {
  baseDir: baseDirFlag,
  address: Flag.String("address").pipe(
    Flag.withDescription("Where the service answers, as http(s)://host[:port]."),
  ),
  tokenFile: Flag.String("token-file").pipe(
    Flag.withDescription("A file that holds the token and nothing else."),
  ),
  project: Flag.String("project").pipe(
    Flag.withDescription(
      "Also list the tickets in this project (id or folder). Tickets open from chats without it.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Check the ticket service's address and token and save them here."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { mode } = yield* fs.stat(flags.tokenFile);
      if ((mode & 0o077) !== 0) {
        return yield* new TicketsCommandError({
          message: `Others on this machine can read ${flags.tokenFile}. Run chmod 600 on it, then try again.`,
        });
      }
      const token = (yield* fs.readFileString(flags.tokenFile)).trim();
      if (token === "") {
        return yield* new TicketsCommandError({ message: `${flags.tokenFile} is empty.` });
      }
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
      if (Option.isNone(running)) {
        return yield* new TicketsCommandError({
          message: "This needs a running T3 Code server. Start t3 or select its --base-dir.",
        });
      }
      const { origin } = running.value;
      yield* Effect.gen(function* () {
        const client = yield* rpcClient(origin);
        // Looked up first, so a wrong name saves nothing.
        const project = Option.isNone(flags.project)
          ? null
          : yield* serverClient(origin, [AuthOrchestrationReadScope]).pipe(
              Effect.flatMap((http) => http.projects.snapshot({ headers: {} })),
              Effect.map(({ projects }) => {
                const named = Option.getOrThrow(flags.project);
                const folder = path.resolve(named);
                return projects.find(
                  ({ id, workspaceRoot }) => id === named || workspaceRoot === folder,
                );
              }),
            );
        if (project === undefined) {
          return yield* new TicketsCommandError({
            message: `No project is registered as ${Option.getOrThrow(flags.project)}.`,
          });
        }
        const connection = yield* client[WS_METHODS.issueTrackersConnect]({
          tracker: TICKETS_KIND,
          token,
          fields: { address: flags.address },
        });
        yield* Console.log(`Connected to ${flags.address} as ${connection.account}.`);
        const scope = connection.scopes[0]?.key;
        if (project === null || scope === undefined) return;
        yield* client[WS_METHODS.issueTrackersBindProject]({
          projectId: project.id,
          binding: { tracker: TICKETS_KIND, scope },
        });
        yield* Console.log(`${project.title} lists its tickets.`);
      }).pipe(
        Effect.scoped,
        Effect.timeout("45 seconds"),
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerConfig.layer(config)),
          ),
        ),
        Effect.provideService(Logger.LogToStderr, true),
      );
    }).pipe(
      Effect.mapError((cause) =>
        isTicketsCommandError(cause)
          ? cause
          : new TicketsCommandError({
              message: isConnectionError(cause)
                ? cause.detail
                : "The ticket service could not be saved. Check the token file, and that the server is running and up to date.",
              cause,
            }),
      ),
      Effect.tapError((error) => Console.error(error.message)),
    ),
  ),
);

export const ticketsCommand = Command.make("tickets").pipe(
  Command.withDescription("Connect the running server to your own ticket service."),
  Command.withSubcommands([connectCommand]),
);
