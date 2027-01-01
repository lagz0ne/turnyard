import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { listSlot, liveSlot, queueSlot, threadsSlot, timersSlot } from "@/stores/slots";

import { change } from "./change";
import { ROWS, tellAll } from "./hint";
import { laneOf } from "./hosts";
import { REPAIR } from "./numbers";
import { tellFamily } from "./tell-family";
import { nextLook, rowOf, wantsHost } from "./view";

// From the threads to the queue, the timers and the list. It reads the thread as it is now, so an
// old word, or the same one twice, changes nothing.

/** Tells the other stores about one thread. */
const tellOthers = operation({
  label: "relay.tellOthers",
  input: z.object({ id: z.string() }),
  depends: {
    threads: threadsSlot.required,
    queue: queueSlot.required,
    timers: timersSlot.required,
    list: listSlot.required,
    live: liveSlot.required,
    wantsHost,
    laneOf,
    nextLook,
    rowOf,
    tellAll,
    tellFamily,
  },
  run: async (deps, { input: { id }, clock }) => {
    const { threads, queue, timers, list, live, wantsHost, nextLook, rowOf, tellAll } = deps;
    const thread = await threads.load(id);
    if (!thread) return;
    await deps.tellFamily.run({ input: { thread } });

    const input = { thread, now: clock.currentTimeMillis() };
    await list.put(rowOf.run({ input }));
    await tellAll.run({ input: { kind: "row", thread: id } });
    await live.say(ROWS, "");
    await timers.set({ thread: id, at: nextLook.run({ input }) });
    const lane = deps.laneOf.run({ input: { thread } });
    if (lane === undefined || !wantsHost.run({ input })) return;

    const since = (thread.turn?.task ?? thread.waiting[0])?.at ?? input.now;
    await queue.push({ thread: id, since, lane });
    await live.say("work", "");
  },
});

/** When this server last put each busy thread in the outbox again. */
const repaired = resource({ label: "relay.repaired", factory: () => ({ at: 0 }) });

/** One round. It answers how long the next one can wait. */
export const relayRound = operation({
  label: "relay.round",
  depends: {
    threads: threadsSlot.required,
    timers: timersSlot.required,
    tellOthers,
    change,
    repaired,
  },
  run: async ({ threads, timers, tellOthers, change, repaired }, { clock }) => {
    if (clock.currentTimeMillis() >= repaired.at + REPAIR) {
      await threads.again();
      repaired.at = clock.currentTimeMillis();
    }

    for (const id of await timers.due(clock.currentTimeMillis())) {
      await change.run({ input: { id, input: { kind: "look" } } });
      await tellOthers.run({ input: { id } });
    }
    for (const post of await threads.outbox(100)) {
      await tellOthers.run({ input: { id: post.id } });
      await threads.sent(post);
    }

    const now = clock.currentTimeMillis();
    const next = Math.min(repaired.at + REPAIR, (await timers.next()) ?? Infinity);
    return Math.max(0, next - now);
  },
});
