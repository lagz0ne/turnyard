import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { EntityRight, Rights } from "@/presets/shapes";

import type { By, Entry, Head, Item, Work } from "./shapes";

// What an agent reads about records.

/** So many characters of the lines. The newest ones count most. */
const LONG = 40_000;
/** So many records in a list. */
const MANY = 100;

const nameOf = operation({
  label: "entities.nameOf",
  input: z.custom<By>(),
  run: (_, { input: by }) => {
    switch (by.kind) {
      case "person":
        return `${by.name} (a person)`;
      case "agent":
        return `${by.role} (an agent, in the thread ${by.thread})`;
      case "turnyard":
        return "Turnyard";
    }
  },
});

/** One line. Its own text moves in, so it looks like no other line. */
const entryWords = operation({
  label: "entities.entryWords",
  input: z.custom<Entry>(),
  depends: { nameOf },
  run: ({ nameOf }, { input: { n, at, by, transition, from, to, text } }) => {
    const time = new Date(at).toISOString().slice(0, 16).replace("T", " ");
    const way = transition === undefined ? "" : ` · ${transition}: ${from ?? ""} -> ${to}`;
    const words = text.trim() ? `\n  ${text.trim().replaceAll("\n", "\n  ")}` : "";
    return `${n} · ${time} UTC · ${nameOf.run({ input: by })}${way}${words}`;
  },
});

/** The newest lines that have room. */
const entriesWords = operation({
  label: "entities.entriesWords",
  input: z.custom<readonly Entry[]>(),
  depends: { entryWords },
  run: ({ entryWords }, { input: entries }) => {
    let left = LONG;
    const all = entries.map((input) => entryWords.run({ input })).toReversed();
    const some = all.filter((text, i) => i === 0 || (left -= text.length) >= 0).toReversed();
    const gone = entries.length - some.length;
    return [...(gone ? [`(${gone} older lines are left out.)`] : []), ...some].join("\n\n");
  },
});

/** What a role may do with each entity, for its tools. */
export const rightWords = operation({
  label: "entities.rightWords",
  input: z.custom<Readonly<Record<string, EntityRight>>>(),
  run: (_, { input }) =>
    Object.entries(input)
      .map(([name, { flow, may, maxTotal }]) => {
        const ways = Object.entries(flow)
          .filter(([way]) => may.includes(way))
          .map(([way, { from, to }]) =>
            from.length
              ? `${way}: ${from.join(", ")} -> ${to}`
              : `${way}: a new one -> ${to} (at most ${maxTotal[way] ?? 0} for each message of the person)`,
          );
        return `- ${name}. ${[...ways, ...(may.includes("comment") ? ["You can comment"] : [])].join(". ") || "You can only read it"}.`;
      })
      .join("\n"),
});

/** The transitions of this role from a state. */
export const canWords = operation({
  label: "entities.canWords",
  input: z.object({ right: z.custom<EntityRight>(), state: z.string() }),
  run: (_, { input: { right, state } }) => {
    const { flow, may } = right;
    const ways = Object.entries(flow).filter(
      ([name, { from }]) => may.includes(name) && from.includes(state),
    );
    const all = ways.map(([name, { to }]) => `${name} (to "${to}")`);
    const moves = all.length
      ? `You can use: ${all.join(", ")}.`
      : "You can use no transition here.";
    return may.includes("comment") ? `${moves} You can comment.` : moves;
  },
});

/** A whole record, for the tool "read". */
export const recordWords = operation({
  label: "entities.recordWords",
  input: z.object({
    item: z.custom<Item>(),
    entries: z.custom<readonly Entry[]>(),
    right: z.custom<EntityRight>(),
  }),
  depends: { canWords, entriesWords },
  run: ({ canWords, entriesWords }, { input: { item, entries, right } }) => {
    const { key, title, state, isFinal, works } = item;
    const busy = Object.entries(works).map(
      ([role, { thread }]) => `${role} works on it${thread ? ` in the thread ${thread}` : ""}.`,
    );
    return [
      `${key} is in "${state}"${isFinal ? ", and that is final" : ""}. Its title: ${title}`,
      [canWords.run({ input: { right, state } }), ...busy].join(" "),
      entriesWords.run({ input: entries }),
    ].join("\n\n");
  },
});

/** The records of a project, for the tool "list". */
export const listWords = operation({
  label: "entities.listWords",
  input: z.object({ heads: z.custom<readonly Head[]>(), role: z.custom<Rights>() }),
  run: (_, { input: { heads, role } }) => {
    const { entities = {} } = role;
    const own = heads
      .filter(({ entity, isOld }) => !isOld && entities[entity]?.may.includes("read"))
      .toSorted((a, b) => Number(a.isFinal) - Number(b.isFinal));
    const lines = own.slice(0, MANY).map(({ key, state, title, works }) => {
      const busy = works.map((work) => work.role).join(", ");
      return `${key} · ${state}${busy && ` · ${busy} works on it`} · ${title}`;
    });
    const more = own.length - lines.length;
    return [...lines, ...(more > 0 ? [`${more} more.`] : [])].join("\n") || "There is no record.";
  },
});

/** The task of an agent that a record starts. */
export const taskWords = operation({
  label: "entities.taskWords",
  input: z.object({
    item: z.custom<Item>(),
    work: z.custom<Work>(),
    role: z.string(),
    entries: z.custom<readonly Entry[]>(),
    right: z.custom<EntityRight>(),
  }),
  depends: { canWords, entriesWords },
  run: ({ canWords, entriesWords }, { input: { item, work, role, entries, right } }) => {
    const { key, title, state } = item;
    const why = work.named
      ? `A line names you, as @${role}`
      : `It is in "${state}", and you work there`;
    const news = entries.filter(({ n }) => n > work.after && n <= work.line);
    const older = work.after ? ` Its lines up to ${work.after} came to you before.` : "";
    const can = canWords.run({ input: { right, state } });

    return [
      `${key}: ${title}`,
      `${why}. ${can}${older} The others read the record, and not your final answer: so write there what they must know. To see all of it, use "read" with record ${key}.`,
      `New lines:\n\n${entriesWords.run({ input: news })}`,
    ].join("\n\n");
  },
});
