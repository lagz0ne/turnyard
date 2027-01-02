import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";
import { tellAll } from "@/thread/hint";

import { load } from "./load";
import { followed } from "./papers";
import {
  ARCHIVE,
  type Bank,
  type Follow,
  type MemoryShown,
  movesShape,
  type Plan,
  type Recall,
  type Recalled,
  recallShape,
  type Rights,
} from "./shapes";
import { msOf } from "./time";

// What agents keep for later ones, in the banks that their preset names. There is one paper for each
// project, and a memory in it never changes. What counts now is a look at all of them, and the time.

const memoryShape = z.object({
  id: z.int(),
  bank: z.string(),
  /** Its role, in a bank that each role has for itself. */
  role: z.optional(z.string()),
  /** Its bank belongs to its thread alone. */
  own: z.optional(z.boolean()),
  text: z.string(),
  at: z.number(),
  /** The line that it comes from. */
  thread: z.string(),
  line: z.int(),
  /** How many times the project moved before. */
  epoch: z.int(),
  supersedes: z.array(z.int()),
  key: z.string(),
  /** A person deleted its words. Its number stays. */
  forgotten: z.optional(z.boolean()),
});

type Memory = z.infer<typeof memoryShape>;

const paperShape = z.array(memoryShape);

/** So many characters of an answer. */
const LONG = 20_000;

const allIn = operation({
  label: "memory.allIn",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): readonly Memory[] =>
    text === undefined ? [] : paperShape.parse(JSON.parse(text)),
});

const nameOf = operation({
  label: "memory.nameOf",
  input: z.object({ project: z.string() }),
  run: (_, { input: { project } }) => `memory ${project}`,
});

/** Where a memory is now, after each move of its project. */
const placeOf = operation({
  label: "memory.placeOf",
  input: z.object({ memory: z.custom<Memory>(), follow: z.custom<Follow>() }),
  run: (_, { input: { memory, follow } }) => {
    const { bank, role, own, thread, epoch } = memory;
    if (own) return `${bank}@${thread}`;

    const { moves = {}, epoch: now = 0 } = follow;
    let place = role === undefined ? bank : `${bank}/${role}`;
    for (let at = epoch; at < now; at += 1) {
      place = new Map(Object.entries(moves[at] ?? {})).get(place) ?? place;
    }
    return place;
  },
});

/** All places of a preset for memories, each with its bank. A thread has its own ones beside them. */
export const placesIn = operation({
  label: "memory.placesIn",
  input: z.custom<Follow>(),
  depends: { load },
  run: async ({ load }, { input }): Promise<ReadonlyMap<string, Bank>> => {
    const { memory = {}, roles } = await load.run({ input });
    const all = Object.entries(memory).flatMap(([bank, rule]): [string, Bank][] => {
      if (rule.scope === "project") return [[bank, rule]];
      if (rule.scope === "thread") return [[`${bank}@`, rule]];
      return Object.entries(roles)
        .filter(([, role]) => role.memory && Object.hasOwn(role.memory, bank))
        .map(([role]) => [`${bank}/${role}`, rule]);
    });
    return new Map(all);
  },
});

type Seen = { readonly memory: Memory; readonly shown: MemoryShown };

/** All memories of a project, and which ones count now. */
const look = operation({
  label: "memory.look",
  input: z.object({
    all: z.custom<readonly Memory[]>(),
    follow: z.custom<Follow>(),
    places: z.custom<ReadonlyMap<string, Bank>>(),
  }),
  depends: { placeOf, msOf },
  run: ({ placeOf, msOf }, { input: { all, follow, places }, clock }): readonly Seen[] => {
    const old = new Set(all.flatMap((memory) => memory.supersedes));
    const now = clock.currentTimeMillis();

    const stateOf = (memory: Memory, place: string): MemoryShown["state"] => {
      const ended = memory.epoch < (follow.epoch ?? 0);
      const own = ended ? undefined : places.get(`${memory.bank}@`);
      const bank = memory.own ? own : places.get(place);

      if (memory.forgotten) return "forgotten";
      if (!bank) return "archived";
      if (old.has(memory.id)) return "superseded";
      return now - memory.at < msOf.run({ input: bank.ttl }) ? "active" : "expired";
    };
    return all.map((memory) => {
      const { id, text, at, thread, line } = memory;
      const place = placeOf.run({ input: { memory, follow } });
      return {
        memory,
        shown: { id, place, text, at, thread, line, state: stateOf(memory, place) },
      };
    });
  },
});

/** What is there now, for a person and for a migration. */
export const memoriesOf = operation({
  label: "memory.memoriesOf",
  input: z.object({ project: z.string() }),
  depends: { book: bookSlot.required, nameOf, allIn, followed, placesIn, look },
  run: async (deps, { input: { project } }): Promise<readonly MemoryShown[]> => {
    const { book, nameOf, allIn, followed, placesIn, look } = deps;
    const follow = await followed.run({ input: { project } });
    if (!follow) return [];

    const text = await book.read(nameOf.run({ input: { project } }));
    const all = allIn.run({ input: { text } });
    const places = await placesIn.run({ input: follow });
    return look.run({ input: { all, follow, places } }).map(({ shown }) => shown);
  },
});

const notes = {
  active: "",
  expired: " · expired",
  superseded: " · superseded",
  archived: " · archived",
  forgotten: " · forgotten",
};

/** One memory for an agent. Its own lines move in, so they look like no other one. */
const lineOf = operation({
  label: "memory.lineOf",
  input: z.custom<MemoryShown>(),
  run: (_, { input: { id, place, text, at, thread, state } }) => {
    const day = new Date(at).toISOString().slice(0, 10);
    // In its own bank, a thread is the last word of the line already.
    const [bank] = place.split("@");
    return `${id} · ${bank} · ${day} · ${thread}${notes[state]}\n  ${text.replaceAll("\n", "\n  ")}`;
  },
});

type Asker = { readonly project: string; readonly thread: string; readonly role: Rights };

/** The places that an agent has, and what it may do there. */
const ownOf = operation({
  label: "memory.ownOf",
  input: z.object({ role: z.custom<Rights>(), thread: z.string() }),
  run: (_, { input: { role, thread } }) => {
    const { name, memory = {} } = role;
    const all = Object.entries(memory).map(([bank, rule]) => {
      const place = { project: bank, role: `${bank}/${name}`, thread: `${bank}@${thread}` };
      return [place[rule.scope], rule] as const;
    });
    return new Map(all);
  },
});

/** What an agent reads before its first task. */
const startWords = operation({
  label: "memory.startWords",
  input: z.custom<Asker>(),
  depends: { memoriesOf, ownOf, lineOf },
  run: async ({ memoriesOf, ownOf, lineOf }, { input }): Promise<Recalled> => {
    const { project } = input;
    const own = ownOf.run({ input });
    const all = await memoriesOf.run({ input: { project } });
    const lines = all
      .filter(({ state, place }) => state === "active" && own.get(place)?.autoRecall)
      .map((input) => lineOf.run({ input }));
    return { text: lines.join("\n"), good: true };
  },
});

/** What an agent finds with the tool `recall`. Each of its words must be there. */
const find = operation({
  label: "memory.find",
  input: z.object({ asker: z.custom<Asker>(), words: z.string() }),
  depends: { memoriesOf, ownOf, lineOf },
  run: async (deps, { input: { asker, words } }): Promise<Recalled> => {
    const { memoriesOf, ownOf, lineOf } = deps;
    const own = ownOf.run({ input: asker });
    const all = await memoriesOf.run({ input: { project: asker.project } });
    const each = words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all
      .filter(({ state, place }) => state !== "forgotten" && own.has(place))
      .filter(({ text }) => each.every((word) => text.toLowerCase().includes(word)))
      .toSorted(
        (a, b) => Number(b.state === "active") - Number(a.state === "active") || b.id - a.id,
      );

    let left = LONG;
    const lines = found
      .map((input) => lineOf.run({ input }))
      .filter((line) => (left -= line.length + 1) >= 0);
    const more = found.length - lines.length;
    if (more) lines.push(`${more} more. Use more words.`);
    return { text: lines.join("\n") || "There is no such memory.", good: true };
  },
});

type Say = Extract<Recall, { kind: "remember" }>;

/** Why this cannot be a memory. */
const wrongIn = operation({
  label: "memory.wrongIn",
  input: z.object({
    say: z.custom<Say>(),
    asker: z.custom<Asker>(),
    seen: z.custom<readonly Seen[]>(),
  }),
  depends: { ownOf },
  run: ({ ownOf }, { input: { say, asker, seen } }) => {
    const { bank, text, supersedes } = say;
    const own = ownOf.run({ input: asker });
    const names = [bank, `${bank}/${asker.role.name}`, `${bank}@${asker.thread}`];
    const place = names.find((name) => own.has(name)) ?? bank;
    const rule = own.get(place);
    if (rule?.may !== "write") return `Your role may not write to the bank "${bank}".`;

    const active = seen.map(({ shown }) => shown).filter(({ state }) => state === "active");
    const lost = supersedes.find((old) => {
      const had = active.find(({ id }) => id === old);
      return !had || own.get(had.place)?.may !== "write";
    });
    if (lost !== undefined) return `There is no memory ${lost} that you can supersede.`;

    const size = active
      .filter((one) => one.place === place && !supersedes.includes(one.id))
      .reduce((sum, one) => sum + one.text.length, text.length);
    return size > rule.limit
      ? `The bank "${bank}" has room for ${rule.limit} characters, and this makes ${size}. Consolidate first: write one short memory that supersedes some old ones.`
      : undefined;
  },
});

type Added = { readonly answer: Recalled; readonly one?: Memory };

const writing = z.object({ asker: z.custom<Asker>(), line: z.int(), say: z.custom<Say>() });

/** The words of an agent as a memory with this number. */
const made = operation({
  label: "memory.made",
  input: z.extend(writing, { id: z.int() }),
  run: (_, { input: { asker, line, say, id }, clock }): Memory => {
    const { name, memory = {}, epoch = 0 } = asker.role;
    const { kind: _kind, ...words } = say;
    const scope = memory[say.bank]?.scope ?? "project";
    const owner = { project: {}, role: { role: name }, thread: { own: true } }[scope];

    const at = clock.currentTimeMillis();
    return { ...words, ...owner, id, at, thread: asker.thread, line, epoch };
  },
});

/** The next memory. Or why there is none: its words are there already, or it cannot be. */
const nextOf = operation({
  label: "memory.nextOf",
  input: z.extend(writing, {
    all: z.custom<readonly Memory[]>(),
    seen: z.custom<readonly Seen[]>(),
  }),
  depends: { wrongIn, made },
  run: ({ wrongIn, made }, { input: { all, seen, ...writing } }): Added => {
    const { say, asker } = writing;
    const same = all.find((one) => one.key === say.key);
    const why = same ? undefined : wrongIn.run({ input: { say, asker, seen } });
    if (why !== undefined) return { answer: { text: why, good: false } };

    const id = same?.id ?? all.length + 1;
    const answer = { text: `It is memory ${id} of "${say.bank}".`, good: true };
    return same ? { answer } : { answer, one: made.run({ input: { ...writing, id } }) };
  },
});

/** Adds a memory. When another one is added at the same time, it looks again. */
const remember = operation({
  label: "memory.remember",
  input: writing,
  depends: { followed, placesIn, nameOf, allIn, look, nextOf, changePaper, tellAll },
  run: async (deps, { input }): Promise<Recalled> => {
    const { followed, placesIn, nameOf, allIn, look, nextOf, changePaper, tellAll } = deps;
    const { project, role } = input.asker;
    const follow = (await followed.run({ input: { project } })) ?? role;
    const places = await placesIn.run({ input: follow });
    let answer: Recalled = { text: "", good: false };

    const change = (text: string | undefined) => {
      const all = allIn.run({ input: { text } });
      const seen = look.run({ input: { all, follow, places } });
      const next = nextOf.run({ input: { ...input, all, seen } });
      ({ answer } = next);
      return next.one ? JSON.stringify([...all, next.one]) : (text ?? "[]");
    };
    await changePaper.run({ input: { name: nameOf.run({ input: { project } }), change } });
    await tellAll.run({ input: { kind: "presets" } });
    return answer;
  },
});

/** What an agent wants of the memory of its project. */
export const recall = operation({
  label: "memory.recall",
  input: z.object({
    project: z.string(),
    thread: z.string(),
    /** The last line of its thread: a memory comes from there. */
    line: z.int(),
    role: z.custom<Rights>(),
    ask: recallShape,
  }),
  depends: { startWords, find, remember },
  run: async (deps, { input: { line, ask, ...asker } }): Promise<Recalled> => {
    switch (ask.kind) {
      case "start":
        return deps.startWords.run({ input: asker });
      case "recall":
        return deps.find.run({ input: { asker, words: ask.words } });
      case "remember":
        return deps.remember.run({ input: { asker, line, say: ask } });
    }
  },
});

/** A person deletes the words of a memory, for good. False: it is not there. */
export const forget = operation({
  label: "memory.forget",
  input: z.object({ project: z.string(), id: z.int(), by: z.string() }),
  depends: { nameOf, allIn, changePaper, tellAll, record: recordSlot.required },
  run: async (deps, { input: { project, id, by } }) => {
    const { nameOf, allIn, changePaper, tellAll, record } = deps;
    let isThere = false;
    const change = (had: string | undefined) => {
      const all = allIn.run({ input: { text: had } });
      isThere = all.some((one) => one.id === id && !one.forgotten);
      if (!isThere) return had ?? "[]";
      return JSON.stringify(
        all.map((one) => (one.id === id ? { ...one, text: "", forgotten: true } : one)),
      );
    };
    await changePaper.run({ input: { name: nameOf.run({ input: { project } }), change } });
    if (!isThere) return false;

    await tellAll.run({ input: { kind: "presets" } });
    const what = `memory ${id} of ${project} deleted`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return true;
  },
});

/** The words that these threads kept for themselves go with them. */
export const forgetThreads = operation({
  label: "memory.forgetThreads",
  input: z.object({ project: z.string(), threads: z.array(z.string()) }),
  depends: { nameOf, allIn, changePaper },
  run: async ({ nameOf, allIn, changePaper }, { input: { project, threads } }) => {
    const change = (had: string | undefined) => {
      const all = allIn.run({ input: { text: had } });
      const goes = ({ own, thread, forgotten }: Memory) =>
        own && !forgotten && threads.includes(thread);
      if (!all.some(goes)) return had ?? "[]";
      return JSON.stringify(
        all.map((one) => (goes(one) ? { ...one, text: "", forgotten: true } : one)),
      );
    };
    await changePaper.run({ input: { name: nameOf.run({ input: { project } }), change } });
  },
});

type Planned =
  | ({ readonly kind: "goes" } & Pick<Plan, "memory" | "places" | "look">)
  | { readonly kind: "no"; readonly why: readonly string[] };

/** What is wrong with the places that a person gave. */
const wrongMoves = operation({
  label: "memory.wrongMoves",
  input: z.object({
    memory: z.custom<Plan["memory"]>(),
    moves: movesShape,
    places: z.custom<ReadonlyMap<string, Bank>>(),
    all: z.custom<readonly MemoryShown[]>(),
  }),
  run: (_, { input: { memory, moves, places, all } }) => {
    const names = [...places.keys(), ARCHIVE];
    const wrong = Object.entries(moves).flatMap(([from, to]) => [
      ...(memory.some((one) => one.from === from) ? [] : [`There are no memories in "${from}".`]),
      ...(names.includes(to) ? [] : [`There is no place "${to}". There is: ${names.join(", ")}.`]),
    ]);

    const over = [...places].flatMap(([place, { limit }]) => {
      const from = new Set(memory.filter(({ to }) => to === place).map((one) => one.from));
      const size = all
        .filter((one) => one.state === "active" && from.has(one.place))
        .reduce((sum, { text }) => sum + text.length, 0);
      return size > limit
        ? [
            `"${place}" has room for ${limit} characters, and would get ${size}. Forget some, or archive them.`,
          ]
        : [];
    });
    return [...wrong, ...over];
  },
});

/** Where the memories of a project go when it moves from one preset to another. */
export const planMemory = operation({
  label: "memory.planMemory",
  input: z.object({
    project: z.string(),
    from: z.custom<Follow>(),
    to: z.custom<Follow>(),
    moves: movesShape,
  }),
  depends: { load, memoriesOf, placesIn, wrongMoves },
  run: async (deps, { input: { project, from, to, moves } }): Promise<Planned> => {
    const { load, memoriesOf, placesIn, wrongMoves } = deps;
    const every = await placesIn.run({ input: to });
    const places = new Map([...every].filter(([place]) => !place.includes("@")));
    // What a thread kept for itself ends with it.
    const all = (await memoriesOf.run({ input: { project } })).filter(
      ({ state, place }) => state !== "forgotten" && state !== "archived" && !place.includes("@"),
    );
    const given = new Map(Object.entries(moves));
    const memory = [...Map.groupBy(all, ({ place }) => place)].map(([from, { length: count }]) => {
      const to = given.get(from) ?? (places.has(from) ? from : undefined);
      return { from, count, ...(to !== undefined && { to }) };
    });
    const why = wrongMoves.run({ input: { memory, moves, places, all } });
    if (why.length) return { kind: "no", why };

    const { roles } = await load.run({ input: to });
    const gone = Object.keys((await load.run({ input: from })).roles)
      .filter((role) => !Object.hasOwn(roles, role))
      .map((role) => new RegExp(`\\b${role}\\b`, "i"));
    const stays = new Set(memory.filter(({ to }) => to !== ARCHIVE).map((one) => one.from));
    const look = all.filter(
      ({ state, place, text }) =>
        state === "active" && stays.has(place) && gone.some((name) => name.test(text)),
    );
    return { kind: "goes", memory, places: [...places.keys()], look };
  },
});
