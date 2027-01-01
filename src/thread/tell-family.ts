import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { threadsSlot } from "@/stores/slots";

import { change } from "./change";
import type { Child, Group, Input, InputOf, Thread } from "./shapes";

// Between a thread and the ones that it started. Each letter can come twice: the second one changes
// nothing. So a server that stops in the middle sends all of them again.

/** What one thread says to another one. */
export type Letter = {
  readonly to: string;
  readonly input: Input;
  /** It makes the thread of this child. */
  readonly makes?: true;
};

/** Makes the thread of a child. */
const make = operation({
  label: "family.make",
  input: z.object({
    thread: z.custom<Thread>(),
    group: z.custom<Group>(),
    child: z.custom<Child>(),
    now: z.number(),
  }),
  run: (_, { input: { thread, group, child, now } }): Letter => {
    const { id, text, agent } = child;
    const task = `${thread.id} ${group.id}`;
    const depth = (thread.parent?.depth ?? 0) + 1;
    return {
      to: id,
      makes: true,
      input: {
        kind: "send",
        task: { id: task, by: thread.id, text, how: "next", at: now },
        had: false,
        project: thread.project,
        agent,
        // Another agent cannot use it.
        account: agent === thread.agent ? thread.account : undefined,
        parent: { thread: thread.id, task, depth, save: group.save },
      },
    };
  },
});

/** All that a thread has to say to the others now, in this order. */
export const lettersOf = operation({
  label: "family.lettersOf",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { make },
  run: ({ make }, { input: { thread, now } }): Letter[] => {
    const { id, groups = [], parent } = thread;
    const open = groups.flatMap((group) =>
      group.children.filter((child) => !child.end).map((child) => ({ group, child })),
    );

    const makes = open
      .filter(({ child }) => !child.made)
      .map(({ group, child }) => make.run({ input: { thread, group, child, now } }));
    const recalls = open
      .filter(({ child }) => child.recalled)
      .map(({ child }): Letter => ({ to: child.id, input: { kind: "recall" } }));

    const end = parent?.end;
    const back: Letter[] = end
      ? [{ to: parent.thread, input: { kind: "back", child: id, end } }]
      : [];
    return [...makes, ...recalls, ...back];
  },
});

/** What the thread hears after it made a child. Someone else can have a thread with this name. */
export const heardOf = operation({
  label: "family.heardOf",
  input: z.object({ child: z.string(), why: z.optional(z.string()) }),
  run: (_, { input: { child, why } }): InputOf<"made"> | InputOf<"back"> =>
    why === undefined
      ? { kind: "made", children: [child] }
      : { kind: "back", child, end: { how: "failed", text: why } },
});

/** Sends the letters of a thread. */
export const tellFamily = operation({
  label: "family.tell",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { threads: threadsSlot.required, lettersOf, heardOf, change },
  run: async (deps, { input: { thread }, clock }) => {
    const { threads, lettersOf, heardOf, change } = deps;
    const now = clock.currentTimeMillis();

    for (const { to, input, makes } of lettersOf.run({ input: { thread, now } })) {
      const had = input.kind === "send" && (await threads.has({ id: to, task: input.task.id }));
      const said = await change.run({
        input: { id: to, input: input.kind === "send" ? { ...input, had } : input },
      });
      if (!makes) continue;

      const why = said.kind === "no" ? said.why : undefined;
      const heard = heardOf.run({ input: { child: to, why } });
      await change.run({ input: { id: thread.id, input: heard } });
    }
  },
});
