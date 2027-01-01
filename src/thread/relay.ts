import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { isAlone } from "@/stores/alone";
import { listSlot, liveSlot, queueSlot, threadsSlot, timersSlot } from "@/stores/slots";

import { change, news } from "./change";
import { ROWS, tellAll } from "./hint";
import { isHeld, laneOf } from "./hosts";
import { REPAIR, REPAIR_ALL } from "./numbers";
import type { Thread } from "./shapes";
import { tellFamily } from "./tell-family";
import { nextLook, rowOf, wantsHost } from "./view";

// From the threads to the queue, the timers and the list. It reads the thread as it is now, so an
// old word, or the same one twice, changes nothing.

/** A thread that wants a machine goes into the queue. */
const putInQueue = operation({
  label: "relay.putInQueue",
  input: z.object({ thread: z.custom<Thread>(), now: z.number() }),
  depends: { queue: queueSlot.required, live: liveSlot.required, wantsHost, laneOf, isHeld },
  run: async ({ queue, live, wantsHost, laneOf, isHeld }, { input }) => {
    const { thread, now } = input;
    const lane = laneOf.run({ input: { thread } });
    if (lane === undefined || !wantsHost.run({ input })) return;
    if (await isHeld.run({ input: { thread } })) return;

    const since = (thread.turn?.task ?? thread.waiting[0])?.at ?? now;
    await queue.push({ thread: thread.id, since, lane });
    await live.say("work", "");
  },
});

/** Tells the other stores about one thread, and answers what they know now. `old`: nothing happened, so no page needs to hear it. */
const tellOthers = operation({
  label: "relay.tellOthers",
  input: z.object({ id: z.string(), old: z.optional(z.boolean()) }),
  depends: {
    threads: threadsSlot.required,
    timers: timersSlot.required,
    list: listSlot.required,
    live: liveSlot.required,
    putInQueue,
    nextLook,
    rowOf,
    tellAll,
    tellFamily,
  },
  run: async (deps, { input: { id, old }, clock }) => {
    const { threads, timers, list, live, putInQueue, nextLook, rowOf, tellAll } = deps;
    const thread = await threads.load(id);
    if (!thread) return undefined;
    await deps.tellFamily.run({ input: { thread } });

    const input = { thread, now: clock.currentTimeMillis() };
    await list.put(rowOf.run({ input }));
    if (!old) {
      await tellAll.run({ input: { kind: "row", thread: id } });
      await live.say(ROWS, "");
    }
    await timers.set({ thread: id, at: nextLook.run({ input }) });
    await putInQueue.run({ input });
    return thread.rev;
  },
});

/** So many threads at once. */
const MOST = 100;
/** So many of them at the same time. */
const WIDE = 8;

/** The repair: when this server last looked for busy threads, and the ones that it still tells. */
const repair = resource({
  label: "relay.repair",
  factory: (): { at: number; all: number; left: string[] } => ({ at: 0, all: 0, left: [] }),
});

/** Looks which threads must be told again. Only one server does that. A step that nobody told is of
 * a server that died, or its server tells it at this moment. */
const findLost = operation({
  label: "relay.findLost",
  depends: { threads: threadsSlot.required, repair, news, isAlone },
  run: async ({ threads, repair, news, isAlone }, { clock }) => {
    const now = clock.currentTimeMillis();
    if (repair.left.length || now < repair.at + REPAIR) return;
    if (await isAlone.run({ input: { work: "repair" } })) {
      for (const { id } of await threads.outbox(MOST)) news.add(id);
      const all = now >= repair.all + REPAIR_ALL;
      repair.left = [...(await threads.busy(all ? "all" : "free"))];
      if (all) repair.all = now;
    }
    repair.at = now;
  },
});

const jobShape = z.object({ id: z.string(), why: z.enum(["step", "time", "lost"]) });

/** One thread: a step of it is new, its time came, or nobody knows if the others heard all. */
const tellOne = operation({
  label: "relay.tellOne",
  input: jobShape,
  depends: { change, tellOthers, threads: threadsSlot.required },
  run: async ({ change, tellOthers, threads }, { input: { id, why } }) => {
    if (why === "time") await change.run({ input: { id, input: { kind: "look" } } });
    const rev = await tellOthers.run({ input: { id, old: why === "lost" } });
    if (why === "step" && rev !== undefined) await threads.sent({ id, rev });
  },
});

/** Some threads at the same time: with many of them, one after the other takes too long. */
const tellMany = operation({
  label: "relay.tellMany",
  input: z.object({ ids: z.array(z.string()), why: jobShape.shape.why }),
  depends: { tellOne },
  run: async ({ tellOne }, { input: { ids, why } }) => {
    const left = [...ids];
    const work = async () => {
      for (let id = left.shift(); id !== undefined; id = left.shift()) {
        await tellOne.run({ input: { id, why } });
      }
    };
    await Promise.all(Array.from({ length: WIDE }, work));
  },
});

/** One round. It answers how long the next one can wait. */
export const relayRound = operation({
  label: "relay.round",
  depends: {
    timers: timersSlot.required,
    findLost,
    tellMany,
    repair,
    news,
  },
  run: async ({ timers, findLost, tellMany, repair, news }, { clock }) => {
    const due = await timers.due(clock.currentTimeMillis());
    await tellMany.run({ input: { ids: [...due], why: "time" } });
    await findLost.run();
    const ids = [...news];
    news.clear();
    await tellMany.run({ input: { ids, why: "step" } });

    await tellMany.run({ input: { ids: repair.left.splice(0, MOST), why: "lost" } });
    if (repair.left.length || news.size) return 0;

    const now = clock.currentTimeMillis();
    const next = Math.min(repair.at + REPAIR, (await timers.next()) ?? Infinity);
    return Math.max(0, next - now);
  },
});
