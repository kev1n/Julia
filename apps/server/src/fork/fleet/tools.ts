/**
 * Fork: the fleet toolkit. What other agents on the fleet's machines are
 * doing, and a way to read or message their threads. Every answer carries
 * `asOf` and per-environment `coverage`, so "no matches" never hides an
 * offline machine.
 */
import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadReadInput,
  OrchestratorMcpThreadReadPage,
  OrchestratorMcpThreadSendResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { FleetCoverage, FleetLifecycle } from "./model.ts";

const Envelope = {
  asOf: Schema.String,
  hub: Schema.Literals(["reachable", "unreachable", "not-configured"]),
  coverage: Schema.Array(FleetCoverage),
};

const ThreadSummary = Schema.Struct({
  environmentId: Schema.String,
  machine: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  lifecycle: FleetLifecycle,
  repo: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  checkout: Schema.NullOr(Schema.String),
  lastActivityAt: Schema.NullOr(Schema.String),
  /** The machine has missed heartbeats; this record may be out of date. */
  stale: Schema.Boolean,
});

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OrchestratorMcpService.OrchestratorMcpService,
  ServerEnvironment.ServerEnvironment,
];
const shared = { failure: OrchestratorMcpFailure, failureMode: "return" as const, dependencies };

const FleetListTool = Tool.make("t3_fleet_list", {
  ...shared,
  description:
    "List T3 threads on every machine in your fleet (labels in coverage) with lifecycle (running, idle, settled), repository, branch and checkout. includeInactive=true adds settled threads; archived ones are never listed. coverage says which machines answered and how fresh their data is.",
  parameters: Schema.Struct({
    includeInactive: Schema.optional(Schema.Boolean),
    repo: Schema.optional(
      Schema.String.annotate({
        description: "Only this repository key; 'current' for the calling thread's repository.",
      }),
    ),
  }),
  success: Schema.Struct({ ...Envelope, threads: Schema.Array(ThreadSummary) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const FleetThreadReadTool = Tool.make("t3_fleet_thread_read", {
  ...shared,
  description:
    "Read a thread on any machine in your fleet, fetched from the machine that owns it. Same paging as t3_thread_read: continue with afterPosition=nextPosition; recover long items with itemId and textOffset.",
  parameters: Schema.Struct({
    ...OrchestratorMcpThreadReadInput.fields,
    environmentId: Schema.String,
  }),
  success: Schema.Struct({
    ...Envelope,
    environmentId: Schema.String,
    result: OrchestratorMcpThreadReadPage,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const FleetThreadSendTool = Tool.make("t3_fleet_thread_send", {
  ...shared,
  description:
    "Send a message to a thread on any machine in your fleet about that thread's own work. It is not for handing a new task to another machine; for that, use delegate_task with machine. Nothing notifies you when the thread answers: to wait for the answer, call t3_thread_wait with the same environmentId and the returned runId, then read it with t3_fleet_thread_read. The owning machine checks that the target runs within this thread's permission modes. mode: auto (start if idle, steer an active turn, else queue), queue, or steer; restart is not offered across machines. idempotencyKey is required: retrying with the same key delivers at most once. If the outcome is 'unknown' (timeout or lost answer), it was not retried for you; retry with the same idempotencyKey.",
  parameters: Schema.Struct({
    environmentId: Schema.String,
    threadId: Schema.String,
    message: Schema.String,
    mode: Schema.optional(Schema.Literals(["auto", "queue", "steer"])),
    idempotencyKey: Schema.String,
  }),
  success: Schema.Struct({
    ...Envelope,
    outcome: Schema.Literals(["delivered", "unknown"]),
    result: Schema.NullOr(OrchestratorMcpThreadSendResult),
    note: Schema.optional(Schema.String),
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const FleetToolkit = Toolkit.make(FleetListTool, FleetThreadReadTool, FleetThreadSendTool);

export type FleetThreadSummary = typeof ThreadSummary.Type;
