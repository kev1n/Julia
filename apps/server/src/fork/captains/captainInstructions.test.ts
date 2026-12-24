// oxlint-disable effecttsgo/node-builtin-import -- writes a captain's files with Node built-ins
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import { stripT3PromptInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import {
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
  codexCrewContext,
} from "../../provider/CodexDeveloperInstructions.ts";
import { withCrewInstructions } from "./captainInstructions.ts";
import {
  captainRecord,
  createThread,
  jobFor,
  makeMachines,
  ref,
  shellOf,
} from "./captains.testkit.ts";
import { crewForLinkedLaunch, crewOfLaunch } from "./crewLaunch.ts";

/** What a turn of the thread starts with, in every provider's runtime block. */
const toldAtStart = Effect.fn("test.toldAtStart")(function* (id: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const policy = yield* withCrewInstructions(
    (yield* shellOf(id))!,
    threads.getThreadShell,
  )({ cwd: null });
  const text = buildRuntimeInstructions({ harness: "Test", runtimePolicy: policy });
  // An agent that echoes its prompt shows the user none of it.
  assert.strictEqual(stripT3PromptInstructions(`Fix it\n${text}`), "Fix it");
  return text;
});

it.effect("captains and crews are told their part, with CREW.md's text on another machine", () =>
  Effect.gen(function* () {
    const [desk, box] = yield* makeMachines("desk", "box");
    const home = NodePath.join(desk!.folder, "ada");
    NodeFS.mkdirSync(home);
    NodeFS.writeFileSync(NodePath.join(home, "CREW.md"), "Never push to main.\n");
    const captain = captainRecord("Ada", home);

    const sent = yield* desk!.on(
      Effect.gen(function* () {
        yield* createThread("captain", { captain });
        yield* createThread("near", { crew: jobFor("desk", "captain") });
        yield* createThread("plain");

        const asCaptain = yield* toldAtStart("captain");
        for (const part of ["You are Ada", "Runs releases", home, "NOTES.md", "`t3_crew_job`"]) {
          assert.include(asCaptain, part);
        }
        const near = yield* toldAtStart("near");
        assert.include(near, "Your captain is [Ada](t3-thread://v2/desk/captain) (Runs releases)");
        assert.include(near, NodePath.join(home, "CREW.md"));
        assert.notInclude(near, "Never push");
        assert.notMatch(yield* toldAtStart("plain"), /captain/);

        const threads = yield* ThreadManagement.ThreadManagementService;
        const shell = (yield* shellOf("captain"))!;
        return yield* crewForLinkedLaunch(
          threads.getThreadShell,
          shell,
          ref("desk", "captain").environmentId,
        );
      }),
    );
    yield* box!.on(
      Effect.gen(function* () {
        const { crew } = crewOfLaunch(
          {
            environmentId: ref("box", "far").environmentId,
            client: { sessionId: "link", label: "desk", access: "full-access", linked: true },
          },
          undefined,
          sent.crew,
        );
        yield* createThread("far", { crew: crew! });
        const far = yield* toldAtStart("far");
        assert.include(far, "Your captain is [Ada](t3-thread://v2/desk/captain) (Runs releases)");
        assert.include(far, "Never push to main.");
        assert.notInclude(far, home);
      }),
    );
  }).pipe(Effect.scoped),
);

it("splits long crew rules into entries Codex takes whole", () => {
  const text = `<crew>\n${"A rule. ".repeat(700)}\n${"é😀".repeat(1_500)}\n</crew>`;
  const entries = Object.entries(codexCrewContext(text)!);
  assert.isAbove(entries.length, 1);
  assert.deepEqual(
    entries.map(([key]) => key),
    entries.map(([key]) => key).toSorted(),
  );
  for (const [, { value }] of entries) {
    assert.isAtMost(Buffer.byteLength(value), CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
    assert.isTrue(value.isWellFormed());
  }
  const joined = entries.map(([, { value }]) => value).join("");
  assert.strictEqual(joined.replaceAll(/\s/g, ""), text.replaceAll(/\s/g, ""));
  assert.isUndefined(codexCrewContext(undefined));
});
