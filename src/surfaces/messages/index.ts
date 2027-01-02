import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { isAlone, serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { bookSlot, limitsSlot, liveSlot } from "@/stores/slots";
import { mailboxShape } from "@/surfaces/mailbox";
import { ROWS } from "@/thread/hint";

import { changeKept, readKept } from "./kept";
import {
  alarmsSlot,
  findNews,
  findSlot,
  type News,
  readSlot,
  recordsSlot,
  stateSlot,
} from "./news";
import { sendNote, url, wire } from "./send";

// Messages to your phone. A thread that needs you, or has no more work, tells you once: on the page
// when you are there, and on your phone when you are not.

/** You are on a page for this long after you last touched it. */
const HERE = 3 * 60_000;
/** A phone that did not get its message: try again after this. It is also the longest wait. */
const AGAIN = 30_000;

const REFUSED = "The maker of this phone did not take a message. Try it again later.";

/** Each page says here that you use it. */
const PAGES = "pages";

const DONE = { kind: "done" } as const;

/** The phones that are signed in. */
const phonesSlot = tag<Operation.Handle<Promise<readonly { id: string }[]>, void>>({
  label: "messages.phones",
});

/** The pages that somebody uses now. None after a stop: the next touch says it again. */
const pages = resource({
  label: "messages.pages",
  factory: () => new Map<string, { readonly thread?: string; readonly until: number }>(),
});

const ring = operation({
  label: "messages.ring",
  depends: { live: liveSlot.required },
  run: ({ live }) => live.say(ROWS, ""),
});

/** You are on this page, and look at this thread, or at the list. `gone`: you put it away. */
const here = operation({
  label: "messages.here",
  input: z.object({ page: z.string(), thread: z.optional(z.string()), gone: z.boolean() }),
  depends: { live: liveSlot.required, ring },
  run: async ({ live, ring }, { input: { page, thread, gone }, clock }) => {
    const until = gone ? 0 : clock.currentTimeMillis() + HERE;
    // The server that tells your phone can be another one.
    await live.say(PAGES, JSON.stringify({ page, thread, until }));
    await ring.run();
    return DONE;
  },
});

const pageShape = z.object({ page: z.string(), thread: z.optional(z.string()), until: z.number() });

/** Hears where you are, also from the other servers. */
const ear = resource({
  label: "messages.ear",
  depends: { live: liveSlot.required, pages },
  factory: ({ live, pages }, { defer }) => {
    defer(
      live.hear(PAGES, (word) => {
        if (!word) return;

        const { page, ...is } = pageShape.parse(JSON.parse(word));
        if (is.until) pages.set(page, is);
        else pages.delete(page);
      }),
    );
    return true;
  },
});

/** What a phone needs before it can get messages from us. */
const key = operation({
  label: "messages.key",
  input: z.object({}),
  depends: { changeKept },
  run: async ({ changeKept }) => (await changeKept.run({ input: {} })).key.open,
});

/** This phone wants messages. The first one comes at once, so you see that it works. */
const want = operation({
  label: "messages.want",
  input: z.object({ phone: z.string(), box: mailboxShape }),
  depends: { changeKept, sendNote },
  run: async ({ changeKept, sendNote }, { input: { phone, box }, clock }) => {
    const { key, boxes } = await changeKept.run({ input: {} });
    const had = boxes.find(({ endpoint }) => endpoint === box.endpoint);
    const mine = { ...box, phone, at: had?.at ?? clock.currentTimeMillis() };
    if (!had) {
      const note = {
        id: box.endpoint,
        title: "Turnyard",
        text: "It can reach you here now.",
      };
      const sent = await sendNote.run({ input: { box: mine, key, note } });
      if (sent !== "sent") return { kind: "no", why: REFUSED } as const;
    }

    await changeKept.run({
      input: {
        change: (kept) => ({
          ...kept,
          boxes: [...kept.boxes.filter(({ endpoint }) => endpoint !== box.endpoint), mine],
        }),
      },
    });
    return DONE;
  },
});

/** No more messages to this phone. */
const hush = operation({
  label: "messages.hush",
  input: z.object({ endpoint: z.string() }),
  depends: { readKept, changeKept },
  run: async ({ readKept, changeKept }, { input }) => {
    const kept = await readKept.run();
    if (!kept?.boxes.some(({ endpoint }) => endpoint === input.endpoint)) return DONE;

    await changeKept.run({
      input: {
        change: (all) => ({
          ...all,
          boxes: all.boxes.filter(({ endpoint }) => endpoint !== input.endpoint),
        }),
      },
    });
    return DONE;
  },
});

/** Where you are: you see this thread, you are on another page, or you are away. With no thread, you
 * see it only in the list. */
const whereYouAre = operation({
  label: "messages.whereYouAre",
  input: z.object({ thread: z.optional(z.string()) }),
  depends: { pages },
  run: ({ pages }, { input: { thread }, clock }) => {
    const now = clock.currentTimeMillis();
    const open = [...pages.values()].filter(({ until }) => until > now);

    // The list shows each thread.
    const sees = open.some((page) => page.thread === undefined || page.thread === thread);
    if (sees) return { kind: "sees" } as const;
    if (!open.length) return { kind: "away" } as const;
    return { kind: "near", wait: Math.max(...open.map(({ until }) => until)) - now } as const;
  },
});

/** Tells it to each phone. It answers if all is done. */
const tellPhones = operation({
  label: "messages.tellPhones",
  input: z.object({ news: z.custom<News>() }),
  depends: { readKept, sendNote, hush },
  run: async ({ readKept, sendNote, hush }, { input: { news } }) => {
    const kept = await readKept.run();
    if (!kept) return true;

    const { key, thread, path, n, at, title, text } = news;
    const note = { id: `${key} ${n}`, thread, path, title, text };
    const all = await Promise.all(
      kept.boxes
        .filter((box) => box.at < at)
        .map(async (box) => {
          const sent = await sendNote.run({ input: { box, key: kept.key, note } });

          if (sent === "gone") await hush.run({ input: { endpoint: box.endpoint } });
          return sent;
        }),
    );
    return !all.includes("later");
  },
});

/** One news. It answers how long to wait with it, or that you know it. */
const handle = operation({
  label: "messages.handle",
  input: z.object({ news: z.custom<News>() }),
  depends: { whereYouAre, tellPhones, changeKept },
  run: async ({ whereYouAre, tellPhones, changeKept }, { input: { news } }) => {
    const where = whereYouAre.run({ input: { thread: news.thread } });
    if (where.kind === "near") return where.wait;
    // A stop between the message and this note sends it twice. The phone shows the same one once.
    if (where.kind === "away" && !(await tellPhones.run({ input: { news } }))) return AGAIN;

    await changeKept.run({
      input: {
        change: (kept) => ({ ...kept, told: { ...kept.told, [news.key]: news.n } }),
      },
    });
    return AGAIN;
  },
});

/** One round. It answers how long the next one can wait. */
const round = operation({
  label: "messages.round",
  depends: { readKept, isAlone, hush, phones: phonesSlot.required, findNews, handle },
  run: async ({ readKept, isAlone, hush, phones, findNews, handle }) => {
    const kept = await readKept.run();
    if (!kept?.boxes.length) return AGAIN;
    if (!(await isAlone.run({ input: { work: "messages" } }))) return AGAIN;

    const known = new Set((await phones.run()).map(({ id }) => id));
    const boxes = kept.boxes.filter(({ phone }) => known.has(phone));
    // You signed these out.
    for (const { endpoint } of kept.boxes.filter((box) => !boxes.includes(box))) {
      await hush.run({ input: { endpoint } });
    }
    if (!boxes.length) return AGAIN;

    const since = Math.min(...boxes.map(({ at }) => at));
    let wait = AGAIN;
    for (const news of await findNews.run({ input: { told: kept.told, since } })) {
      wait = Math.min(wait, await handle.run({ input: { news } }));
    }
    return wait;
  },
});

export const messages = capsule({
  label: "messages",
  config: {
    book: bookSlot.required,
    url: url.required,
    wire: wire.required,
    find: findSlot.required,
    state: stateSlot.required,
    read: readSlot.required,
    live: liveSlot.required,
    phones: phonesSlot.required,
    /** What is wrong with Turnyard itself. */
    alarms: alarmsSlot.required,
    records: recordsSlot.required,
    limits: limitsSlot.required,
    /** The name of this server: only one of them tells your phone. */
    server: serverName.required,
  },
  exports: { key, want, hush, here },
  hooks: {
    async start({ next, load, run, settle, closing, log, defer }) {
      await next();
      await load(ear, { role: "worker", explain: "Hears where you are" });
      const tells = { role: "worker", explain: "Tells your phone" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;

      const telling = async () => {
        const bell = await run(openBell, { input: { topic: ROWS } }, rings);
        while (!closing.aborted) {
          const got = await settle(round, {}, tells);
          if (got.status !== "success") log.warn("messages: a round broke");
          await bell.wait(got.status === "success" ? got.value : AGAIN, closing);
        }
        bell.end();
      };
      const loop = telling();
      defer(async () => {
        await loop;
      });
    },
  },
});
