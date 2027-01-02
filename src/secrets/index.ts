import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Caller } from "@/host/wishes";
import { recordSlot, usedSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";
import type { Acted } from "@/thread/change";
import type { Effect } from "@/thread/shapes";

import { looksLike } from "./known";
import { type Out, sendOut, wireTag } from "./out";
import {
  type Asked,
  type Listed,
  type Mine,
  NEW,
  newShape,
  type Secret,
  secretShape,
  type Sent,
  USE,
  wishShape,
} from "./shapes";

// The secrets of all servers, in one closed paper. Only this file reads a real text, and the only way out
// for it is a request to one of its own addresses.

const PAPER = "secrets";

const paperShape = z.record(z.string(), secretShape);

type All = z.infer<typeof paperShape>;

/** The projects of `turnyard.json`. */
const projects = tag<readonly string[]>({ label: "secrets.projects" });

/** false: the book is not closed, so everybody who reads the database could read a secret. */
const isSealed = tag<boolean>({ label: "secrets.isSealed" });

const parsed = operation({
  label: "secrets.parsed",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): All =>
    text === undefined ? {} : paperShape.parse(JSON.parse(text)),
});

const all = operation({
  label: "secrets.all",
  depends: { book: bookSlot.required, parsed },
  run: async ({ book, parsed }) => parsed.run({ input: { text: await book.read(PAPER) } }),
});

/** What you have, without the texts. */
const list = operation({
  label: "secrets.list",
  depends: { all },
  run: async ({ all }): Promise<Listed[]> => {
    const secrets = Object.entries(await all.run());
    return secrets
      .map(([name, { hosts, projects, threads, by, at }]) => ({
        ...{ name, hosts, projects, threads, by, at },
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  },
});

export type Kept =
  | { readonly kind: "kept"; readonly isNew: boolean }
  | { readonly kind: "no"; readonly why: readonly string[] };

/** Why these words of a person cannot be a secret. None: they can. */
const faults = operation({
  label: "secrets.faults",
  input: z.object({ words: z.unknown() }),
  depends: { projects: projects.required, isSealed: isSealed.required },
  run: ({ projects, isSealed }, { input: { words } }): string[] => {
    if (!isSealed) return ["This server has no seal. Set TURNYARD_SEAL on each server first."];
    const got = newShape.safeParse(words);
    if (!got.success) return got.error.issues.map(({ message }) => message);
    return got.data.projects
      .filter((name) => !projects.includes(name))
      .map((name) => `There is no project "${name}" in turnyard.json.`);
  },
});

/** The secret as it is then. None: it has no text. */
const withNew = operation({
  label: "secrets.withNew",
  input: z.object({
    secret: newShape,
    old: z.optional(secretShape),
    fresh: z.string(),
    by: z.string(),
    at: z.number(),
  }),
  run: (_, { input: { secret, old, fresh, by, at } }): Secret | undefined => {
    const { text, hosts, projects } = secret;
    const value = text === undefined ? old?.value : ({ from: "turnyard", text } as const);
    const { standIn = fresh, threads = [] } = old ?? {};
    return value && { hosts, projects, standIn, value, threads, by, at };
  },
});

/** A person gives a new secret, or changes one. */
const save = operation({
  label: "secrets.save",
  input: z.object({ words: z.unknown(), by: z.string() }),
  depends: { faults, parsed, withNew, changePaper, record: recordSlot.required },
  run: async (deps, { input: { words, by }, clock, random }): Promise<Kept> => {
    const { faults, parsed, withNew, changePaper, record } = deps;
    const why = faults.run({ input: { words } });
    if (why.length) return { kind: "no", why };

    const secret = newShape.parse(words);
    const { name, hosts } = secret;
    const fresh = `standin-${name.toLowerCase().replaceAll("_", "-")}-${random.uuid().slice(0, 13)}`;
    const at = clock.currentTimeMillis();

    let isNew = false;
    let isMissing = false;
    const change = (paper?: string) => {
      const had = parsed.run({ input: { text: paper } });
      const old = Object.hasOwn(had, name) ? had[name] : undefined;
      const next = withNew.run({ input: { secret, old, fresh, by, at } });

      isNew = old === undefined;
      isMissing = next === undefined;
      return next ? JSON.stringify({ ...had, [name]: next }) : (paper ?? "{}");
    };

    await changePaper.run({ input: { name: PAPER, change } });
    if (isMissing) {
      return { kind: "no", why: [`There is no secret "${name}" yet. Write its text.`] };
    }

    const what = `secret ${name} ${isNew ? "added" : "changed"}: ${hosts.join(", ")}`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return { kind: "kept", isNew };
  },
});

const turnShape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("drop") }),
  /** Each yes is over. */
  z.object({ kind: z.literal("close") }),
  /** You said yes to this thread. */
  z.object({ kind: z.literal("open"), thread: z.string() }),
]);

/** The secret as it is then. None: it goes away. */
const turned = operation({
  label: "secrets.turned",
  input: z.object({ secret: secretShape, turn: turnShape }),
  run: (_, { input: { secret, turn } }): Secret | undefined => {
    switch (turn.kind) {
      case "drop":
        return undefined;
      case "close":
        return { ...secret, threads: [] };
      case "open":
        return { ...secret, threads: [...new Set([...secret.threads, turn.thread])] };
    }
  },
});

/** Changes one secret. false: it is not there. */
const changeOne = operation({
  label: "secrets.changeOne",
  input: z.object({ name: z.string(), turn: turnShape }),
  depends: { parsed, turned, changePaper },
  run: async ({ parsed, turned, changePaper }, { input: { name, turn } }) => {
    let isThere = false;
    const change = (text?: string) => {
      const had = parsed.run({ input: { text } });
      const one = Object.hasOwn(had, name) ? had[name] : undefined;
      isThere = one !== undefined;
      if (!one) return text ?? "{}";

      const { [name]: _old, ...rest } = had;
      const next = turned.run({ input: { secret: one, turn } });
      return JSON.stringify(next ? { ...had, [name]: next } : rest);
    };
    await changePaper.run({ input: { name: PAPER, change } });
    return isThere;
  },
});

/** A person deletes it. An agent that works now cannot use it from the next request on. */
const remove = operation({
  label: "secrets.remove",
  input: z.object({ name: z.string(), by: z.string() }),
  depends: { changeOne, record: recordSlot.required },
  run: async ({ changeOne, record }, { input: { name, by } }) => {
    const isThere = await changeOne.run({ input: { name, turn: { kind: "drop" } } });
    if (!isThere) return false;
    await record.run({ input: { fact: { kind: "rule", what: `secret ${name} deleted`, by } } });
    return true;
  },
});

/** A person takes each yes back. */
const close = operation({
  label: "secrets.close",
  input: z.object({ name: z.string(), by: z.string() }),
  depends: { changeOne, record: recordSlot.required },
  run: async ({ changeOne, record }, { input: { name, by } }) => {
    const isThere = await changeOne.run({ input: { name, turn: { kind: "close" } } });
    if (!isThere) return false;

    const what = `secret ${name}: each yes taken back`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return true;
  },
});

/** The secrets that a thread can use now, with their texts. Strangers can write in a thread and read its
 * answers: then its agent has none. */
const ofThread = operation({
  label: "secrets.ofThread",
  input: z.object({ who: z.custom<Caller>() }),
  depends: { all },
  run: async ({ all }, { input: { who } }) => {
    const { id, project, outside = false, role } = who;
    const right = role?.secrets;
    if (!right || outside) return [];

    const { use, approval } = right;
    return Object.entries(await all.run())
      .filter(([name]) => use.includes("any") || use.includes(name))
      .filter(([, secret]) => secret.projects.includes(project))
      .map(([name, secret]) => ({
        ...secret,
        name,
        isOpen: approval === "none" || secret.threads.includes(id),
      }));
  },
});

/** The same for its machine and its agent: only the stand-ins. */
const mine = operation({
  label: "secrets.mineOf",
  input: z.object({ who: z.custom<Caller>() }),
  depends: { ofThread },
  run: async ({ ofThread }, { input }): Promise<Mine[]> =>
    (await ofThread.run({ input })).map(({ name, hosts, standIn, isOpen }) => ({
      ...{ name, hosts, standIn, isOpen },
    })),
});

/** A request of an agent goes out, with the real texts in it. */
const send = operation({
  label: "secrets.sendOne",
  input: z.custom<Asked>(),
  depends: { ofThread, sendOut, used: usedSlot.required },
  run: async ({ ofThread, sendOut, used }, { input }): Promise<Sent> => {
    const { who, host } = input;
    const here = (await ofThread.run({ input: { who } })).filter(({ hosts }) =>
      hosts.includes(host),
    );

    const known = here.map(({ name, standIn, value: { text }, isOpen }) => ({
      ...{ name, standIn, real: text, isOpen },
    }));

    const out: Out = await sendOut.run({ input: { ...input, known } });
    if (out.kind === "closed") {
      const { name } = out;
      return { kind: "ask", name, hosts: here.find((one) => one.name === name)?.hosts ?? [] };
    }

    for (const name of out.names) {
      used.run({ input: { what: `secret ${name} for ${host}`, by: who.id } });
    }
    return { kind: "got", got: out.got };
  },
});

/** You said yes. It can come twice, and counts once. */
const act = operation({
  label: "secrets.act",
  input: z.custom<Effect>(),
  depends: { changeOne, all },
  run: async (
    { changeOne, all },
    { input: { name: call, input: name, data = "" } },
  ): Promise<Acted | undefined> => {
    if (call !== USE && call !== NEW) return undefined;

    const { project, thread } = wishShape.parse(JSON.parse(data));
    const secrets = await all.run();
    const one = Object.hasOwn(secrets, name) ? secrets[name] : undefined;
    if (!one?.projects.includes(project)) {
      return { end: "failed", text: `The secret ${name} is not there for this project.` };
    }

    await changeOne.run({ input: { name, turn: { kind: "open", thread } } });
    const text = `You may use ${name} in this thread now, for ${one.hosts.join(", ")}. Its stand-in is ${one.standIn}. A program that you start later has it as $${name}. Send your request again.`;
    return { end: "done", text };
  },
});

/** Why these words must not go into a thread. None: they can. */
const guard = operation({
  label: "secrets.guard",
  input: z.object({ text: z.string() }),
  depends: { all, looksLike },
  run: async ({ all, looksLike }, { input: { text } }) => {
    const secrets = Object.entries(await all.run());
    const own = secrets.find(([, { value }]) => text.includes(value.text))?.[0];
    const what =
      own === undefined ? looksLike.run({ input: { text } }) : `the text of your secret ${own}`;
    if (what === undefined) return undefined;
    return `This has ${what} in it. It stays in the thread, and the agent and the model read it. So it was not sent.`;
  },
});

export const secrets = capsule({
  label: "secrets",
  config: {
    book: bookSlot.required,
    record: recordSlot.required,
    used: usedSlot.required,
    projects: projects.required,
    isSealed: isSealed.required,
    wire: wireTag.required,
  },
  exports: { list, save, remove, close, mine, send, act, guard },
});
