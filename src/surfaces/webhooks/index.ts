import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { isAlone, serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { bookSlot, limitsSlot, liveSlot, type Row } from "@/stores/slots";
import { ROWS } from "@/thread/hint";
import type { Line, Thread } from "@/thread/shapes";

import { changeHooks, type Hook, readHooks, wantShape } from "./kept";
import { callHook, eventOf, wire } from "./send";

// A program follows a thread: we call its address when a question waits, or when a task is over. Each
// call comes at least once, and in the order of the lines.

type Op<T, I> = Operation.Handle<T, I>;

/** The addresses that we may call, such as "https://ci.example.com". A program cannot name others,
 * because this server can reach places that it cannot. */
const places = tag<readonly string[]>({ label: "webhooks.places" });

const findSlot = tag<Op<Promise<readonly Row[]>, { project?: string | undefined }>>({
  label: "webhooks.find",
});

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({
  label: "webhooks.state",
});

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "webhooks.read" });

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The next tries after a call that failed. Three days in all, as Standard Webhooks says. */
const TRIES = [
  5 * SECOND,
  5 * MINUTE,
  30 * MINUTE,
  2 * HOUR,
  5 * HOUR,
  10 * HOUR,
  14 * HOUR,
  20 * HOUR,
  24 * HOUR,
];

const DAY = 24 * HOUR;
/** The longest wait of the loop. */
const AGAIN = 30 * SECOND;
/** One thread has no more than these. */
const MOST = 10;
/** We read so many lines at once. */
const LINES = 200;

/** A hook without its secret. */
export type Followed = Omit<Hook, "secret">;

type Added = { kind: "added"; id: string; secret: string } | { kind: "no"; why: string };

/** Only now the program sees the secret. */
const add = operation({
  label: "webhooks.add",
  input: z.object({
    thread: z.string(),
    url: z.string(),
    want: z.array(wantShape),
    /** It hears what comes after this line. None: after the newest one. */
    after: z.optional(z.number()),
    by: z.string(),
  }),
  depends: {
    places: places.required,
    state: stateSlot.required,
    live: liveSlot.required,
    readHooks,
    changeHooks,
    record: recordSlot.required,
  },
  run: async (deps, { input, random }): Promise<Added> => {
    const { places, state, live, readHooks, changeHooks, record } = deps;
    const { thread: id, url, want, after, by } = input;
    const origin = URL.canParse(url) ? new URL(url).origin : undefined;
    if (origin === undefined || !places.includes(origin)) {
      return { kind: "no", why: `Name ${origin ?? "it"} in "webhooks" of turnyard.json first.` };
    }

    const thread = await state.run({ input: { thread: id } });
    if (!thread) return { kind: "no", why: `There is no "${id}".` };
    const had = (await readHooks.run()).filter((hook) => hook.thread === id);
    if (had.length >= MOST) return { kind: "no", why: `A thread has at most ${MOST} webhooks.` };

    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const secret = `whsec_${Buffer.from(bytes).toString("base64")}`;
    const told = after ?? thread.last;
    const hook: Hook = { id: random.uuid(), thread: id, url, want, by, secret, told };
    await changeHooks.run({ input: { change: (hooks) => [...hooks, hook] } });
    await live.say(ROWS, "");
    const fact = { kind: "rule", what: `A webhook to ${origin} started`, by, thread: id } as const;
    await record.run({ input: { fact } });
    return { kind: "added", id: hook.id, secret };
  },
});

const list = operation({
  label: "webhooks.list",
  input: z.object({ thread: z.string() }),
  depends: { readHooks },
  run: async ({ readHooks }, { input: { thread } }): Promise<readonly Followed[]> =>
    (await readHooks.run())
      .filter((hook) => hook.thread === thread)
      .map(({ secret: _, ...hook }) => hook),
});

const remove = operation({
  label: "webhooks.remove",
  input: z.object({ thread: z.string(), id: z.string() }),
  depends: { readHooks, changeHooks, record: recordSlot.required },
  run: async ({ readHooks, changeHooks, record }, { input: { thread, id } }) => {
    const fits = (hook: Hook) => hook.id === id && hook.thread === thread;
    const had = (await readHooks.run()).find(fits);
    if (!had) return false;

    await changeHooks.run({ input: { change: (hooks) => hooks.filter((hook) => !fits(hook)) } });
    const what = `A webhook to ${new URL(had.url).origin} ended`;
    await record.run({ input: { fact: { kind: "rule", what, thread } } });
    return true;
  },
});

/** The newest step of a thread that each hook knows. So we do not read the thread again for nothing. */
const looked = resource({ label: "webhooks.looked", factory: () => new Map<string, number>() });

/** Notes what happened with a hook. Somebody can have removed it. */
const note = operation({
  label: "webhooks.note",
  input: z.custom<Hook>(),
  depends: { changeHooks },
  run: async ({ changeHooks }, { input }) => {
    await changeHooks.run({
      input: { change: (hooks) => hooks.map((hook) => (hook.id === input.id ? input : hook)) },
    });
  },
});

/** When we try again after a call that failed. None: never. */
const nextTry = operation({
  label: "webhooks.nextTry",
  input: z.object({ times: z.number(), after: z.number() }),
  run: (_, { input: { times, after }, clock, random }) => {
    const wait = TRIES[times - 1];
    if (wait === undefined) return undefined;
    // Not all of them at the same moment.
    const own = wait * (1 + random.next() / 10);
    return clock.currentTimeMillis() + Math.min(DAY, Math.max(own, after));
  },
});

/** The hook after one more call that failed. */
const failedOnce = operation({
  label: "webhooks.failedOnce",
  input: z.object({ hook: z.custom<Hook>(), after: z.number() }),
  depends: { nextTry },
  run: ({ nextTry }, { input: { hook, after }, log }): Hook => {
    const times = (hook.failed?.times ?? 0) + 1;
    const next = nextTry.run({ input: { times, after } });
    if (next !== undefined) return { ...hook, failed: { times, next } };

    log.warn("webhooks: a program did not answer for three days");
    return { ...hook, off: true };
  },
});

/** One line to one hook. It answers the hook as it is after that. None: it wants no more. */
const tell = operation({
  label: "webhooks.tell",
  input: z.object({ hook: z.custom<Hook>(), line: z.custom<Line>() }),
  depends: { eventOf, callHook, failedOnce, changeHooks, note },
  run: async (deps, { input: { hook, line }, signal }): Promise<Hook | undefined> => {
    const { eventOf, callHook, failedOnce, changeHooks, note } = deps;
    const event = eventOf.run({ input: { thread: hook.thread, line } });
    if (!event || !hook.want.includes(event.want)) return { ...hook, told: line.n };

    const { type, data } = event;
    const said = { type, timestamp: new Date(line.at).toISOString(), data };
    const got = await callHook.run({ input: { hook, line, event: said }, signal });
    if (got.kind === "gone") {
      await changeHooks.run({
        input: { change: (hooks) => hooks.filter(({ id }) => id !== hook.id) },
      });
      return undefined;
    }

    const { failed: _, ...fine } = hook;
    const now =
      got.kind === "sent"
        ? { ...fine, told: line.n }
        : failedOnce.run({ input: { hook, after: got.after } });
    await note.run({ input: now });
    return now;
  },
});

/** All that is new for one hook. */
const tellAll = operation({
  label: "webhooks.tellHook",
  input: z.object({ hook: z.custom<Hook>(), rev: z.number() }),
  depends: { read: readSlot.required, tell, note, looked },
  run: async ({ read, tell, note, looked }, { input: { hook, rev }, signal }) => {
    let now = hook;
    for (;;) {
      const lines = await read.run({
        input: { thread: hook.thread, after: now.told, most: LINES },
      });
      for (const line of lines) {
        const then = await tell.run({ input: { hook: now, line }, signal });
        // It waits for its next try, or it ended.
        if (!then || then.told < line.n) return;
        now = then;
      }
      if (lines.length < LINES) break;
    }
    if (now.told > hook.told) await note.run({ input: now });
    looked.set(hook.id, rev);
  },
});

/** The webhooks of a deleted thread end. */
const dropGone = operation({
  label: "webhooks.dropGone",
  input: z.object({ threads: z.array(z.string()) }),
  depends: { state: stateSlot.required, changeHooks },
  run: async ({ state, changeHooks }, { input: { threads } }) => {
    for (const thread of new Set(threads)) {
      // A new thread can be missing in the list for a moment.
      if (await state.run({ input: { thread } })) continue;
      const change = (hooks: readonly Hook[]) => hooks.filter((hook) => hook.thread !== thread);
      await changeHooks.run({ input: { change } });
    }
  },
});

/** One round. It answers how long the next one can wait. */
const round = operation({
  label: "webhooks.round",
  depends: { readHooks, isAlone, find: findSlot.required, looked, tellAll, dropGone },
  run: async ({ readHooks, isAlone, find, looked, tellAll, dropGone }, { clock, signal }) => {
    const hooks = (await readHooks.run()).filter(({ off }) => !off);
    if (!hooks.length || !(await isAlone.run({ input: { work: "webhooks" } }))) return AGAIN;

    const revs = new Map((await find.run({ input: {} })).map(({ id, rev }) => [id, rev]));
    const threads = hooks.map(({ thread }) => thread).filter((thread) => !revs.has(thread));
    await dropGone.run({ input: { threads } });
    const now = clock.currentTimeMillis();
    await Promise.all(
      hooks.map(async (hook) => {
        const rev = revs.get(hook.thread) ?? 0;
        const due = (hook.failed?.next ?? 0) <= now && rev > (looked.get(hook.id) ?? -1);
        if (due) await tellAll.run({ input: { hook, rev }, signal });
      }),
    );
    const waits = (await readHooks.run()).flatMap(({ failed, off }) =>
      failed && !off ? [failed.next - clock.currentTimeMillis()] : [],
    );
    return Math.max(0, Math.min(AGAIN, ...waits));
  },
});

export const webhooks = capsule({
  label: "webhooks",
  config: {
    book: bookSlot.required,
    places: places.required,
    wire: wire.required,
    find: findSlot.required,
    state: stateSlot.required,
    read: readSlot.required,
    live: liveSlot.required,
    limits: limitsSlot.required,
    /** The name of this server: only one of them calls. */
    server: serverName.required,
    record: recordSlot.required,
  },
  exports: { add, list, remove },
  hooks: {
    async start({ next, run, settle, closing, log, defer }) {
      await next();
      const works = { role: "worker", explain: "Calls the programs that follow" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;

      const calling = async () => {
        const bell = await run(openBell, { input: { topic: ROWS } }, rings);
        while (!closing.aborted) {
          const got = await settle(round, { signal: closing }, works);
          const fine = got.status === "success";
          if (!fine && !closing.aborted) log.warn("webhooks: a round broke");
          await bell.wait(fine ? got.value : AGAIN, closing);
        }
        bell.end();
      };
      const loop = calling();
      defer(async () => {
        await loop;
      });
    },
  },
});
