import { operation } from "@tinkered/core";

import { pausesSlot } from "@/pauses";
import { listSlot, type Post, threadsSlot } from "@/stores/slots";

import { places, waitsAt } from "./hosts";
import type { Thread } from "./shapes";
import { sinceTag } from "./since";
import { ownReason } from "./why";

// Work that stands still, for the alarms. It only says what is so now. How long it may be so is not
// decided here.

/** It looks at so many threads, the ones that wait longest. */
const MOST = 100;

export type Stuck = {
  /** Machines with a free place, and the work that they could take. The oldest comes first. */
  readonly still: readonly { readonly host: string; readonly threads: readonly Post[] }[];
  /** Machines that are off or too old, and the threads that need one of them. */
  readonly off: readonly {
    readonly host: string;
    readonly old: boolean;
    readonly threads: readonly string[];
  }[];
  /** Steps that the other stores did not hear about. */
  readonly posts: readonly Post[];
};

/** The threads that want a machine now, in the order of the queue. */
const wanting = operation({
  label: "harness.wanting",
  depends: {
    since: sinceTag,
    pauses: pausesSlot.required,
    threads: threadsSlot.required,
    list: listSlot.required,
    ownReason,
  },
  run: async ({ since, pauses, threads, list, ownReason }, { clock }) => {
    if (clock.currentTimeMillis() < since.until || (await pauses.run()).all) return [];

    const rows = (await list.find({}))
      .filter(({ state }) => state === "waits")
      .toSorted((a, b) => a.at - b.at);
    const all = await Promise.all(rows.slice(0, MOST).map(({ id }) => threads.load(id)));

    const now = clock.currentTimeMillis();
    const readyAt = ({ turn, waiting }: Thread) => (turn?.task ?? waiting[0])?.at ?? now;
    return all
      .filter((thread) => thread !== undefined)
      .filter((thread) => ownReason.run({ input: { thread, now } }) === undefined)
      .toSorted((a, b) => readyAt(a) - readyAt(b));
  },
});

export const stuck = operation({
  label: "harness.stuck",
  depends: { threads: threadsSlot.required, wanting, places, waitsAt },
  run: async ({ threads, wanting, places, waitsAt }): Promise<Stuck> => {
    const still = new Map<string, Post[]>();
    const off = new Map<string, string[]>();
    const all = await places.run();
    for (const thread of await wanting.run()) {
      const { id, rev } = thread;
      const hosts = await waitsAt.run({ input: { thread, all } });
      const ready = hosts.filter(({ state }) => state === "ready");

      const free = ready.find(({ has, most }) => has.length < most);
      if (free) still.set(free.name, [...(still.get(free.name) ?? []), { id, rev }]);
      if (ready.length) continue;

      for (const { name } of hosts.filter(({ state }) => state === "off" || state === "old")) {
        off.set(name, [...(off.get(name) ?? []), id]);
      }
    }
    return {
      still: [...still].map(([host, threads]) => ({ host, threads })),
      off: [...off].map(([host, threads]) => {
        const old = all.some((one) => one.name === host && one.old);
        return { host, old, threads };
      }),
      posts: await threads.outbox(MOST),
    };
  },
});
