import { capsule, tag, type Operation } from "@tinkered/core";

import { countSlot } from "@/numbers/shape";
import type { Offer } from "@/thread/crew";
import type { Ask } from "@/thread/harness";
import { ASK } from "@/thread/numbers";
import type { Thread } from "@/thread/shapes";

import { agentSlot } from "./agent";
import { readSlot, saysSlot, waitSlot } from "./lease";
import { changedSlot } from "./note";
import {
  bringSlot,
  checkSlot,
  firstSlot,
  giveSlot,
  growSlot,
  listenSlot,
  ownSlot,
  skillsSlot,
  runOnce,
  saveSlot,
  wordsSlot,
} from "./run";
import { recallSlot } from "./tools";

const name = tag<string>({ label: "host.name" });

/** How many agents can work here at the same time. */
const places = tag<number>({ label: "host.places" });

/** What this machine can work on now. */
const offersSlot = tag<Operation.Handle<Promise<Offer[]>, void>>({ label: "host.offers" });

const nextSlot = tag<
  Operation.Handle<Promise<Thread[]>, Ask & { host: string; until: AbortSignal }>
>({ label: "host.next" });

/**
 * A machine that runs agents. It asks the server for threads when it has free places, and the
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
    first: firstSlot.required,
    own: ownSlot.required,
    changed: changedSlot.required,
    /** The skills that it has in its folder. */
    skills: skillsSlot.required,
    bring: bringSlot.required,
    give: giveSlot.required,
    /** Runs the check of a task. */
    check: checkSlot.required,
    /** What its containers want from the outside. */
    listen: listenSlot.required,
    // The six calls to the server.
    words: wordsSlot.required,
    recall: recallSlot.required,
    next: nextSlot.required,
    wait: waitSlot.required,
    read: readSlot.required,
    says: saysSlot.required,
    grow: growSlot.required,
    /** Counts how well it goes. */
    count: countSlot.required,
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
        return [];
      };

      const begin = (thread: Thread) => {
        const own = session({ trace: null }, runs);
        // Its last run can still be ending. The thread is free before that.
        const one = Promise.resolve(open.get(thread.id))
          .then(() => own.settle(runOnce, { input: { thread, host, closing } }))
          .then(async (got) => {
            if (got.status !== "success") log.error("host: a run broke", { thread: thread.id });
            await own.close();
          })
          .finally(() => {
            if (open.get(thread.id) === one) open.delete(thread.id);
          });
        open.set(thread.id, one);
      };

      const work = async () => {
        while (!closing.aborted) {
          for (const thread of await ask()) begin(thread);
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
