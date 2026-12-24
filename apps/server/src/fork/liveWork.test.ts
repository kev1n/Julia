import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { liveWork as serverLiveWork } from "./liveWork.ts";

/** The deploy idle check's output for a migrated state database. */
const liveWork = (databasePath: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const script = path.join(import.meta.dirname, "../../../../fork/scripts/live-work.sh");
    const output = yield* spawner.string(ChildProcess.make("bash", [script, databasePath]));
    return output.split("\n").filter((line) => line !== "");
  });

/**
 * One thread whose turn completed and left a Claude subagent and a Monitor running,
 * the shape of "Discuss Email with Planner" on studio on 2026-10-14, and a
 * held queued message, which waits for a person and so is not live.
 */
const seed = (sessionStatus: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES ('thread-1', 'project-1', 'Planner', 'claudeAgent', 'full-access', 'default', '2026-10-14', '2026-10-14', '{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_thread_id)
      VALUES
        ('run-1', 'thread-1', 1, 'claudeAgent', 'completed', '2026-10-14', '{}', 'provider-thread-1'),
        ('run-2', 'thread-1', 2, 'claudeAgent', 'queued', '2026-10-14', '{"queueHeld":true}', 'provider-thread-1')`;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_sessions
      (provider_session_id, thread_id, provider, status, updated_at, payload_json)
      VALUES ('session-1', 'thread-1', 'claudeAgent', ${sessionStatus}, '2026-10-14', '{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
      (provider_thread_id, thread_id, provider, provider_session_id, status, updated_at, payload_json)
      VALUES ('provider-thread-1', 'thread-1', 'claudeAgent', 'session-1', 'idle', '2026-10-14',
        '{"pendingBackgroundTasks":[{"taskId":"b1","kind":"monitor","description":"office install"}]}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, run_id, provider_thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES
        ('item-1', 'thread-1', 'run-1', 'provider-thread-1', 1, 'subagent', 'running', '2026-10-14',
          '{"title":"Fix bridge interrupt","origin":"provider_native"}'),
        -- A delegate_task child reports through its own thread's runs.
        ('item-2', 'thread-1', 'run-1', 'provider-thread-1', 2, 'subagent', 'running', '2026-10-14',
          '{"title":"Delegated","origin":"app_owned","childThreadId":"thread-2"}')`;
  });

const databaseWith = (sessionStatus: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const databasePath = path.join(
      yield* fs.makeTempDirectoryScoped({ prefix: "live-work-" }),
      "statev2.sqlite",
    );
    const server = yield* seed(sessionStatus).pipe(
      Effect.andThen(serverLiveWork),
      Effect.provide(NodeSqliteClient.layer({ filename: databasePath })),
    );
    const script = yield* liveWork(databasePath);
    // The server's drain (drain.ts) and the script fallback agree on what is live.
    assert.deepEqual(
      server.map((item) => `${item.kind}\t${item.title}\t${item.what}`).toSorted(),
      script.toSorted(),
    );
    return script;
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("counts background work a completed turn left running as live", () =>
  Effect.gen(function* () {
    assert.deepEqual((yield* databaseWith("ready")).toSorted(), [
      "monitor\tPlanner\toffice install",
      "subagent\tPlanner\tFix bridge interrupt",
    ]);
  }),
);

it.effect("ignores leftover background rows of a stopped provider session", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* databaseWith("stopped"), []);
  }),
);

it.effect("waits between two turns of a deploy, but not for forgotten marks or open watches", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const databasePath = path.join(
      yield* fs.makeTempDirectoryScoped({ prefix: "live-work-between-" }),
      "statev2.sqlite",
    );
    const server = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const thread = Effect.fnUntraced(function* (id: string, endedAgo: string, payload: string) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
          VALUES (${id}, 'project-1', ${id}, 'claudeAgent', 'full-access', 'default', '2026-12-23', '2026-12-23', ${payload})`;
        yield* sql`INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
          VALUES (${`run-${id}`}, ${id}, 1, 'claudeAgent', 'completed', '2026-12-23',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${endedAgo}), '{"startedAt":"2026-12-23"}')`;
      });
      const watching = (checksPending: boolean) =>
        `{"triage":{"stage":"waiting"},"pullRequests":[{"number":1,"watch":{"checksPending":${checksPending}}}]}`;
      yield* thread("deploying", "-20 minutes", '{"triage":{"stage":"shipping"}}');
      yield* thread("forgot its mark", "-10 hours", '{"triage":{"stage":"shipping"}}');
      yield* sql`INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
        VALUES ('cancelled in the queue', 'forgot its mark', 2, 'claudeAgent', 'cancelled', '2026-12-23',
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '{"startedAt":null}')`;
      yield* thread(
        "settled",
        "-5 minutes",
        '{"triage":{"stage":"shipping"},"settledOverride":"settled"}',
      );
      yield* thread("checks run", "-5 minutes", watching(true));
      yield* thread("checks passed", "-5 minutes", watching(false));
      const wakeUp = (id: string, schedule: string, enabled: number, due: string) =>
        sql`INSERT INTO scheduled_tasks
          (task_id, title, prompt, enabled, schedule_json, project_id, thread_id, workspace_strategy_json,
            model_selection_json, runtime_mode, interaction_mode, created_by, creation_source, created_at,
            updated_at, next_run_at, last_run_status, run_count)
          VALUES (${id}, ${id}, 'Look', ${enabled}, ${schedule}, 'project-1', 'checks passed', '{}', '{}',
            'full-access', 'default', 'agent', 'mcp', '2026-12-23', '2026-12-23',
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${due}), 'never', 0)`;
      yield* wakeUp("soon", '{"type":"once"}', 1, "+30 minutes");
      yield* wakeUp("tomorrow", '{"type":"once"}', 1, "+20 hours");
      yield* wakeUp("switched off", '{"type":"once"}', 0, "+30 minutes");
      yield* wakeUp("repeating", '{"type":"interval","everyMs":1800000}', 1, "+10 minutes");
      return yield* serverLiveWork;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
    const lines = server.map((item) => `${item.kind}\t${item.title}\t${item.what}`).toSorted();
    assert.deepEqual(lines, [
      "between turns\tchecks run\tpull request checks",
      "between turns\tdeploying\tmerging or deploying",
      "wake-up\tchecks passed\tsoon",
    ]);
    assert.deepEqual((yield* liveWork(databasePath)).toSorted(), lines);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
