import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import {
  cloneFolderCandidates,
  decodePeerMirror,
  enqueue,
  isMirrorCommand,
  parseState,
  type MirrorState,
} from "./projectMirror.ts";

const request = {
  action: "create",
  repoKey: "github.com/acme/app",
  remoteUrl: "https://github.com/acme/app.git",
  title: "app",
} as const;

describe("enqueue", () => {
  it("keeps one request per machine and repository, the latest winning", () => {
    const empty: MirrorState = { cursor: 0, sources: {}, deliveries: {} };
    const first = enqueue(empty, ["env-a", "env-b"], { ...request, createdAt: 1 });
    const again = enqueue(first, ["env-a"], { ...request, title: "renamed", createdAt: 2 });
    expect(Object.values(again.deliveries).map((d) => [d.environmentId, d.title])).toEqual([
      ["env-a", "renamed"],
      ["env-b", "app"],
    ]);
  });
});

// A removal once erased the project and its threads on every machine; older servers still send it.
describe("a request from another machine", () => {
  it.effect("can add a project here but never remove one", () =>
    Effect.gen(function* () {
      const accepted = (action: string) =>
        decodePeerMirror({ ...request, machine: "laptop", action }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      expect(yield* accepted("create")).toBe(true);
      expect(yield* accepted("delete")).toBe(false);
    }),
  );

  it("is not sent when an earlier version queued a removal", () => {
    const create = { ...request, environmentId: "env-a", createdAt: 1 };
    const deliveries = { a: create, b: { ...create, action: "delete" } };
    expect(parseState(JSON.stringify({ cursor: 7, deliveries }))).toEqual({
      cursor: 7,
      sources: {},
      deliveries: { a: create },
    });
  });
});

describe("cloneFolderCandidates", () => {
  it("names the folder as git clone would, for https and ssh remotes", () => {
    expect(cloneFolderCandidates("~", "https://github.com/acme/app.git").slice(0, 2)).toEqual([
      "~/app",
      "~/app-2",
    ]);
    expect(cloneFolderCandidates("/srv/code/", "git@github.com:acme/x")[0]).toBe("/srv/code/x");
  });
});

describe("isMirrorCommand", () => {
  it("tells this module's own commands from the user's, so they are never echoed", () => {
    expect(isMirrorCommand("fleet-mirror:create:p1")).toBe(true);
    expect(isMirrorCommand("project-clone-create:p1")).toBe(false);
    expect(isMirrorCommand(null)).toBe(false);
  });
});
