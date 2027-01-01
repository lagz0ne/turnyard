import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";

// What we keep about Slack: our app there, the one person whose words count, and how far each of its
// threads heard from us.

const personShape = z.object({ id: z.string(), name: z.string() });

const keptShape = z.object({
  app: z.optional(
    z.object({
      token: z.string(),
      /** Each call of Slack is signed with it. */
      secret: z.string(),
      /** The account of our app there. */
      bot: z.string(),
      team: z.string(),
      place: z.string(),
    }),
  ),
  /** None: nobody wrote the code yet. */
  person: z.optional(personShape),
  /** Who writes this in Slack is the person. */
  code: z.optional(z.object({ hash: z.string(), until: z.number() })),
});

export type Kept = z.infer<typeof keptShape>;
export type App = NonNullable<Kept["app"]>;
export type Person = z.infer<typeof personShape>;

const parseKept = operation({
  label: "slack.parseKept",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text = "{}" } }): Kept => keptShape.parse(JSON.parse(text)),
});

export const readKept = operation({
  label: "slack.readKept",
  depends: { book: bookSlot.required, parseKept },
  run: async ({ book, parseKept }) => parseKept.run({ input: { text: await book.read("slack") } }),
});

export const changeKept = operation({
  label: "slack.changeKept",
  input: z.object({ change: z.custom<(kept: Kept) => Kept>() }),
  depends: { changePaper, parseKept },
  run: ({ changePaper, parseKept }, { input: { change } }) =>
    changePaper.run({
      input: {
        name: "slack",
        change: (text) => JSON.stringify(change(parseKept.run({ input: { text } }))),
      },
    }),
});

/** All that we keep about it, in place of what was there. */
export const writeKept = operation({
  label: "slack.writeKept",
  input: z.object({ kept: keptShape }),
  depends: { changeKept },
  run: ({ changeKept }, { input: { kept } }) => changeKept.run({ input: { change: () => kept } }),
});

const placeShape = z.object({
  channel: z.string(),
  /** The first message of the thread in Slack: its name there. */
  root: z.string(),
  /** Only you and our app are there. */
  alone: z.boolean(),
  /** The last line of our thread that it looked at. */
  told: z.number(),
  /** The last message that the agent knows. */
  read: z.string(),
  /** The question that stands there, and its message. */
  asked: z.optional(z.object({ question: z.string(), ts: z.string(), text: z.string() })),
});

/** One thread in Slack. */
export type Place = z.infer<typeof placeShape>;

/** By the name of our thread. */
const placesShape = z.record(z.string(), placeShape);

export const readPlaces = operation({
  label: "slack.readPlaces",
  depends: { book: bookSlot.required },
  run: async ({ book }) =>
    placesShape.parse(JSON.parse((await book.read("slack-threads")) ?? "{}")),
});

/** Two things write here: a message that comes, and what we tell. So each one changes only its part. */
export const keepPlace = operation({
  label: "slack.keepPlace",
  input: z.object({ thread: z.string(), change: z.custom<(had?: Place) => Place>() }),
  depends: { changePaper },
  run: ({ changePaper }, { input: { thread, change } }) =>
    changePaper.run({
      input: {
        name: "slack-threads",
        change: (text = "{}") => {
          const all = placesShape.parse(JSON.parse(text));
          return JSON.stringify({ ...all, [thread]: change(all[thread]) });
        },
      },
    }),
});
