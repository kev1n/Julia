// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import -- moves git bundles between fork peers with plain fetch and Node built-ins outside the Effect runtime
/**
 * Fork: code between a parent and its Auto child as git bundles over the fleet's routes, never a
 * git remote (FORK.md "Remote subagents"). The sender holds the commit under a ref; the receiver
 * sends its own ref tips, so a target whose origin is behind still gets every commit it lacks.
 * Also the branch a child on a named machine starts from instead (`resolveBase`).
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";

import * as Schema from "effect/Schema";

import { MAX_HANDOFF_BUNDLE_BYTES } from "../../peer/handoff/HandoffGit.ts";
import type { FleetConfig } from "./config.ts";

export class CodeTransferFailure extends Schema.TaggedError<CodeTransferFailure>()(
  "CodeTransferFailure",
  { message: Schema.String },
) {}

interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const run = (cwd: string, args: ReadonlyArray<string>, input?: string): Promise<GitResult> =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn("git", [...args], { cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    // A git that exits before reading its input closes the pipe; its exit code says what happened.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });

const git = async (cwd: string, args: ReadonlyArray<string>, input?: string) => {
  const result = await run(cwd, args, input);
  if (result.code !== 0) {
    throw new CodeTransferFailure({
      message: `git ${args[0]} failed in ${cwd}: ${result.stderr.trim()}`,
    });
  }
  return result.stdout.trim();
};

const tempBundle = () =>
  NodePath.join(NodeOS.tmpdir(), `t3-fork-code-${NodeCrypto.randomUUID()}.bundle`);

const SHA = /^[0-9a-f]{40,64}$/;

export const snapshotRef = (snapshotId: string) => `refs/t3code/fleet/snapshot/${snapshotId}`;
export const resultRef = (threadId: string) => `refs/t3code/fleet/result/${refComponent(threadId)}`;
const receivedRef = (sha: string) => `refs/t3code/fleet/received/${sha}`;

/** One path component of a ref: ids may hold `:` and other characters git refuses. */
function refComponent(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_-]/g, "_");
  return safe === "" ? "_" : safe;
}

/**
 * Where the parent keeps an Auto child's work: `refs/fleet/<environmentId>/<threadId>`.
 * Task ids (`fleet:<env>:<thread>`) are not valid ref names, so each id is made one component.
 */
export const importedRef = (environmentId: string, threadId: string) =>
  `refs/fleet/${refComponent(environmentId)}/${refComponent(threadId)}`;

export const isValidRef = async (ref: string) =>
  (await run(NodeOS.tmpdir(), ["check-ref-format", ref])).code === 0;

export const holdRef = (repo: string, ref: string, sha: string) =>
  git(repo, ["update-ref", ref, sha]);

export const refHolds = async (repo: string, ref: string, sha: string) =>
  (await run(repo, ["rev-parse", "--verify", "--quiet", ref])).stdout.trim() === sha;

const releaseRef = async (repo: string, ref: string) => {
  await run(repo, ["update-ref", "-d", ref]);
};

/** Commits this repository's branches and remote-tracking branches point at. */
async function refTips(repo: string): Promise<ReadonlyArray<string>> {
  const tips = await git(repo, [
    "for-each-ref",
    "--format=%(objectname)",
    "refs/heads",
    "refs/remotes",
  ]);
  return [...new Set(tips.split("\n").filter((line) => line !== ""))];
}

/**
 * Sending side: a bundle of `ref` minus every commit the receiver says it has and this
 * repository knows, or null when the receiver already has the tip. Over the handoff cap: refused.
 */
export async function bundleFor(
  repo: string,
  ref: string,
  haves: ReadonlyArray<string>,
): Promise<{ readonly head: string; readonly bundle: Uint8Array | null }> {
  const head = await git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
  const known = (await git(repo, ["cat-file", "--batch-check"], `${haves.join("\n")}\n`))
    .split("\n")
    .filter((line) => / commit \d+$/.test(line))
    .map((line) => line.split(" ")[0]!);
  const file = tempBundle();
  try {
    // Revisions on stdin: a receiver with many branches would overflow the command line.
    const created = await run(
      repo,
      ["bundle", "create", file, "--stdin"],
      [ref, ...known.map((sha) => `^${sha}`)].join("\n") + "\n",
    );
    if (created.code !== 0) {
      if (created.stderr.includes("empty bundle")) return { head, bundle: null };
      throw new CodeTransferFailure({ message: `git bundle failed: ${created.stderr.trim()}` });
    }
    const size = (await NodeFS.promises.stat(file)).size;
    if (size > MAX_HANDOFF_BUNDLE_BYTES) {
      throw new CodeTransferFailure({
        message: `The code to carry is ${Math.ceil(size / 1024 / 1024)} MiB, over the ${MAX_HANDOFF_BUNDLE_BYTES / 1024 / 1024} MiB a handoff carries. Push the branch, or run the task on a named machine.`,
      });
    }
    return { head, bundle: new Uint8Array(await NodeFS.promises.readFile(file)) };
  } finally {
    await NodeFS.promises.rm(file, { force: true });
  }
}

/** The answer a sending route gives for `bundleFor`'s result. */
export const CODE_HEAD_HEADER = "x-fork-code-head";

/**
 * Receiving side: ask `url` for the commit with this repository's tips, write the streamed
 * bundle to disk, unbundle it (no ref changes) and check the commit is `expected`. The commit is
 * held under a ref until `releaseReceived`, so nothing prunes it before a worktree points at it.
 */
export async function receiveCode(input: {
  readonly config: FleetConfig;
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly repo: string;
  readonly expected: string;
}): Promise<void> {
  const haves = await refTips(input.repo);
  let response: Response;
  try {
    response = await fetch(input.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.config.secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...input.body, haves }),
    });
  } catch (cause) {
    throw new CodeTransferFailure({
      message: `${new URL(input.url).host} is unreachable: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  }
  if (!response.ok) {
    throw new CodeTransferFailure({
      message: `${new URL(input.url).host}: ${(await response.text()).slice(0, 500)}`,
    });
  }
  const head = response.headers.get(CODE_HEAD_HEADER) ?? "";
  if (head !== input.expected) {
    await response.body?.cancel();
    throw new CodeTransferFailure({
      message: `${new URL(input.url).host} sent ${SHA.test(head) ? head : "no commit"}, not ${input.expected}.`,
    });
  }
  if (response.status === 200 && response.body !== null) {
    const file = tempBundle();
    try {
      await NodeStreamPromises.pipeline(
        NodeStream.Readable.fromWeb(response.body as never),
        NodeFS.createWriteStream(file, { mode: 0o600 }),
      );
      await git(input.repo, ["bundle", "unbundle", file]);
    } finally {
      await NodeFS.promises.rm(file, { force: true });
    }
  }
  await git(input.repo, ["cat-file", "-e", `${input.expected}^{commit}`]);
  await holdRef(input.repo, receivedRef(input.expected), input.expected);
}

export const releaseReceived = (repo: string, sha: string) => releaseRef(repo, receivedRef(sha));

// ── Parent: the snapshots it holds for its Auto children ───────────────

interface SnapshotRecord {
  readonly repo: string;
  readonly sha: string;
  readonly createdAt: number;
}

const snapshotsPath = (userdataDir: string) =>
  NodePath.join(userdataDir, "fork-fleet-snapshots.json");

function readSnapshots(userdataDir: string): Record<string, SnapshotRecord> {
  try {
    return JSON.parse(NodeFS.readFileSync(snapshotsPath(userdataDir), "utf8")) as Record<
      string,
      SnapshotRecord
    >;
  } catch {
    return {};
  }
}

function writeSnapshots(userdataDir: string, records: Record<string, SnapshotRecord>) {
  const path = snapshotsPath(userdataDir);
  NodeFS.writeFileSync(`${path}.tmp`, JSON.stringify(records), { mode: 0o600 });
  NodeFS.renameSync(`${path}.tmp`, path);
}

export async function holdSnapshot(
  userdataDir: string,
  snapshotId: string,
  record: SnapshotRecord,
) {
  await holdRef(record.repo, snapshotRef(snapshotId), record.sha);
  writeSnapshots(userdataDir, { ...readSnapshots(userdataDir), [snapshotId]: record });
}

export const heldSnapshot = (userdataDir: string, snapshotId: string): SnapshotRecord | null =>
  readSnapshots(userdataDir)[snapshotId] ?? null;

/** Releases one snapshot, and any held longer than `maxAgeMs` (a child that never asked). */
export async function releaseSnapshots(
  userdataDir: string,
  input: { readonly snapshotId?: string; readonly maxAgeMs: number; readonly now: number },
) {
  const done = Object.entries(readSnapshots(userdataDir)).filter(
    ([id, record]) => id === input.snapshotId || input.now - record.createdAt > input.maxAgeMs,
  );
  if (done.length === 0) return;
  for (const [id, record] of done) {
    await releaseRef(record.repo, snapshotRef(id)).catch(() => undefined);
  }
  // Read again after the awaits: another child's snapshot may have been held meanwhile.
  const records = readSnapshots(userdataDir);
  for (const [id] of done) delete records[id];
  writeSnapshots(userdataDir, records);
}

/** Child side: lets go of a delivered result's commit. */
export const releaseResult = (repo: string, threadId: string) =>
  releaseRef(repo, resultRef(threadId));

/**
 * The checkout's committed work when its working tree cannot be snapshotted (a merge conflict,
 * say): its top level, branch and HEAD.
 */
export async function committedWork(cwd: string) {
  const topLevel = await git(cwd, ["rev-parse", "--show-toplevel"]);
  const tip = await git(topLevel, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const branch = await run(topLevel, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return { topLevel, branch: branch.code === 0 ? branch.stdout.trim() : null, tip };
}

/** The remote's default branch, as this clone knows it. */
async function defaultRemoteRef(cwd: string): Promise<string | null> {
  const symbolic = await run(cwd, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  if (symbolic.code === 0) return symbolic.stdout.trim();
  for (const candidate of ["refs/remotes/origin/main", "refs/remotes/origin/master"]) {
    if ((await run(cwd, ["rev-parse", "-q", "--verify", candidate])).code === 0) return candidate;
  }
  return null;
}

/**
 * The branch the checkout's work is based on: the remote's default branch or the local branch with
 * the fewest commits of HEAD's own, preferring the default on a tie. One `for-each-ref` walk
 * measures every candidate (`ahead-behind`'s second number is `rev-list --count ref..HEAD`), never
 * two git runs per branch: those took 24.5 s on a clone with 1840 local branches.
 */
export async function resolveBase(cwd: string): Promise<string | null> {
  const defaultRef = await defaultRemoteRef(cwd);
  const own = (await run(cwd, ["symbolic-ref", "-q", "HEAD"])).stdout.trim();
  const listed = await git(cwd, [
    "for-each-ref",
    "--format=%(ahead-behind:HEAD) %(refname)",
    "refs/heads",
    ...(defaultRef === null ? [] : [defaultRef]),
  ]);
  const [best] = listed
    .split("\n")
    .map((line) => line.split(" "))
    .filter((parts) => parts.length === 3 && parts[2] !== own)
    .map(([, behind, ref]) => ({
      ref: ref!,
      distance: Number(behind),
      isDefault: ref === defaultRef,
    }))
    // A branch that already contains HEAD is a descendant or a twin, not a base.
    .filter((candidate) => candidate.isDefault || candidate.distance > 0)
    .toSorted((a, b) => a.distance - b.distance || Number(b.isDefault) - Number(a.isDefault));
  // Unrelated history has no merge-base. Its distance is all of HEAD's history, more than any
  // related ref's, so it sorts last and everything after it is unrelated too.
  if (best === undefined || (await run(cwd, ["merge-base", "HEAD", best.ref])).code !== 0) {
    return null;
  }
  return best.ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
}

/**
 * Repositories cloned inside the checkout but not part of it, such as an ignored `docs/` clone
 * T3 does not track for the thread. Git lists each as one directory and does not look inside;
 * one nested in a deeper folder of an ignored directory is not found.
 */
export async function nestedRepositories(cwd: string) {
  const topLevel = await git(cwd, ["rev-parse", "--show-toplevel"]);
  const others = ["ls-files", "-z", "--others", "--exclude-standard"];
  const listed = [
    ...(await git(topLevel, others)).split("\0"),
    ...(await git(topLevel, [...others, "--ignored", "--directory"])).split("\0"),
  ];
  return [...new Set(listed)]
    .filter((entry) => entry.endsWith("/"))
    .map((entry) => entry.slice(0, -1))
    .map((name) => ({ name, path: NodePath.join(topLevel, name) }))
    .filter((folder) => NodeFS.existsSync(NodePath.join(folder.path, ".git")));
}
