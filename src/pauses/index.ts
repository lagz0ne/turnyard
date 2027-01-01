import { capsule, operation, resource, type Operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot, liveSlot } from "@/stores/slots";
import { tellAll } from "@/thread/hint";

// The switch. You pause all new work, or the new work of one machine or one account. What works now goes
// on to its end.

export const pausedShape = z.object({
  kind: z.enum(["all", "machine", "account"]),
  /** The machine or the account. None: all new work. */
  name: z._default(z.string(), ""),
});

const keptShape = z.array(z.extend(pausedShape, { by: z.string(), at: z.number() }));

/** What you paused, who did it, and when. */
export type Paused = z.infer<typeof keptShape>[number];

/** The same, as the queue asks for it. */
export type Pauses = {
  readonly all: boolean;
  readonly machines: readonly string[];
  readonly accounts: readonly string[];
};

export const pausesSlot = tag<Operation.Handle<Promise<Pauses>, void>>({ label: "pauses.slot" });

/** The queue asks very often. Another server hears of a change after this time at the most. */
const FRESH = 1000;

const memory = resource({
  label: "pauses.memory",
  factory: (): { at: number; now: Pauses } => ({
    at: -Infinity,
    now: { all: false, machines: [], accounts: [] },
  }),
});

const list = operation({
  label: "pauses.list",
  depends: { book: bookSlot.required },
  run: async ({ book }): Promise<readonly Paused[]> =>
    keptShape.parse(JSON.parse((await book.read("pauses")) ?? "[]")),
});

/** What is paused now. */
const now = operation({
  label: "pauses.now",
  depends: { memory, list },
  run: async ({ memory, list }, { clock }): Promise<Pauses> => {
    const at = clock.currentTimeMillis();
    if (at < memory.at + FRESH) return memory.now;

    const all = await list.run();
    const names = (kind: Paused["kind"]) =>
      all.filter((one) => one.kind === kind).map(({ name }) => name);
    memory.now = {
      all: names("all").length > 0,
      machines: names("machine"),
      accounts: names("account"),
    };
    memory.at = at;
    return memory.now;
  },
});

/** The accounts that may not begin to pay. */
const accounts = operation({
  label: "pauses.accounts",
  depends: { now },
  run: async ({ now }) => (await now.run()).accounts,
});

/** You pause something, or it goes on. The same twice changes nothing. */
const turn = operation({
  label: "pauses.turn",
  input: z.extend(pausedShape, { by: z.string(), on: z.boolean() }),
  depends: {
    changePaper,
    memory,
    tellAll,
    live: liveSlot.required,
    record: recordSlot.required,
  },
  run: async (deps, { input: { kind, name, by, on }, clock }) => {
    const { changePaper, memory, tellAll, live, record } = deps;
    const at = clock.currentTimeMillis();
    await changePaper.run({
      input: {
        name: "pauses",
        change: (text = "[]") => {
          const had = keptShape.parse(JSON.parse(text));
          const others = had.filter((one) => one.kind !== kind || one.name !== name);
          if (!on) return JSON.stringify(others);
          return others.length < had.length
            ? text
            : JSON.stringify([...had, { kind, name, by, at }]);
        },
      },
    });

    memory.at = -Infinity;
    await tellAll.run({ input: { kind: "pauses" } });
    // Machines wait for this ring.
    if (!on) await live.say("work", "");

    const what = `${on ? "Paused" : "Resumed"}: ${kind === "all" ? "all new work" : `${kind} ${name}`}`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
  },
});

export const pauses = capsule({
  label: "pauses",
  config: { book: bookSlot.required, live: liveSlot.required, record: recordSlot.required },
  exports: { list, now, accounts, turn },
});
