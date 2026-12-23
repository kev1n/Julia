/** Fork: tells the crew worker (`crewWorker.ts`) that a report or a job changed. */
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

/** One pending signal is enough: the worker looks at everything each time. */
export const crewSignal = Effect.runSync(Queue.sliding<void>(1));

export const wakeCrewWorker = Queue.offer(crewSignal, undefined).pipe(Effect.asVoid);
