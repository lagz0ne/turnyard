import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// What the bridge needs to know after a stop: how far it read each repository, and what it told
// each issue. Only its one loop writes this file.

export const file = tag<string>({ label: "bridge.file" });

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

export const readKept = operation({
  label: "bridge.readKept",
  depends: { file: file.required },
  run: async ({ file }): Promise<Kept> => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    return text === undefined ? { repos: {}, issues: {} } : keptShape.parse(JSON.parse(text));
  },
});

const writeKept = operation({
  label: "bridge.writeKept",
  input: z.object({ kept: keptShape }),
  depends: { file: file.required },
  run: async ({ file }, { input: { kept }, random }) => {
    const half = join(dirname(file), `.${random.uuid()}`);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(half, JSON.stringify(kept), { mode: 0o600 });
    await rename(half, file);
  },
});

export const keepRepo = operation({
  label: "bridge.keepRepo",
  input: z.object({ repo: z.string(), state: repoShape }),
  depends: { readKept, writeKept },
  run: async ({ readKept, writeKept }, { input: { repo, state } }) => {
    const { repos, issues } = await readKept.run();
    await writeKept.run({ input: { kept: { issues, repos: { ...repos, [repo]: state } } } });
  },
});

export const keepIssue = operation({
  label: "bridge.keepIssue",
  input: z.object({ thread: z.string(), issue: issueShape }),
  depends: { readKept, writeKept },
  run: async ({ readKept, writeKept }, { input: { thread, issue } }) => {
    const { repos, issues } = await readKept.run();
    await writeKept.run({ input: { kept: { repos, issues: { ...issues, [thread]: issue } } } });
  },
});
