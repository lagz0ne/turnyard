import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { back, made } from "./family";
import { beat, look, lost, outcome, stopped, take, write } from "./host";
import {
  answer,
  drop,
  edit,
  goOn,
  move,
  newThread,
  on,
  recall,
  remove,
  send,
  stop,
  told,
  use,
} from "./person";
import type { Decision, Input, Thread } from "./shapes";

/** A deleted thread hears nothing any more. */
const afterAll = operation({
  label: "thread.afterAll",
  input: z.object({ id: z.string(), input: z.custom<Input>() }),
  run: (_, { input: { id, input } }) => {
    // The answer to the first time got lost.
    if (input.kind === "delete") return { kind: "same" } as const;
    return { kind: "no", why: `"${id}" is deleted. Give a new thread another name.` } as const;
  },
});

/**
 * One step of a thread: the state, what is said to it, and the time. It reads nothing else and
 * changes nothing. The server and the model in `model/` run this same operation.
 */
export const decide = operation({
  label: "thread.decide",
  input: z.object({
    id: z.string(),
    thread: z.optional(z.custom<Thread>()),
    input: z.custom<Input>(),
    now: z.number(),
  }),
  depends: {
    afterAll,
    newThread,
    send,
    answer,
    stop,
    goOn,
    edit,
    move,
    drop,
    remove,
    use,
    on,
    take,
    beat,
    write,
    stopped,
    outcome,
    look,
    lost,
    made,
    back,
    recall,
    told,
  },
  run: (deps, { input: { id, thread: had, input, now } }): Decision => {
    if (had?.gone) return deps.afterAll.run({ input: { id, input } });
    if (input.kind === "send") {
      const thread = had ?? deps.newThread.run({ input: { id, input } });
      return deps.send.run({ input: { thread, now, input } });
    }

    const thread = had;
    if (!thread) return { kind: "no", why: `There is no thread "${id}".` };

    switch (input.kind) {
      case "answer":
        return deps.answer.run({ input: { thread, now, input } });
      case "stop":
        return deps.stop.run({ input: { thread, now, input } });
      case "go":
        return deps.goOn.run({ input: { thread, now, input } });
      case "edit":
        return deps.edit.run({ input: { thread, now, input } });
      case "move":
        return deps.move.run({ input: { thread, now, input } });
      case "drop":
        return deps.drop.run({ input: { thread, now, input } });
      case "delete":
        return deps.remove.run({ input: { thread, now, input } });
      case "use":
        return deps.use.run({ input: { thread, now, input } });
      case "on":
        return deps.on.run({ input: { thread, now, input } });
      case "take":
        return deps.take.run({ input: { thread, now, input } });
      case "beat":
        return deps.beat.run({ input: { thread, now, input } });
      case "write":
        return deps.write.run({ input: { thread, now, input } });
      case "stopped":
        return deps.stopped.run({ input: { thread, now, input } });
      case "outcome":
        return deps.outcome.run({ input: { thread, now, input } });
      case "look":
        return deps.look.run({ input: { thread, now, input } });
      case "lost":
        return deps.lost.run({ input: { thread, now, input } });
      case "made":
        return deps.made.run({ input: { thread, now, input } });
      case "back":
        return deps.back.run({ input: { thread, now, input } });
      case "recall":
        return deps.recall.run({ input: { thread, now, input } });
      case "told":
        return deps.told.run({ input: { thread, now, input } });
    }
  },
});
