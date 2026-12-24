// oxlint-disable effecttsgo/global-date -- stamps fork records with wall-clock time
/**
 * Fork: who a peer request comes from. The source server vouches for
 * the calling thread; the receiving server acts for it as a client whose
 * permission ceiling is that thread's runtime mode.
 */
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { clientModeCeiling, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { isClaudeOnly, publicTitle } from "../claudeOnly.ts";
import { type FleetConfig, FleetOperationError, fleetRequest } from "./config.ts";
import type { FleetSnapshot } from "./model.ts";

export const PeerSource = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  runtimeMode: RuntimeMode,
  /** What the calling agent runs on, and whether its thread is claude-only (`../claudeOnly.ts`). */
  driver: Schema.optional(Schema.String),
  claudeOnly: Schema.optional(Schema.Boolean),
});
export type PeerSource = typeof PeerSource.Type;

export const peerScope = (environmentId: string, source: PeerSource): McpInvocationScope => ({
  environmentId: environmentId as McpInvocationScope["environmentId"],
  capabilities: new Set(["orchestration"]),
  issuedAt: Date.now(),
  requestNamespace: `fleet:${source.environmentId}:${source.threadId}`,
  thread: undefined,
  client: {
    sessionId: `fleet:${source.environmentId}:${source.threadId}`,
    label: `${source.label} · ${source.title}`,
    access: source.runtimeMode,
    ...(source.driver === undefined ? {} : { driver: source.driver }),
  },
});

/** What the peer needs to keep claude-only text from other models. */
export const callerModelFacts = (
  scope: McpInvocationScope,
  caller: OrchestrationV2ThreadShell | undefined,
): Pick<PeerSource, "driver" | "claudeOnly"> => ({
  ...(scope.thread?.driver === undefined ? {} : { driver: scope.thread.driver }),
  ...(caller !== undefined && isClaudeOnly(caller) ? { claudeOnly: true } : {}),
});

/** The caller as a peer hears of it: its thread, or the client when no thread is calling. */
export const peerSourceOf = (
  self: { readonly environmentId: string; readonly label: string },
  scope: McpInvocationScope,
  caller: OrchestrationV2ThreadShell | undefined,
): PeerSource => ({
  environmentId: self.environmentId,
  label: self.label,
  threadId: caller?.id ?? `client:${scope.client?.sessionId ?? "unknown"}`,
  title: caller === undefined ? (scope.client?.label ?? "client") : publicTitle(caller),
  runtimeMode: caller?.runtimeMode ?? clientModeCeiling(scope.client).runtimeMode,
  ...callerModelFacts(scope, caller),
});

export type PeerReply<A> =
  | { readonly ok: true; readonly result: A }
  | {
      readonly ok: false;
      readonly failure: { code: OrchestratorMcpFailure["code"]; message: string };
    };

/** One request to the machine that owns a thread; a failure names that machine. */
export const askPeer = <A>(
  config: FleetConfig,
  target: FleetSnapshot,
  path: string,
  body: unknown,
) =>
  Effect.tryPromise({
    try: () => fleetRequest(config, `${target.baseUrl}/fork/fleet/${path}`, body),
    catch: (cause) => new FleetOperationError({ cause }),
  }).pipe(
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `${target.label} did not answer: ${String(error.cause ?? error)}`,
        }),
    ),
    Effect.flatMap((reply) => {
      const typed = reply as PeerReply<A>;
      return typed.ok
        ? Effect.succeed(typed.result)
        : Effect.fail(
            new OrchestratorMcpFailure({
              code: typed.failure.code,
              message: `${target.label}: ${typed.failure.message}`,
            }),
          );
    }),
  );
