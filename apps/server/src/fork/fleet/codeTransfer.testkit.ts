// oxlint-disable effecttsgo/node-builtin-import -- builds real git repositories and a real local HTTP peer with Node built-ins for tests
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

import { CODE_HEAD_HEADER, bundleFor } from "./codeTransfer.ts";
import type { FleetConfig } from "./config.ts";

export const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();

/** The commit a ref names, or "" when it does not exist. */
export const refAt = (cwd: string, ref: string) =>
  NodeChildProcess.spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
    cwd,
    encoding: "utf8",
  }).stdout.trim();

export const write = (path: string, text: string) => NodeFS.writeFileSync(path, text);
export const makeDir = (path: string) => NodeFS.mkdirSync(path);
export const read = (path: string) => NodeFS.readFileSync(path, "utf8");

/** Runs `work` with a git on PATH that logs each call, to count processes, not milliseconds. */
export async function countGitCalls<A>(root: string, work: () => Promise<A>) {
  const bin = NodePath.join(root, "bin");
  const log = NodePath.join(root, "calls.log");
  const realGit = NodePath.join(git(root, "--exec-path"), "git");
  NodeFS.mkdirSync(bin);
  NodeFS.writeFileSync(
    NodePath.join(bin, "git"),
    `#!/bin/sh\necho "$1" >> '${log}'\nexec '${realGit}' "$@"\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}${NodePath.delimiter}${path}`;
  try {
    const result = await work();
    return { result, calls: read(log).trim().split("\n").length };
  } finally {
    process.env.PATH = path;
  }
}

/** A temporary folder for one test, removed when its scope closes. */
export const tempRoot = Effect.acquireRelease(
  Effect.sync(() =>
    NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-fleet-code-"))),
  ),
  (root) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
);

/** An origin with one commit on main, pushed from a seed checkout that can push more later. */
export function originWithSeed(root: string) {
  const origin = NodePath.join(root, "origin.git");
  const seed = NodePath.join(root, "seed");
  NodeFS.mkdirSync(seed);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(seed, "init", "--quiet", "--initial-branch=main");
  write(NodePath.join(seed, "app.ts"), "export const version = 1;\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "start");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "--quiet", "origin", "main");
  return { origin, seed };
}

export const fleetConfigFor = (
  userdataDir: string,
  hubUrl = "http://127.0.0.1:9",
): FleetConfig => ({
  hubUrl,
  selfUrl: "http://127.0.0.1:9",
  secret: "test-secret",
  hub: false,
  userdataDir,
  mirrorProjects: false,
});

type PeerAnswer =
  | { readonly repo: string; readonly ref: string }
  | { readonly status: number }
  | { readonly json: unknown };

/**
 * A real HTTP peer on 127.0.0.1 answering `/fork/fleet/<route>` the way the fleet routes do:
 * `bundleOf` names (or later resolves to) the repository and ref to bundle, a status to refuse
 * with, or a JSON reply. Records each route it was asked for.
 */
export const servePeer = (
  bundleOf: (route: string, body: Record<string, unknown>) => PeerAnswer | Promise<PeerAnswer>,
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          readonly baseUrl: string;
          readonly asked: string[];
          server: NodeHttp.Server;
        }>((resolve) => {
          const asked: string[] = [];
          const server = NodeHttp.createServer((request, response) => {
            let text = "";
            request.on("data", (chunk) => (text += chunk));
            request.on("end", () => {
              const route = (request.url ?? "").replace("/fork/fleet/", "");
              asked.push(route);
              const body = JSON.parse(text || "{}") as Record<string, unknown>;
              void Promise.resolve(bundleOf(route, body)).then((answer) => {
                if ("status" in answer) {
                  response.writeHead(answer.status).end();
                  return;
                }
                if ("json" in answer) {
                  response.end(JSON.stringify(answer.json));
                  return;
                }
                bundleFor(answer.repo, answer.ref, body.haves as string[]).then(
                  ({ head, bundle }) => {
                    response.writeHead(bundle === null ? 204 : 200, { [CODE_HEAD_HEADER]: head });
                    response.end(bundle === null ? undefined : Buffer.from(bundle));
                  },
                  (error: unknown) => response.writeHead(409).end(String(error)),
                );
              });
            });
          });
          server.listen(0, "127.0.0.1", () => {
            const address = server.address() as { readonly port: number };
            resolve({ baseUrl: `http://127.0.0.1:${address.port}`, asked, server });
          });
        }),
    ),
    ({ server }) => Effect.promise(() => new Promise<void>((done) => server.close(() => done()))),
  );
