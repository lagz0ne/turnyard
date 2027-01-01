import { capsule, tag, type Operation } from "@tinkered/core";

import type { Ask } from "@/thread/harness";
import type { Offer } from "@/thread/hosts";
import { ASK } from "@/thread/numbers";
import type { Thread } from "@/thread/shapes";

import { agentSlot } from "./agent";
import { readSlot, saysSlot, waitSlot } from "./lease";
import { bringSlot, checkSlot, growSlot, listenSlot, nowSlot, runOnce, saveSlot } from "./run";

const name = tag<string>({ label: "host.name" });

/** How many agents can work here at the same time. */
const places = tag<number>({ label: "host.places" });

/** What this machine can work on now. */
const offersSlot = tag<Operation.Handle<Promise<Offer[]>, void>>({ label: "host.offers" });

const nextSlot = tag<
  Operation.Handle<Promise<Thread | undefined>, Ask & { host: string; until: AbortSignal }>
>({ label: "host.next" });

/**
 * A machine that runs agents. It asks the server for a thread when it has a free place, and the
 * server never calls it. It keeps nothing: after a crash it starts empty.
 */
export const host = capsule({
  label: "host",
  config: {
    name: name.required,
    places: places.required,
    offers: offersSlot.required,
    agents: agentSlot.all,
    /** What it does with the files of a thread. */
    save: saveSlot.required,
    bring: bringSlot.required,
    /** Runs the check of a task. */
    check: checkSlot.required,
    /** What its containers want from the outside. */
    listen: listenSlot.required,
    // The six calls to the server.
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
      const { name: host, places } = config;
      const asks = { role: "worker", explain: "Asks the server for work" } as const;
      const runs = { role: "worker", explain: "One run, with its own trace" } as const;
      const open = new Map<string, Promise<unknown>>();

      /** One question for work. It ends after some time: the next one says what changed here. */
      const ask = async () => {
        const offers = await settle(config.offers, {}, asks);
        const over = new AbortController();
        const until = AbortSignal.any([over.signal, closing]);
        const late = clock.sleep(ASK, until).then(
          () => over.abort(),
          () => undefined,
        );
        const input = {
          host,
          places,
          offers: offers.status === "success" ? offers.value : [],
          has: [...open.keys()],
          until,
        };
        const got = await settle(config.next, { input }, asks);
        over.abort();
        await late;
        if (got.status === "success") return got.value;

        await clock.sleep(1000, closing).catch(() => undefined);
        return undefined;
      };

      const work = async () => {
        while (!closing.aborted) {
          const thread = await ask();
          if (!thread) continue;

          // Its last run can still be ending. The thread is free before that.
          await open.get(thread.id);
          const own = session({ trace: null }, runs);
          const one = own
            .settle(runOnce, { input: { thread, host, closing } })
            .then(async (got) => {
              if (got.status !== "success") log.error("host: a run broke", { thread: thread.id });
              await own.close();
            })
            .finally(() => open.delete(thread.id));
          open.set(thread.id, one);
        }
        await Promise.all(open.values());
      };
      const working = work();
      defer(async () => {
        await working;
      });
    },
  },
});
