import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect } from "vite-plus/test";

import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { heldSnapshot, holdRef, holdSnapshot, importedRef, resultRef } from "./codeTransfer.ts";
import {
  fleetConfigFor,
  git,
  makeDir,
  originWithSeed,
  refAt,
  servePeer,
  tempRoot,
  write,
} from "./codeTransfer.testkit.ts";
import { fleetRequest } from "./config.ts";
import { captureGitServices, type GitServices } from "./gitServices.ts";
import { IMPORTING, importInBackground, importThenAcknowledge, workBack } from "./remoteTasks.ts";

const CHILD_ENV = "env-office";
const CHILD_THREAD = ThreadId.make("2f1c9a40-1b2c-4d5e-8f90-a1b2c3d4e5f6");
const REF = importedRef(CHILD_ENV, CHILD_THREAD);

/**
 * The parent's checkout and the child machine's: the child finished with a commit the parent
 * lacks, held under its result ref, and the parent still holds the code it sent the child.
 */
const finishedChild = (
  options: {
    readonly failResultFetch?: () => boolean;
    readonly gate?: Promise<void>;
  } = {},
) =>
  Effect.gen(function* () {
    const root = yield* tempRoot;
    const { origin } = originWithSeed(root);
    const parent = `${root}/parent`;
    const child = `${root}/child`;
    git(root, "clone", "--quiet", origin, parent);
    git(root, "clone", "--quiet", origin, child);
    git(child, "checkout", "--quiet", "-b", "t3code/child");
    write(`${child}/app.ts`, "export const version = 2;\n");
    git(child, "commit", "--quiet", "-am", "child work");
    const head = git(child, "rev-parse", "HEAD");
    yield* Effect.promise(() => holdRef(child, resultRef(CHILD_THREAD), head));
    const userdata = `${root}/userdata`;
    makeDir(userdata);
    yield* Effect.promise(() =>
      holdSnapshot(userdata, CHILD_THREAD, {
        repo: parent,
        sha: git(parent, "rev-parse", "HEAD"),
        // Never old enough to be let go for its age: only its own thread id releases it.
        createdAt: Number.MAX_SAFE_INTEGER,
      }),
    );
    const peer = yield* servePeer(async (route) => {
      if (route !== "peer/result") return { status: 200 };
      await options.gate;
      return options.failResultFetch?.() === true
        ? { status: 409 }
        : { repo: child, ref: resultRef(CHILD_THREAD) };
    });
    const config = fleetConfigFor(userdata);
    return {
      parent,
      head,
      userdata,
      peer,
      config,
      childMachine: { baseUrl: peer.baseUrl, label: "office", environmentId: CHILD_ENV },
    };
  });

// The three ways a parent takes a finished result, each with its own acknowledgement: the wake
// (the parent's reply to the child's delivery), and task_status and a wait (`peer/task` with
// acknowledge). `remoteTasks.ts` routes all three through `importThenAcknowledge`.
const paths = ["wake", "task_status", "wait"] as const;

describe("a finished fleet child's work is fetched before its result is acknowledged", () => {
  it.effect.each(paths)("%s: imports under refs/fleet/<env>/<thread> first", (takenBy) =>
    Effect.gen(function* () {
      const { parent, head, userdata, peer, config, childMachine } = yield* finishedChild();
      const seen: string[] = [];
      const ref = yield* importThenAcknowledge({
        config,
        child: childMachine,
        parentCheckout: parent,
        result: { childThreadId: CHILD_THREAD, head },
        acknowledge: (imported) =>
          Effect.gen(function* () {
            seen.push(refAt(parent, REF) === head ? "imported" : "missing");
            if (takenBy !== "wake") {
              yield* Effect.promise(() =>
                fleetRequest(config, `${peer.baseUrl}/fork/fleet/peer/task`, {
                  threadId: CHILD_THREAD,
                  acknowledge: true,
                }),
              );
            }
            return imported;
          }),
      });
      expect(ref).toBe(REF);
      expect(seen).toEqual(["imported"]);
      expect(peer.asked).toEqual(
        takenBy === "wake" ? ["peer/result"] : ["peer/result", "peer/task"],
      );
      // The code the parent held for the child is let go once its work is back.
      expect(heldSnapshot(userdata, CHILD_THREAD)).toBeNull();
    }),
  );

  it.effect.each(paths)("%s: a failed fetch leaves the result unacknowledged", () =>
    Effect.gen(function* () {
      const { parent, head, userdata, peer, config, childMachine } = yield* finishedChild({
        failResultFetch: () => true,
      });
      let acknowledged = false;
      const failure = yield* importThenAcknowledge({
        config,
        child: childMachine,
        parentCheckout: parent,
        result: { childThreadId: CHILD_THREAD, head },
        acknowledge: () => Effect.sync(() => (acknowledged = true)),
      }).pipe(Effect.flip);
      expect(failure.code).toBe("orchestration_error");
      expect(acknowledged).toBe(false);
      expect(peer.asked).toEqual(["peer/result"]);
      expect(refAt(parent, REF)).toBe("");
      expect(heldSnapshot(userdata, CHILD_THREAD)).not.toBeNull();
    }),
  );

  it.effect("a reader racing the background import takes the work already imported", () =>
    Effect.gen(function* () {
      // Once the background import acknowledges, the child drops its result ref and refuses.
      let dropped = false;
      const { parent, head, peer, config, childMachine } = yield* finishedChild({
        failResultFetch: () => dropped,
      });
      const input = {
        config,
        child: childMachine,
        parentCheckout: parent,
        result: { childThreadId: CHILD_THREAD, head },
      };
      yield* importThenAcknowledge({
        ...input,
        acknowledge: () => Effect.sync(() => (dropped = true)),
      });
      const ref = yield* importThenAcknowledge({
        ...input,
        acknowledge: (imported) => Effect.succeed(imported),
      });
      expect(ref).toBe(REF);
      expect(peer.asked).toEqual(["peer/result"]);
    }),
  );

  it.effect("a child that never started has nothing to fetch; its held code is let go", () =>
    Effect.gen(function* () {
      const { parent, userdata, peer, config, childMachine } = yield* finishedChild();
      const ref = yield* importThenAcknowledge({
        config,
        child: childMachine,
        parentCheckout: parent,
        result: { childThreadId: CHILD_THREAD },
        acknowledge: (imported) => Effect.succeed(imported),
      });
      expect(ref).toBeUndefined();
      expect(peer.asked).toEqual([]);
      expect(heldSnapshot(userdata, CHILD_THREAD)).toBeNull();
    }),
  );
});

describe("an automatic delivery that carries work", () => {
  it.effect("is answered before the work is fetched, and acknowledged only after", () =>
    Effect.gen(function* () {
      let open = () => {};
      const gate = new Promise<void>((resolve) => (open = resolve));
      const { parent, head, config, childMachine } = yield* finishedChild({ gate });
      const acknowledged = yield* Deferred.make<string>();
      const reply = yield* importInBackground("delivery-1", {
        config,
        child: childMachine,
        parentCheckout: parent,
        result: { childThreadId: CHILD_THREAD, head },
        acknowledge: (ref) =>
          Deferred.succeed(acknowledged, refAt(parent, REF) === head ? `${ref}` : "missing"),
      });
      // The child's request is answered while its bundle is still on the way.
      expect(reply).toEqual(IMPORTING);
      expect(refAt(parent, REF)).toBe("");
      open();
      expect(yield* Deferred.await(acknowledged)).toBe(REF);
    }),
  );
});

const handoffLayer = HandoffGit.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(handoffLayer)("a child's work whose working tree cannot be snapshotted", (it) => {
  it.effect("still sends its committed branch tip after a merge conflict", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { origin, seed } = originWithSeed(root);
      const child = `${root}/child`;
      git(root, "clone", "--quiet", origin, child);
      git(child, "checkout", "--quiet", "-b", "t3code/child");
      write(`${child}/app.ts`, "export const version = 2;\n");
      git(child, "commit", "--quiet", "-am", "child work");
      const head = git(child, "rev-parse", "HEAD");
      write(`${seed}/app.ts`, "export const version = 3;\n");
      git(seed, "commit", "--quiet", "-am", "main moves the same line");
      git(seed, "push", "--quiet", "origin", "main");
      git(child, "fetch", "--quiet");
      expect(() => git(child, "merge", "--quiet", "origin/main")).toThrow();
      captureGitServices({ handoffGit: yield* HandoffGit.HandoffGit } as GitServices);

      const work = yield* workBack(null, CHILD_THREAD, { worktreePath: child });
      expect(work).toEqual({ repo: child, branch: "t3code/child", head, snapshotHead: null });
      expect(refAt(child, resultRef(CHILD_THREAD))).toBe(head);
    }),
  );
});
