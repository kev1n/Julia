import { assert, describe, it } from "@effect/vitest";
import { CLAUDE_ONLY_TAG } from "@t3tools/contracts/threadTags";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { peerScope } from "./fleet/peer.ts";

const OPUS: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-6",
};
const ASTRA: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.3-astra",
};
const environmentId = EnvironmentId.make("environment:claude-only");
const MAIL = ThreadId.make("thread:mail");
const ASKER = ThreadId.make("thread:asker");

/** An agent of the thread `ASKER`, running on `driver`. */
const agentOn = (driver: string | undefined): McpInvocationScope => ({
  environmentId,
  requestNamespace: "session:asker",
  thread: {
    threadId: ASKER,
    providerSessionId: "session:asker",
    providerInstanceId: ASTRA.instanceId,
    driver,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** The same agent asking from another machine. */
const agentElsewhere = (driver: string | undefined) =>
  peerScope(environmentId, {
    environmentId: "environment:elsewhere",
    label: "elsewhere",
    threadId: ASKER,
    title: "Asker",
    runtimeMode: "full-access",
    ...(driver === undefined ? {} : { driver }),
  });

const run = <A, E>(
  body: (services: {
    readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
    readonly mcp: OrchestratorMcpService.OrchestratorMcpService["Service"];
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("claude-only");
    const adapter = (selection: ModelSelection) =>
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId: selection.instanceId,
        driver: ProviderDriverKind.make(selection.instanceId),
        model: selection.model,
        cwd,
        capabilities: ClaudeProviderCapabilities,
        turns: [],
      });
    const layerTest = OrchestratorMcpService.layer.pipe(
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-claude-only-",
          name: "claude-only",
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
            adapter(OPUS),
            adapter(ASTRA),
          ]),
        }),
      ),
    );
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
      const create = (threadId: ThreadId, title: string, tags?: ReadonlyArray<string>) =>
        orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create:${threadId}`),
          threadId,
          projectId: ProjectId.make("project:claude-only"),
          title,
          modelSelection: OPUS,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          ...(tags === undefined ? {} : { tags }),
          createdBy: "user",
          creationSource: "web",
        });
      yield* create(MAIL, "Mail - Ada: Refund", [CLAUDE_ONLY_TAG]);
      yield* create(ASKER, "Asker");
      yield* orchestrator.dispatch(ask("first", "My card number is wrong"));
      return yield* body({ orchestrator, mcp });
    }).pipe(Effect.provide(layerTest));
  });

const ask = (key: string, text: string, modelSelection?: ModelSelection) =>
  ({
    type: "message.dispatch",
    commandId: CommandId.make(`ask:${key}`),
    threadId: MAIL,
    messageId: MessageId.make(`message:${key}`),
    text,
    attachments: [],
    ...(modelSelection === undefined ? {} : { modelSelection }),
    dispatchMode: { type: "queue_after_active" },
    createdBy: "user",
    creationSource: "web",
  }) satisfies OrchestrationV2Command;

describe("a claude-only thread", () => {
  it.effect("is read and listed by agents on Claude alone, here and on another machine", () =>
    run(({ mcp }) =>
      Effect.gen(function* () {
        for (const { scope, reads } of [
          { scope: agentOn("claudeAgent"), reads: true },
          { scope: agentOn("codex"), reads: false },
          { scope: agentOn(undefined), reads: false },
          { scope: agentElsewhere("claudeAgent"), reads: true },
          // A machine on an older version does not say what its agent runs on.
          { scope: agentElsewhere(undefined), reads: false },
        ]) {
          const read = yield* Effect.exit(mcp.readThread(scope, { threadId: MAIL }));
          assert.equal(Exit.isSuccess(read), reads);
          const list = yield* mcp.listThreads(scope, { allProjects: true });
          assert.deepEqual(
            list.threads.map((thread) => thread.threadId).toSorted(),
            reads ? [ASKER, MAIL] : [ASKER],
          );
        }
      }),
    ),
  );

  it.effect("takes a message from an agent on another model without showing its title", () =>
    run(({ mcp }) =>
      Effect.gen(function* () {
        const sent = yield* mcp.sendToThread(agentElsewhere(undefined), {
          threadId: MAIL,
          message: "The build is green.",
          clientRequestId: "result",
        });
        assert.notInclude(sent.link, "Ada");
      }),
    ),
  );

  it.effect("runs only on Claude: no message, pick or helper takes it to another model", () =>
    run(({ orchestrator }) =>
      Effect.gen(function* () {
        yield* orchestrator.dispatch(ask("waiting", "And the invoice?"));
        const { runs } = yield* orchestrator.getThreadProjection(MAIL);
        const helper = (key: string, modelSelection: ModelSelection) =>
          ({
            type: "delegated_task.request",
            commandId: CommandId.make(`helper:${key}`),
            parentThreadId: MAIL,
            parentRunId: runs[0]!.id,
            parentNodeId: runs[0]!.rootNodeId ?? NodeId.make("node:none"),
            task: "Check the refund",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "agent",
            creationSource: "mcp",
          }) satisfies OrchestrationV2Command;
        for (const command of [
          ask("on-astra", "Go on", ASTRA),
          {
            type: "thread.model-selection.set",
            commandId: CommandId.make("pick-astra"),
            threadId: MAIL,
            modelSelection: ASTRA,
          },
          {
            type: "queued-run.edit",
            commandId: CommandId.make("edit-to-astra"),
            threadId: MAIL,
            runId: runs[1]!.id,
            text: "Go on",
            modelSelection: ASTRA,
          },
          helper("astra", ASTRA),
        ] satisfies ReadonlyArray<OrchestrationV2Command>) {
          const refused = yield* Effect.flip(orchestrator.dispatch(command));
          assert.include(JSON.stringify(refused), "runs only on Claude");
        }
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(MAIL)).thread.modelSelection,
          OPUS,
        );
        // A helper on Claude starts, and carries the tag on.
        yield* orchestrator.dispatch(helper("opus", OPUS));
        const [task] = (yield* orchestrator.getThreadProjection(MAIL)).subagents;
        const child = yield* orchestrator.getThreadProjection(task!.childThreadId!);
        assert.deepEqual(child.thread.tags, [CLAUDE_ONLY_TAG]);
      }),
    ),
  );
});
