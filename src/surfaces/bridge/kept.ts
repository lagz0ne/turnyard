import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";

// What the bridge needs to know after a stop: how far it read each repository, and what it told
// each issue.

const repoShape = z.object({
  /** The time of the newest comment that it read, as GitHub says it. */
  since: z.string(),
  /** The comments near that time: GitHub gives them again. */
  seen: z.array(z.number()),
});

const issueShape = z.object({
  repo: z.string(),
  number: z.number(),
  /** The last line of the thread that it looked at. */
  told: z.number(),
  /** The last comment that the agent knows. */
  read: z.number(),
  /** The question that stands there, and its comment. */
  asked: z.optional(z.object({ question: z.string(), comment: z.number() })),
});

const keptShape = z.object({
  /** By `owner/name`. */
  repos: z.record(z.string(), repoShape),
  /** By the name of its thread. */
  issues: z.record(z.string(), issueShape),
});

export type Kept = z.infer<typeof keptShape>;
export type Issue = z.infer<typeof issueShape>;

const parse = operation({
  label: "bridge.parse",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): Kept =>
    text === undefined ? { repos: {}, issues: {} } : keptShape.parse(JSON.parse(text)),
});

export const readKept = operation({
  label: "bridge.readKept",
  depends: { book: bookSlot.required, parse },
  run: async ({ book, parse }) => parse.run({ input: { text: await book.read("bridge") } }),
});

const changeKept = operation({
  label: "bridge.changeKept",
  input: z.object({ change: z.custom<(kept: Kept) => Kept>() }),
  depends: { changePaper, parse },
  run: async ({ changePaper, parse }, { input: { change } }) => {
    await changePaper.run({
      input: {
        name: "bridge",
        change: (text) => JSON.stringify(change(parse.run({ input: { text } }))),
      },
    });
  },
});

export const keepRepo = operation({
  label: "bridge.keepRepo",
  input: z.object({ repo: z.string(), state: repoShape }),
  depends: { changeKept },
  run: ({ changeKept }, { input: { repo, state } }) =>
    changeKept.run({
      input: {
        change: ({ repos, issues }) => ({ issues, repos: { ...repos, [repo]: state } }),
      },
    }),
});

export const keepIssue = operation({
  label: "bridge.keepIssue",
  input: z.object({ thread: z.string(), issue: issueShape }),
  depends: { changeKept },
  run: ({ changeKept }, { input: { thread, issue } }) =>
    changeKept.run({
      input: {
        change: ({ repos, issues }) => ({ repos, issues: { ...issues, [thread]: issue } }),
      },
    }),
});
