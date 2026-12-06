import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const echo = (text: string) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.string(ChildProcess.make("echo", [text])),
  );

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("process launcher", () => {
  it.live("keeps launching commands after a /tmp cleanup deletes its socket", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const tmp = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
      // The proxy puts its socket under os.tmpdir(), which reads TMPDIR.
      yield* Effect.acquireRelease(
        Effect.sync(() => vi.stubEnv("TMPDIR", tmp)),
        () => Effect.sync(() => vi.unstubAllEnvs()),
      );

      const launched = yield* Layer.build(
        NodeChildProcessSpawner.layerProxyProcess().pipe(Layer.provide(NodeServices.layer)),
      );
      const run = (text: string) => echo(text).pipe(Effect.provide(launched));

      expect(yield* run("before")).toBe("before\n");
      for (const entry of yield* fileSystem.readDirectory(tmp)) {
        if (entry.startsWith("effect-proxy-")) {
          yield* fileSystem.remove(`${tmp}/${entry}`, { recursive: true });
        }
      }
      expect(yield* run("after")).toBe("after\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
