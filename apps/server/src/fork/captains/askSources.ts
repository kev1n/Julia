/**
 * Fork: asks from outside T3. `fork-ask-sources.json` beside the server's own files names, for each
 * source, a command that prints its open asks and one that takes an answer. They run as written,
 * without a shell, and what they print is text for the user and nothing else. A list can take long,
 * so what each source last said is kept in memory and read again behind the client's back.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the folder of the server's own files
import * as NodePath from "node:path";

import {
  type ForkAnswerOutsideAskInput,
  ForkAskError,
  type ForkAskSource,
  type ForkAskSources,
  ForkOutsideAsk,
} from "@t3tools/contracts/forkAsks";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";

const FILE = "fork-ask-sources.json";

const Argv = Schema.NonEmptyArray(Schema.String);
const Source = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  list: Argv,
  answer: Argv,
});
const decodeSources = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Source)));
const decodeAsks = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ asks: Schema.Array(ForkOutsideAsk) })),
);
const encodeAnswer = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      optionId: Schema.optional(Schema.String),
      text: Schema.optional(Schema.String),
    }),
  ),
);

const readSources = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const { environmentIdPath } = yield* ServerConfig.ServerConfig;
  const path = NodePath.join(NodePath.dirname(environmentIdPath), FILE);
  if (!(yield* files.exists(path))) return [];
  return yield* files.readFileString(path).pipe(Effect.flatMap(decodeSources));
}).pipe(
  Effect.mapError(
    (error) => new ForkAskError({ message: `${FILE} could not be read: ${error.message}` }),
  ),
);

/** A real list command took 14 to 21 seconds (measured 2026-12-22); this leaves it three times that. */
const COMMAND_TIMEOUT = "60 seconds";

const run = Effect.fn("askSources.run")(function* (
  [command, ...args]: typeof Argv.Type,
  stdin?: string,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const { code, stdout, stderr } = yield* runner
    .run({ command, args, timeout: COMMAND_TIMEOUT, ...(stdin === undefined ? {} : { stdin }) })
    .pipe(Effect.mapError((error) => new ForkAskError({ message: error.message })));
  if (code !== 0) {
    const said = stderr.trim().split("\n").at(-1) ?? "";
    return yield* new ForkAskError({
      message: `The command ended with code ${code}${said === "" ? "." : `: ${said}`}`,
    });
  }
  return stdout;
});

const isWebLink = (link: string) => /^https?:$/.test(URL.parse(link)?.protocol ?? "");

const readAsks = Effect.fn("askSources.readAsks")(function* (source: typeof Source.Type) {
  const { asks } = yield* run(source.list).pipe(
    Effect.flatMap((stdout) =>
      decodeAsks(stdout).pipe(
        Effect.mapError(
          (error) =>
            new ForkAskError({ message: `The command printed no list of asks: ${error.message}` }),
        ),
      ),
    ),
  );
  return asks.map(({ link, ...ask }) =>
    link !== undefined && isWebLink(link) ? { ...ask, link } : ask,
  );
});

/** Clients ask this often (`state/forkAsks.ts`), so an older read is due again. */
const REFRESH_MS = 60_000;

/** What a source last said, and the one read of it that may be under way. */
interface Kept {
  hasRead: boolean;
  asks: ReadonlyArray<ForkOutsideAsk>;
  error: string | undefined;
  startedAt: number;
  /** `answered` holds the asks answered since it started, which it may still have read as open. */
  running: { readonly done: Deferred.Deferred<void>; readonly answered: Set<string> } | null;
}

/** By source as the file has it, so a changed command starts afresh. */
const kept = new Map<string, Kept>();
const keyOf = (source: typeof Source.Type) => JSON.stringify(source);

const startRead = (source: typeof Source.Type, entry: Kept, now: number) =>
  Effect.suspend(() => {
    if (entry.running !== null) return Effect.void;
    const running = { done: Deferred.makeUnsafe<void>(), answered: new Set<string>() };
    entry.running = running;
    entry.startedAt = now;
    return readAsks(source).pipe(
      Effect.catchDefect((defect) => Effect.fail(new ForkAskError({ message: String(defect) }))),
      Effect.match({
        onSuccess: (asks) => {
          entry.asks = asks.filter(({ id }) => !running.answered.has(id));
          entry.error = undefined;
        },
        // What it said before still waits, as far as anyone knows.
        onFailure: ({ message }) => {
          entry.error = message;
        },
      }),
      Effect.ensuring(
        Effect.suspend(() => {
          entry.running = null;
          entry.hasRead = true;
          return Deferred.succeed(running.done, undefined);
        }),
      ),
      // It outlives the client that asked.
      Effect.forkDetach,
      Effect.asVoid,
    );
  });

const listOne = Effect.fn("askSources.listOne")(function* (source: typeof Source.Type) {
  const now = yield* Clock.currentTimeMillis;
  const key = keyOf(source);
  const known = kept.get(key);
  const entry: Kept = known ?? {
    hasRead: false,
    asks: [],
    error: undefined,
    startedAt: now,
    running: null,
  };
  if (known === undefined) kept.set(key, entry);
  if (known === undefined || now - entry.startedAt >= REFRESH_MS) {
    yield* startRead(source, entry, now);
  }
  // Only the first read has nothing to show meanwhile.
  if (entry.running !== null && !entry.hasRead) yield* Deferred.await(entry.running.done);
  return {
    id: source.id,
    label: source.label,
    asks: entry.asks,
    ...(entry.error === undefined ? {} : { error: entry.error }),
  } satisfies ForkAskSource;
});

export const listOutsideAsks = readSources.pipe(
  Effect.flatMap((sources) => Effect.forEach(sources, listOne, { concurrency: "unbounded" })),
  // A broken file must not look like a machine where nothing waits.
  Effect.catch(({ message }) =>
    Effect.succeed([{ id: FILE, label: FILE, asks: [], error: message } satisfies ForkAskSource]),
  ),
  Effect.map((sources): ForkAskSources => ({ sources })),
);

export const answerOutsideAsk = Effect.fn("askSources.answer")(function* ({
  sourceId,
  askId,
  optionId,
  text,
}: ForkAnswerOutsideAskInput) {
  const source = (yield* readSources).find(({ id }) => id === sourceId);
  if (source === undefined) {
    return yield* new ForkAskError({
      message: `This machine has no source of asks "${sourceId}".`,
    });
  }
  if (optionId === undefined && !text?.trim()) {
    return yield* new ForkAskError({ message: "Pick an option or write an answer." });
  }
  const answer = yield* encodeAnswer({
    id: askId,
    ...(optionId === undefined ? {} : { optionId }),
    ...(text === undefined ? {} : { text }),
  }).pipe(Effect.orDie);
  yield* run(source.answer, answer);
  const entry = kept.get(keyOf(source));
  if (entry !== undefined) {
    entry.asks = entry.asks.filter(({ id }) => id !== askId);
    entry.running?.answered.add(askId);
  }
  return {};
});
