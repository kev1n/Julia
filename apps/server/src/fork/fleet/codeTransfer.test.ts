import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { VcsProcessExitError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import {
  heldSnapshot,
  holdSnapshot,
  importedRef,
  isValidRef,
  receiveCode,
  releaseSnapshots,
  resolveBase,
  snapshotRef,
} from "./codeTransfer.ts";
import {
  countGitCalls,
  fleetConfigFor,
  git,
  makeDir,
  originWithSeed,
  read,
  servePeer,
  tempRoot,
  write,
} from "./codeTransfer.testkit.ts";
import { packCheckout } from "./remoteTasks.ts";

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

/** Real git, except the first `failures` `git add` runs exit as git does with this stderr. */
const failingAdd = (failures: number, stderr: string) =>
  HandoffGit.layer.pipe(
    Layer.provideMerge(
      Layer.effect(
        VcsProcess.VcsProcess,
        Effect.gen(function* () {
          const real = yield* VcsProcess.VcsProcess;
          let left = failures;
          return VcsProcess.VcsProcess.of({
            run: (input) =>
              Effect.suspend(() =>
                !input.args.includes("add") || left-- <= 0
                  ? real.run(input)
                  : input.allowNonZeroExit
                    ? Effect.succeed({
                        exitCode: ChildProcessSpawner.ExitCode(128),
                        stdout: "",
                        stderr,
                        stdoutTruncated: false,
                        stderrTruncated: false,
                        stdoutInvalidUtf8: false,
                        stderrInvalidUtf8: false,
                      })
                    : Effect.fail(
                        VcsProcessExitError.fromProcessExit(
                          { operation: input.operation, command: "git", cwd: input.cwd },
                          { exitCode: 128, stderr, stderrTruncated: false },
                          "command-failed",
                          { retryable: true },
                        ),
                      ),
              ),
          });
        }),
      ).pipe(Layer.provide(VcsProcess.layer)),
    ),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );

describe("packing a checkout whose working tree changes as git reads it", () => {
  // What `git add --all` prints when a file is deleted between its directory scan and its stat.
  const vanished = "fatal: unable to stat 'build.tmp': No such file or directory\n";

  it.live("tries again when a file disappears during the add", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { origin } = originWithSeed(root);
      const parent = `${root}/parent`;
      git(root, "clone", "--quiet", origin, parent);
      write(`${parent}/untracked.ts`, "export const untracked = true;\n");
      const packed = yield* (yield* HandoffGit.HandoffGit).snapshot({
        cwd: parent,
        snapshotId: "child",
      });
      expect(git(parent, "show", `${packed.snapshot}:untracked.ts`)).toBe(
        "export const untracked = true;",
      );
    }).pipe(Effect.provide(failingAdd(1, vanished))),
  );

  it.live("names git's reason when the add keeps failing", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { origin } = originWithSeed(root);
      const parent = `${root}/parent`;
      git(root, "clone", "--quiet", origin, parent);
      write(`${parent}/untracked.ts`, "export const untracked = true;\n");
      const refused = yield* (yield* HandoffGit.HandoffGit)
        .snapshot({ cwd: parent, snapshotId: "child" })
        .pipe(Effect.flip);
      expect(refused.message).toBe(
        "git add failed: fatal: unable to stat 'build.tmp': No such file or directory",
      );
    }).pipe(Effect.provide(failingAdd(Infinity, `warning: noise\n${vanished}`))),
  );
});

describe("the branch a child on a named machine starts from", () => {
  it.effect("is the branch the work is stacked on, else the remote's default branch", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { origin } = originWithSeed(root);
      const work = `${root}/work`;
      git(root, "clone", "--quiet", origin, work);
      const commitOn = (branch: string) => {
        git(work, "checkout", "--quiet", "-b", branch);
        git(work, "commit", "--quiet", "--allow-empty", "-m", branch);
      };
      commitOn("stack");
      const alone = yield* Effect.promise(() => resolveBase(work));
      commitOn("top");
      const stacked = yield* Effect.promise(() => resolveBase(work));
      // An orphan branch shares no history with any of them.
      git(work, "checkout", "--quiet", "--orphan", "pages");
      git(work, "commit", "--quiet", "-m", "pages");
      const orphan = yield* Effect.promise(() => resolveBase(work));
      expect({ alone, stacked, orphan }).toEqual({ alone: "main", stacked: "stack", orphan: null });
    }),
  );

  it.effect("takes a few git calls, however many local branches there are", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { seed } = originWithSeed(root);
      for (let index = 0; index < 60; index += 1) git(seed, "branch", `side-${index}`);
      git(seed, "checkout", "--quiet", "-b", "top");
      git(seed, "commit", "--quiet", "--allow-empty", "-m", "top");
      const counted = yield* Effect.promise(() => countGitCalls(root, () => resolveBase(seed)));
      expect(counted.result).toBe("main");
      expect(counted.calls).toBeLessThanOrEqual(6);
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

describe("the snapshots a parent holds for its Auto children", () => {
  it.effect("letting some go keeps one another child had held meanwhile", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const { seed } = originWithSeed(root);
      const sha = git(seed, "rev-parse", "HEAD");
      const userdata = `${root}/userdata`;
      makeDir(userdata);
      // Several to let go, so the release is still running git when the other child's is held.
      const old = ["old-1", "old-2", "old-3", "old-4"];
      for (const id of old) {
        yield* Effect.promise(() => holdSnapshot(userdata, id, { repo: seed, sha, createdAt: 0 }));
      }
      yield* Effect.promise(async () => {
        const releasing = releaseSnapshots(userdata, { maxAgeMs: 1, now: 10 });
        await holdSnapshot(userdata, "new", { repo: seed, sha, createdAt: 10 });
        await releasing;
      });
      expect(heldSnapshot(userdata, "new")).toEqual({ repo: seed, sha, createdAt: 10 });
      expect(old.map((id) => heldSnapshot(userdata, id))).toEqual([null, null, null, null]);
    }),
  );
});

const workspaceLayer = WorkspaceFolders.layer.pipe(
  Layer.provideMerge(Layer.merge(ProjectStore.layer, TaskFolderStore.layer)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(
    GitVcsDriver.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-fleet-code-" })),
    ),
  ),
  Layer.provideMerge(layer),
);

it.layer(workspaceLayer)("refusing other repositories' uncommitted work", (it) => {
  // T3 tracks docs/ for the thread only when the project's own folder has that clone too.
  it.effect.each(["also", "not"])(
    "counts a repository checked out in the thread's folder after it started (%s in the project's folder)",
    (inProject) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const { origin } = originWithSeed(root);
        const project = path.join(root, "x", "app");
        const docs = path.join(project, "docs");
        git(root, "clone", "--quiet", origin, project);
        if (inProject === "also") git(root, "clone", "--quiet", origin, docs);
        // As in a project that ignores the docs/ it clones beside its code.
        write(path.join(project, ".git", "info", "exclude"), "docs/\n");
        const projectId = ProjectId.make("project-app");
        const at = "2026-12-17T00:00:00.000Z";
        yield* (yield* ProjectStore.ProjectStoreV2).apply({
          sequence: 1,
          eventId: EventId.make("event-app-created"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: at,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "App",
            workspaceRoot: project,
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        // The thread's task folder was laid out with no docs; docs is cloned into it later.
        const taskRoot = path.join(root, "worktrees", "feature");
        const worktree = path.join(taskRoot, "app");
        git(project, "worktree", "add", "--quiet", "-b", "feature", worktree);
        yield* (yield* TaskFolderStore.TaskFolderStore).put({
          root: taskRoot,
          projectId,
          projectRoot: project,
          anchor: path.join(root, "x"),
          projectPath: worktree,
          projectIsWorktree: true,
          repositories: [],
        });
        git(root, "clone", "--quiet", origin, path.join(worktree, "docs"));
        write(path.join(worktree, "docs", "app.ts"), "export const version = 4;\n");

        const refused = yield* packCheckout(
          {
            handoffGit: yield* HandoffGit.HandoffGit,
            workspaceFolders: yield* WorkspaceFolders.WorkspaceFolders,
          },
          { cwd: worktree, projectId, worktreePath: worktree, snapshotId: "child-docs" },
        ).pipe(Effect.flip);
        expect(refused.message).toMatch(/docs has uncommitted changes/);
      }),
  );
});
