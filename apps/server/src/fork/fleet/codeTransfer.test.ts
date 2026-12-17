import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import {
  heldSnapshot,
  holdSnapshot,
  importedRef,
  isValidRef,
  receiveCode,
  snapshotRef,
} from "./codeTransfer.ts";
import {
  fleetConfigFor,
  git,
  makeDir,
  originWithSeed,
  read,
  servePeer,
  tempRoot,
  write,
} from "./codeTransfer.testkit.ts";

const layer = HandoffGit.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

/** A target cloned before a later push, so its origin/main is behind the parent's. */
const staleTargetAndParent = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = yield* tempRoot;
  const { origin, seed } = originWithSeed(root);
  const target = path.join(root, "target");
  git(root, "clone", "--quiet", origin, target);
  write(path.join(seed, "pushed.ts"), "export const pushed = true;\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "pushed later");
  git(seed, "push", "--quiet", "origin", "main");
  const parent = path.join(root, "parent");
  git(root, "clone", "--quiet", origin, parent);
  const userdata = path.join(root, "userdata");
  makeDir(userdata);
  return { root, target, parent, userdata };
});

/** The parent's `peer/snapshot` route. */
const serveSnapshots = (userdata: string) =>
  servePeer((_route, body) => {
    const held = heldSnapshot(userdata, String(body.snapshotId));
    return held === null
      ? { status: 404 }
      : { repo: held.repo, ref: snapshotRef(String(body.snapshotId)) };
  });

const parentState = (parent: string) => ({
  head: git(parent, "rev-parse", "HEAD"),
  branch: git(parent, "symbolic-ref", "HEAD"),
  status: git(parent, "status", "--porcelain=v1", "--untracked-files=all"),
  staged: git(parent, "diff", "--cached"),
  unstaged: git(parent, "diff"),
  refs: git(parent, "for-each-ref", "--format=%(refname) %(objectname)"),
});

it.layer(layer)("carrying a parent's code to an Auto child", (it) => {
  it.effect(
    "reproduces an uncommitted edit and an unpushed commit on a target behind origin, leaving the parent untouched",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, target, parent, userdata } = yield* staleTargetAndParent;
        git(parent, "checkout", "--quiet", "-b", "fix/login");
        write(path.join(parent, "app.ts"), "export const version = 2;\n");
        git(parent, "commit", "--quiet", "-am", "unpushed: bump version");
        write(path.join(parent, "app.ts"), "export const version = 3;\n");
        write(path.join(parent, "staged.ts"), "export const staged = true;\n");
        git(parent, "add", "staged.ts");
        write(path.join(parent, "untracked.ts"), "export const untracked = true;\n");
        const before = parentState(parent);

        const handoffGit = yield* HandoffGit.HandoffGit;
        const packed = yield* handoffGit.snapshot({ cwd: parent, snapshotId: "child-1" });
        expect(packed.uncommitted).toBe(true);
        expect(packed.tip).toBe(before.head);
        yield* Effect.promise(() =>
          holdSnapshot(userdata, "child-1", {
            repo: packed.topLevel,
            sha: packed.snapshot,
            createdAt: 0,
          }),
        );
        // The target lacks a commit its own origin/main is missing, not only the unpushed one.
        expect(() => git(target, "cat-file", "-e", `${packed.tip}~1^{commit}`)).toThrow();

        const peer = yield* serveSnapshots(userdata);
        yield* Effect.promise(() =>
          receiveCode({
            config: fleetConfigFor(userdata),
            url: `${peer.baseUrl}/fork/fleet/peer/snapshot`,
            body: { snapshotId: "child-1" },
            repo: target,
            expected: packed.snapshot,
          }),
        );
        // The worktree T3 creates for the child: `baseRef` the sha, `startFromOrigin: false`.
        const worktree = path.join(root, "child");
        git(target, "worktree", "add", "--quiet", "--detach", worktree, packed.snapshot);
        expect(read(path.join(worktree, "app.ts"))).toBe("export const version = 3;\n");
        expect(read(path.join(worktree, "staged.ts"))).toBe("export const staged = true;\n");
        expect(read(path.join(worktree, "untracked.ts"))).toBe("export const untracked = true;\n");
        expect(read(path.join(worktree, "pushed.ts"))).toBe("export const pushed = true;\n");
        expect(git(worktree, "log", "--format=%s", "-3").split("\n")).toEqual([
          "T3 Code snapshot child-1",
          "unpushed: bump version",
          "pushed later",
        ]);

        const after = parentState(parent);
        expect({ ...after, refs: "" }).toEqual({ ...before, refs: "" });
        expect(after.refs.split("\n").toSorted()).toEqual(
          [...before.refs.split("\n"), `${snapshotRef("child-1")} ${packed.snapshot}`].toSorted(),
        );
      }),
  );

  it.effect("refuses a commit other than the one the parent named", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { target, parent, userdata } = yield* staleTargetAndParent;
      write(path.join(parent, "app.ts"), "export const version = 9;\n");
      const handoffGit = yield* HandoffGit.HandoffGit;
      const packed = yield* handoffGit.snapshot({ cwd: parent, snapshotId: "c" });
      yield* Effect.promise(() =>
        holdSnapshot(userdata, "c", { repo: parent, sha: packed.snapshot, createdAt: 0 }),
      );
      const peer = yield* serveSnapshots(userdata);
      const refused = yield* Effect.tryPromise({
        try: () =>
          receiveCode({
            config: fleetConfigFor(userdata),
            url: `${peer.baseUrl}/fork/fleet/peer/snapshot`,
            body: { snapshotId: "c" },
            repo: target,
            expected: packed.tip,
          }),
        catch: (cause) => String(cause),
      }).pipe(Effect.flip);
      expect(refused).toMatch(new RegExp(`sent ${packed.snapshot}, not ${packed.tip}`));
    }),
  );
});

describe("where the parent keeps a child's work", () => {
  it.effect("is a valid ref even though task ids hold colons", () =>
    Effect.gen(function* () {
      const ref = importedRef("env:office/1", "fleet:env-office:thread 1");
      expect(ref).toBe("refs/fleet/env_office_1/fleet_env-office_thread_1");
      expect(yield* Effect.promise(() => isValidRef(ref))).toBe(true);
      expect(yield* Effect.promise(() => isValidRef("refs/fleet/fleet:env:thread"))).toBe(false);
    }),
  );
});
