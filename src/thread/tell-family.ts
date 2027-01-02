import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { liveSlot, threadsSlot } from "@/stores/slots";

import { change } from "./change";
import { SERVED } from "./hint";
import { seatSlot } from "./seats";
import type { Child, Group, InputOf, Thread } from "./shapes";
import { ordersOf } from "./view";

// Between a thread and the ones that get work from it. Each letter can come twice: the second one
// changes nothing. So a server that stops in the middle sends all of them again.

/** What one thread says to another one. */
export type Letter = {
  readonly to: string;
  readonly input: InputOf<"send"> | InputOf<"recall"> | InputOf<"back">;
};

/** How long the work may take. Words to the one that gave the work have no limit. */
const timeFor = operation({
  label: "family.timeFor",
  input: z.object({ thread: z.custom<Thread>(), child: z.custom<Child>() }),
  run: (_, { input: { thread, child } }) =>
    child.steers ? undefined : thread.role?.delegate?.[child.role ?? ""]?.timeout,
});

/** Gives the work to its thread, and makes this thread when it is new. */
const give = operation({
  label: "family.give",
  input: z.object({
    thread: z.custom<Thread>(),
    group: z.custom<Group>(),
    child: z.custom<Child>(),
    now: z.number(),
  }),
  depends: { seat: seatSlot.required, timeFor },
  run: async ({ seat, timeFor }, { input: { thread, group, child, now } }): Promise<Letter> => {
    const { role: pin } = thread;
    // Its place is in the same version as the one of its giver.
    const got = pin && (await seat.run({ input: { pin, role: child.role } }));

    const { id, text, agent, old, check, immediate, steers } = child;
    const task = `${thread.id} ${group.id}`;
    const { depth = 1, asked, save } = group;
    const timeout = timeFor.run({ input: { thread, child } });
    return {
      to: id,
      input: {
        kind: "send",
        task: {
          id: task,
          by: thread.id,
          text,
          how: immediate ? "now" : "next",
          at: now,
          other: true,
          check: check === undefined ? undefined : { run: check },
        },
        had: false,
        project: thread.project,
        agent,
        model: got?.model,
        role: got?.role,
        // Another agent cannot use it.
        account: agent === thread.agent ? thread.account : undefined,
        outside: thread.outside,
        order: { thread: thread.id, task, depth, asked, save, old, steers, timeout },
      },
    };
  },
});

/** All that a thread has to say to the others now, in this order. */
export const lettersOf = operation({
  label: "family.lettersOf",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { give, ordersOf },
  run: async ({ give, ordersOf }, { input: { thread, now } }): Promise<Letter[]> => {
    const { id, groups = [] } = thread;
    const open = groups.flatMap((group) =>
      group.children.filter((child) => !child.end).map((child) => ({ group, child })),
    );

    const gives = await Promise.all(
      open
        .filter(({ child }) => !child.made)
        .map(({ group, child }) => give.run({ input: { thread, group, child, now } })),
    );
    const recalls = open
      .filter(({ child }) => child.recalled)
      .map(({ group, child }): Letter => {
        return { to: child.id, input: { kind: "recall", task: `${id} ${group.id}` } };
      });
    const backs = ordersOf
      .run({ input: { thread } })
      .flatMap(({ thread: to, task, end, told, record }): Letter[] =>
        end && !told && !record ? [{ to, input: { kind: "back", child: id, task, end } }] : [],
      );
    return [...gives, ...recalls, ...backs];
  },
});

/** What the thread writes down after its letter. Someone else can have a thread with this name. */
export const heardOf = operation({
  label: "family.heardOf",
  input: z.object({ letter: z.custom<Letter>(), why: z.optional(z.string()) }),
  run: (
    _,
    { input: { letter, why } },
  ): InputOf<"made"> | InputOf<"back"> | InputOf<"told"> | undefined => {
    const { to, input } = letter;
    switch (input.kind) {
      case "send": {
        const task = input.task.id;
        return why === undefined
          ? { kind: "made", child: to, task }
          : { kind: "back", child: to, task, end: { how: "failed", text: why } };
      }
      case "back":
        return { kind: "told", task: input.task };
      case "recall":
        return undefined;
    }
  },
});

/** Work that a record started is over, and the record does not know it yet. It gets no letter: it reads the
 * end here, and then says that it heard it. */
const tellRecords = operation({
  label: "family.tellRecords",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { live: liveSlot.required, ordersOf },
  run: async ({ live, ordersOf }, { input: { thread } }) => {
    const orders = ordersOf.run({ input: { thread } });
    if (!orders.some(({ record, end, told }) => record && end && !told)) return;
    await live.say(SERVED, thread.id);
    await live.say(SERVED, "");
  },
});

/** Sends the letters of a thread. */
export const tellFamily = operation({
  label: "family.tell",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { threads: threadsSlot.required, lettersOf, heardOf, change, tellRecords },
  run: async (deps, { input: { thread }, clock }) => {
    const { threads, lettersOf, heardOf, change, tellRecords } = deps;
    await tellRecords.run({ input: { thread } });
    const now = clock.currentTimeMillis();

    for (const letter of await lettersOf.run({ input: { thread, now } })) {
      const { to, input } = letter;
      const had = input.kind === "send" && (await threads.has({ id: to, task: input.task.id }));
      const said = await change.run({
        input: { id: to, input: input.kind === "send" ? { ...input, had } : input },
      });

      const why = said.kind === "no" ? said.why : undefined;
      const heard = heardOf.run({ input: { letter, why } });
      if (heard) await change.run({ input: { id: thread.id, input: heard } });
    }
  },
});
