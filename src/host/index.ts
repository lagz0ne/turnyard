import { capsule, tag, type Operation } from "@tinkered/core";

import type { Thread } from "@/thread/shapes";

import { agentSlot } from "./agent";
import { readSlot, saysSlot, waitSlot } from "./lease";
import { bringSlot, growSlot, listenSlot, nowSlot, runOnce, saveSlot } from "./run";

const name = tag<string>({ label: "host.name" });

const nextSlot = tag<
  Operation.Handle<Promise<Thread | undefined>, { host: string; until: AbortSignal }>
>({ label: "host.next" });

const startsSlot = tag<Operation.Handle<Promise<void>, { host: string }>>({ label: "host.starts" });

/**
 * A machine that runs agents. It asks the server for a thread when it has a free place, and the
 * server never calls it. It keeps nothing: after a crash it starts empty.
 */
export const host = capsule({
  label: "host",
  config: {
    name: name.required,
    agents: agentSlot.all,
    /** What it does with the files of a thread. */
    save: saveSlot.required,
    bring: bringSlot.required,
    /** What its containers want from the outside. */
    listen: listenSlot.required,
    // The six calls to the server.
    starts: startsSlot.required,
    next: nextSlot.required,
    wait: waitSlot.required,
    read: readSlot.required,
    says: saysSlot.required,
    grow: growSlot.required,
    now: nowSlot.required,
  },
  hooks: {
    async start({ config, next, settle, session, closing, clock, log, defer }) {
      await next();
      const { name: host } = config;
      const asks = { role: "worker", explain: "Asks the server for work" } as const;
      const runs = { role: "worker", explain: "One run, with its own trace" } as const;
      const open = new Set<Promise<unknown>>();
      const rest = () => clock.sleep(1000, closing).catch(() => undefined);

      /** Repeats until the server answers. */
      const insist = async <T, I>(op: Operation.Handle<Promise<T>, I>, input: I) => {
        while (!closing.aborted) {
          const got = await settle(op, { input }, asks);
          if (got.status === "success") return got.value;

          await rest();
        }
        return undefined;
      };

      const work = async () => {
        await insist(config.starts, { host });
        while (!closing.aborted) {
          const thread = await insist(config.next, { host, until: closing });
          if (!thread) continue;

          const own = session({ trace: null }, runs);
          const one = own
            .settle(runOnce, { input: { thread, host, closing } })
            .then(async (got) => {
              if (got.status !== "success") log.error("host: a run broke", { thread: thread.id });
              await own.close();
            })
            .finally(() => open.delete(one));
          open.add(one);
        }
        await Promise.all(open);
      };
      const working = work();
      defer(async () => {
        await working;
      });
    },
  },
});
