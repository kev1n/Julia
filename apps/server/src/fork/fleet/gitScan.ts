// oxlint-disable effecttsgo/node-builtin-import -- uses Node built-ins outside the Effect runtime
/**
 * Fork: what a checkout has changed, from git. Committed changes are measured from the
 * merge-base with the default remote branch or a closer local branch it is stacked on; the rest
 * comes from `git status`.
 */
import * as NodeChildProcess from "node:child_process";

import { HEARTBEAT_MS } from "./config.ts";
import type { FleetPathChange } from "./model.ts";

const git = (cwd: string, args: ReadonlyArray<string>): Promise<string> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "git",
      ["-c", "core.quotepath=off", ...args],
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        // A scan older than one heartbeat is superseded; a stuck git must not stall the publisher.
        timeout: HEARTBEAT_MS,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

const CHANGE: Record<string, FleetPathChange["change"]> = {
  A: "A",
  M: "M",
  D: "D",
  R: "R",
  C: "A",
  T: "T",
  U: "U",
};

/** Parse `git status --porcelain=v2 -z --branch --untracked-files=all`. */
export function parseStatusV2(output: string): {
  readonly head: string | null;
  readonly branch: string | null;
  readonly changes: ReadonlyArray<FleetPathChange>;
} {
  const fields = output.split("\0");
  let head: string | null = null;
  let branch: string | null = null;
  const changes: FleetPathChange[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const line = fields[index]!;
    if (line === "") continue;
    if (line.startsWith("# branch.oid ")) {
      const oid = line.slice("# branch.oid ".length);
      head = oid === "(initial)" ? null : oid;
      continue;
    }
    if (line.startsWith("# branch.head ")) {
      const name = line.slice("# branch.head ".length);
      branch = name === "(detached)" ? null : name;
      continue;
    }
    if (line.startsWith("? ")) {
      changes.push({ path: line.slice(2), kind: "untracked", change: "A" });
      continue;
    }
    const kind = line[0];
    if (kind !== "1" && kind !== "2" && kind !== "u") continue;
    const parts = line.split(" ");
    const xy = parts[1] ?? "..";
    // Field counts per porcelain v2: ordinary 9, rename 10, unmerged 11 (path last).
    const pathFieldIndex = kind === "1" ? 8 : kind === "2" ? 9 : 10;
    const path = parts.slice(pathFieldIndex).join(" ");
    const from = kind === "2" ? fields[++index] : undefined;
    if (kind === "u") {
      changes.push({ path, kind: "unstaged", change: "U" });
      continue;
    }
    const staged = xy[0] ?? ".";
    const unstaged = xy[1] ?? ".";
    if (staged !== ".") {
      changes.push({
        path,
        kind: "staged",
        change: CHANGE[staged] ?? "M",
        ...(staged === "R" && from !== undefined ? { from } : {}),
      });
    }
    if (unstaged !== ".") {
      changes.push({ path, kind: "unstaged", change: CHANGE[unstaged] ?? "M" });
    }
  }
  return { head, branch, changes };
}

/** Parse `git diff --name-status -z -M`. */
export function parseNameStatus(output: string): ReadonlyArray<FleetPathChange> {
  const fields = output.split("\0").filter((field) => field !== "");
  const changes: FleetPathChange[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const status = fields[index]!;
    const letter = status[0] ?? "M";
    if (letter === "R" || letter === "C") {
      const from = fields[++index]!;
      const path = fields[++index]!;
      changes.push(
        letter === "R"
          ? { path, kind: "committed", change: "R", from }
          : { path, kind: "committed", change: "A" },
      );
    } else {
      changes.push({ path: fields[++index]!, kind: "committed", change: CHANGE[letter] ?? "M" });
    }
  }
  return changes;
}

export interface CheckoutScan {
  readonly head: string | null;
  readonly branch: string | null;
  readonly base: { readonly ref: string; readonly sha: string } | null;
  readonly changes: ReadonlyArray<FleetPathChange>;
}

async function defaultRemoteRef(cwd: string): Promise<string | null> {
  const symbolic = await git(cwd, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).catch(
    () => "",
  );
  if (symbolic.trim() !== "") return symbolic.trim();
  for (const candidate of ["refs/remotes/origin/main", "refs/remotes/origin/master"]) {
    const exists = await git(cwd, ["rev-parse", "-q", "--verify", candidate]).catch(() => "");
    if (exists.trim() !== "") return candidate;
  }
  return null;
}

/**
 * The closest base: the default remote branch or the local branch with the fewest commits of
 * HEAD's own, preferring the default on a tie. One `for-each-ref` walk measures every candidate
 * against the scanned HEAD (`ahead-behind`'s second number is `git rev-list --count ref..HEAD`),
 * so a repository with thousands of local branches costs a few git processes, not two per branch
 * (a clone with 1840 local branches: 24.5 s per checkout before, 40 ms after, 2026-12-19).
 */
async function resolveBase(
  cwd: string,
  head: string,
  branch: string | null,
): Promise<{ readonly ref: string; readonly sha: string } | null> {
  const defaultRef = await defaultRemoteRef(cwd);
  const listed = await git(cwd, [
    "for-each-ref",
    `--format=%(ahead-behind:${head}) %(refname)`,
    "refs/heads",
    ...(defaultRef === null ? [] : [defaultRef]),
  ]);
  const candidates = listed
    .split("\n")
    .map((line) => line.split(" "))
    .filter((parts) => parts.length === 3 && parts[2] !== `refs/heads/${branch ?? ""}`)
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
  const best = candidates[0];
  if (best === undefined) return null;
  const sha = (await git(cwd, ["merge-base", head, best.ref]).catch(() => "")).trim();
  return sha === "" ? null : { ref: best.ref.replace(/^refs\/(heads|remotes)\//, ""), sha };
}

export async function scanCheckout(cwd: string): Promise<CheckoutScan> {
  const status = parseStatusV2(
    await git(cwd, ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]),
  );
  if (status.head === null) return { ...status, base: null };
  const base = await resolveBase(cwd, status.head, status.branch);
  const committed =
    base === null || base.sha === status.head
      ? []
      : parseNameStatus(
          await git(cwd, ["diff", "--name-status", "-z", "-M", base.sha, status.head]),
        );
  return {
    head: status.head,
    branch: status.branch,
    base,
    changes: [...committed, ...status.changes],
  };
}
