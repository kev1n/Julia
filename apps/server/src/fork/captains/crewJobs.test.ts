import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { type CrewJob } from "@t3tools/contracts/captain";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import {
  captainRecord,
  createThread,
  endRun,
  instanceId,
  jobFor,
  type Machine,
  makeMachines,
  ref,
  round,
  shellOf,
  startRun,
  told,
  update,
} from "./captains.testkit.ts";
import * as CaptainTool from "./captainTool.ts";
import { captainRefusal } from "./crewRules.ts";

/** Calls a tool as the agent of a thread with a live turn. */
const callAs = Effect.fn("test.callAs")(function* (
  machine: Machine,
  caller: string,
  name: string,
  args: Record<string, unknown>,
) {
  return yield* machine.on(
    Effect.gen(function* () {
      const services = yield* Layer.build(
        CaptainTool.layer(McpHttpServer.toolkitRegistration).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
        ),
      );
      const result = yield* Context.get(services, McpServer.McpServer)
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make(machine.name),
            requestNamespace: `session:${caller}`,
            thread: {
              threadId: ThreadId.make(caller),
              providerSessionId: `session:${caller}`,
              providerInstanceId: instanceId,
            },
            client: undefined,
            issuedAt: 0,
            capabilities: new Set(["orchestration"] as const),
          }),
          Effect.provideService(
            McpSchema.McpServerClient,
            McpSchema.McpServerClient.of({
              clientId: 1,
              protocolVersion: "2025-06-18",
              clientCapabilities: {},
              clientInfo: { name: "captains", version: "1" },
              initializePayload: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "captains", version: "1" },
              },
              getClient: Effect.die("unused"),
            }),
          ),
        );
      const text = result.content[0]?.type === "text" ? result.content[0].text : "";
      return { failed: result.isError === true, text, value: result.structuredContent as never };
    }),
  );
});

const workingCaptain = (machine: Machine, id: string) =>
  machine.on(
    createThread(id, { captain: captainRecord("Ada") }).pipe(
      Effect.andThen(startRun(id, "Run the crew")),
    ),
  );
const crewOf = (machine: Machine, id: string) =>
  machine.on(shellOf(id)).pipe(Effect.map((shell) => shell?.crew ?? null));

it("keeps both records off a thread that another one delegated to", () => {
  const parentThreadId = ThreadId.make("captain");
  const child = {
    id: ThreadId.make("task"),
    lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId },
  } as const;
  const captain = { name: "Ada", role: "Runs releases", face: "captain", position: 0 };
  assert.isNotNull(captainRefusal(child, { captain }));
  assert.isNotNull(captainRefusal(child, { crew: jobFor("desk", "captain") }));
  // A copy made before is taken off.
  assert.isNull(captainRefusal({ ...child, captain }, { captain: null }));
});

describe("captain tools", () => {
  it.effect("make, change and undo a captain, which can be in no crew", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(createThread("plain").pipe(Effect.andThen(startRun("plain", "Hi"))));
      const nameless = yield* callAs(desk!, "plain", "t3_captain", { captain: { name: "Ada" } });
      assert.include(nameless.text, "needs a name and a role");

      const made = yield* callAs(desk!, "plain", "t3_captain", {
        captain: { name: "Ada", role: "Runs releases" },
      });
      assert.isFalse(made.failed, made.text);
      assert.include(made.text, "You are Ada, a captain");
      yield* callAs(desk!, "plain", "t3_captain", { captain: { face: "glasses" } });
      assert.deepEqual((yield* desk!.on(shellOf("plain")))?.captain, {
        name: "Ada",
        role: "Runs releases",
        face: "glasses",
        position: 0,
      });

      yield* workingCaptain(desk!, "other");
      const joined = yield* callAs(desk!, "other", "t3_crew_job", {
        threadId: "plain",
        state: "open",
      });
      assert.include(joined.text, "A captain cannot be in a crew");
      yield* callAs(desk!, "plain", "t3_captain", { captain: null });
      assert.isUndefined((yield* desk!.on(shellOf("plain")))?.captain);
    }).pipe(Effect.scoped),
  );

  it.effect("run a job from joining to its close, on another machine too", () =>
    Effect.gen(function* () {
      const [desk, box] = yield* makeMachines("desk", "box");
      yield* workingCaptain(desk!, "captain");
      yield* workingCaptain(box!, "rival");
      for (const [machine, id] of [
        [desk!, "here"],
        [box!, "there"],
      ] as const) {
        yield* machine.on(createThread(id));
        const job = (args: Record<string, unknown>) =>
          callAs(desk!, "captain", "t3_crew_job", {
            environmentId: machine.name,
            threadId: id,
            ...args,
          });
        assert.isFalse((yield* job({ state: "open", source: "ticket/1" })).failed);
        const open: CrewJob = {
          captain: ref("desk", "captain"),
          state: "open",
          source: "ticket/1",
        };
        assert.deepEqual(yield* crewOf(machine, id), open);

        // One captain per thread, and only that one changes the job.
        const taken = yield* callAs(box!, "rival", "t3_crew_job", {
          environmentId: machine.name,
          threadId: id,
          state: "open",
        });
        assert.include(taken.text, "another captain's crew");

        assert.include((yield* job({ state: "delivered" })).text, "what was checked");
        assert.include((yield* job({ state: "dropped" })).text, "says why");
        yield* job({ state: "delivered", outcome: "The page answers 200." });
        assert.deepEqual(yield* crewOf(machine, id), {
          ...open,
          state: "delivered",
          outcome: "The page answers 200.",
        });
        yield* job({ state: "open" });
        assert.deepEqual(yield* crewOf(machine, id), open);
      }

      box!.away = true;
      const partial = yield* callAs(desk!, "captain", "t3_crew_list", {});
      assert.deepInclude(partial.value, { closed: 0, notAnswering: ["box"] });
      box!.away = false;
      yield* callAs(desk!, "captain", "t3_crew_job", {
        threadId: "here",
        state: "dropped",
        outcome: "Not needed.",
      });
      const { crew, closed } = (yield* callAs(desk!, "captain", "t3_crew_list", {})).value as {
        crew: ReadonlyArray<Record<string, unknown>>;
        closed: number;
      };
      assert.strictEqual(closed, 1);
      assert.lengthOf(crew, 1);
      assert.deepInclude(crew[0], {
        machine: "box",
        threadId: "there",
        job: "open",
        stage: "doing",
        working: false,
      });

      yield* callAs(desk!, "captain", "t3_crew_job", {
        environmentId: "box",
        threadId: "there",
        state: "released",
      });
      assert.isNull(yield* crewOf(box!, "there"));
    }).pipe(Effect.scoped),
  );
});

describe("a job that waits on others", () => {
  it.effect("is woken once, when the last of them closes, with what each delivered", () =>
    Effect.gen(function* () {
      const [desk, box] = yield* makeMachines("desk", "box");
      yield* desk!.on(createThread("captain", { captain: captainRecord("Ada") }));
      const job = jobFor("desk", "captain");
      yield* desk!.on(createThread("first", { crew: job }));
      yield* box!.on(createThread("second", { crew: job }));
      yield* desk!.on(
        createThread("waiting", {
          crew: { ...job, waitsOn: [ref("desk", "first"), ref("box", "second")] },
        }),
      );
      const close = (state: string, outcome: string) => ({ crew: { ...job, state, outcome } });

      yield* desk!.on(update("first", close("delivered", "Schema is live.")));
      yield* desk!.on(round());
      box!.away = true;
      yield* box!.on(update("second", close("dropped", "Nobody needs it.")));
      yield* desk!.on(round());
      assert.deepEqual(yield* desk!.on(told("waiting")), []);

      box!.away = false;
      yield* desk!.on(round());
      const messages = yield* desk!.on(told("waiting"));
      assert.lengthOf(messages, 1);
      assert.include(messages[0], "t3-thread://v2/desk/first) delivered: Schema is live.");
      assert.include(messages[0], "t3-thread://v2/box/second) dropped: Nobody needs it.");

      // Reopened and closed again, it has been woken for these jobs already.
      yield* desk!.on(endRun("waiting", "Going on."));
      yield* desk!.on(update("first", { crew: job }));
      yield* desk!.on(update("first", close("delivered", "Live again.")));
      yield* desk!.on(round());
      assert.lengthOf(yield* desk!.on(told("waiting")), 1);
    }).pipe(Effect.scoped),
  );
});
