import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { mailboxShape } from "@/surfaces/mailbox";

import { api, type Said } from "./contract";

// Messages to this phone: turn them on and off, and say to the server when you are here.

/** The parts of a browser that we use. A browser without one of them cannot get messages. */
type Mail = {
  readonly endpoint: string;
  readonly toJSON: () => unknown;
  readonly unsubscribe: () => Promise<boolean>;
};

type Worker = {
  readonly pushManager: {
    readonly getSubscription: () => Promise<Mail | null>;
    readonly subscribe: (how: {
      userVisibleOnly: boolean;
      applicationServerKey: string;
    }) => Promise<Mail>;
  };
  readonly getNotifications: (which: {
    tag: string;
  }) => Promise<readonly { readonly close: () => void }[]>;
};

type Phone = {
  readonly workers?:
    | { readonly register: (path: string) => Promise<unknown>; readonly ready: Promise<Worker> }
    | undefined;
  readonly notes?:
    | { readonly permission: string; readonly requestPermission: () => Promise<string> }
    | undefined;
};

const phone = tag<Phone>({ label: "told.phone" });

/** Where the script is that shows a message while the page is closed. */
const SCRIPT = "/sw.js";
/** Say at most this often that you are here. */
const OFTEN = 30_000;

/** `cannot`: this browser has no messages. `blocked`: you said no to them before. */
const state = data<"cannot" | "off" | "on" | "blocked">({ label: "told.state", initial: "cannot" });

type Here = { readonly page: string; readonly at: number; readonly thread?: string | undefined };

/** What the server knows about this page. */
const last = resource({
  label: "told.last",
  factory: (_, { random }): { said: Here } => ({ said: { page: random.uuid(), at: 0 } }),
});

const worker = operation({
  label: "told.worker",
  depends: { phone: phone.required },
  run: async ({ phone }) => {
    if (!phone.workers || !phone.notes) return undefined;
    await phone.workers.register(SCRIPT);
    return phone.workers.ready;
  },
});

/** Gives the address of this phone to the server. */
const give = operation({
  label: "told.give",
  input: z.object({ mail: z.custom<Mail>() }),
  depends: { want: api["phone.want"] },
  run: ({ want }, { input: { mail } }) => want.run({ input: mailboxShape.parse(mail.toJSON()) }),
});

/** Looks what this browser can do. With messages on, the server gets the address again. */
const look = operation({
  label: "told.look",
  depends: { phone: phone.required, worker, state: state.controller, give },
  run: async ({ phone, worker, state, give }) => {
    const mail = await (await worker.run())?.pushManager.getSubscription();
    if (mail === undefined) return state.set("cannot");
    if (phone.notes?.permission === "denied") return state.set("blocked");
    state.set(mail ? "on" : "off");
    if (mail) await give.run({ input: { mail } });
  },
});

/** Messages to this phone, from now on. The browser asks you first. */
const turnOn = operation({
  label: "told.turnOn",
  depends: { phone: phone.required, worker, state: state.controller, key: api["phone.key"], give },
  run: async ({ phone, worker, state, key, give }): Promise<Said> => {
    // A browser asks only right after a tap, so this is first.
    const may = await phone.notes?.requestPermission();
    if (may === "denied") state.set("blocked");
    const mine = may === "granted" ? await worker.run() : undefined;
    if (!mine) return { kind: "no", why: "This browser did not allow messages." };

    // An old address can be from another key of this server.
    await (await mine.pushManager.getSubscription())?.unsubscribe();
    const applicationServerKey = await key.run({ input: {} });
    const mail = await mine.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    const got = await give.run({ input: { mail } });
    if (got.kind === "done") state.set("on");
    else await mail.unsubscribe();
    return got;
  },
});

const turnOff = operation({
  label: "told.turnOff",
  depends: { worker, state: state.controller, hush: api["phone.hush"] },
  run: async ({ worker, state, hush }) => {
    const mail = await (await worker.run())?.pushManager.getSubscription();
    await mail?.unsubscribe();
    state.set("off");
    if (mail) await hush.run({ input: { endpoint: mail.endpoint } });
  },
});

/** You touched this page. */
const here = operation({
  label: "told.here",
  depends: { last, call: api["phone.here"] },
  run: async ({ last, call }, { clock }) => {
    const { page, at, thread } = last.said;
    const now = clock.currentTimeMillis();
    if (now < at + OFTEN) return;

    last.said = { page, at: now, thread };
    await call.run({ input: { page, thread, gone: false } });
  },
});

/** You put this page away. */
const away = operation({
  label: "told.away",
  depends: { last, call: api["phone.here"] },
  run: async ({ last, call }) => {
    last.said = { ...last.said, at: 0 };
    await call.run({ input: { page: last.said.page, gone: true } });
  },
});

/** You opened this thread, so its message on the phone can go. */
const sweep = operation({
  label: "told.sweep",
  input: z.object({ thread: z.string() }),
  depends: { state, worker },
  run: async ({ state, worker }, { input: { thread } }) => {
    if (state !== "on") return;
    const notes = (await (await worker.run())?.getNotifications({ tag: thread })) ?? [];
    for (const note of notes) note.close();
  },
});

/** You came to this thread, or to the list. */
const arrive = operation({
  label: "told.arrive",
  input: z.object({ thread: z.optional(z.string()) }),
  depends: { last, here, sweep },
  run: async ({ last, here, sweep }, { input: { thread } }) => {
    last.said = { page: last.said.page, at: 0, thread };
    await here.run();
    if (thread) await sweep.run({ input: { thread } });
  },
});

export const told = capsule({
  label: "told",
  config: { phone: phone.required },
  exports: { state, look, turnOn, turnOff, here, away, arrive },
});
