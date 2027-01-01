import { appendFile, mkdir, readFile, truncate } from "node:fs/promises";
import { join } from "node:path";

import type Anthropic from "@anthropic-ai/sdk";
import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// A session: one file, with one line for each message. It only grows, so the cache of the provider
// stays good, and the thoughts of the model stay valid.

/** The folder of all sessions. */
export const dir = tag<string>({ label: "loop.dir" });

export type Message = Anthropic.Beta.BetaMessageParam;

export type Story = {
  readonly id: string;
  readonly system: string;
  readonly messages: Message[];
};

const first = z.object({ system: z.string() });

/** The file is ours, so its words have their right shape. */
const message = z.custom<Message>((one) => typeof one === "object" && one !== null);

const idShape = z.string().check(z.regex(/^[\w-]+$/));

/** A new session. */
export const makeStory = operation({
  label: "loop.makeStory",
  input: z.object({ system: z.string() }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { system }, random }): Promise<Story> => {
    const id = random.uuid();
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, `${id}.jsonl`), `${JSON.stringify({ system })}\n`);
    return { id, system, messages: [] };
  },
});

/** One more message. It is on disk before anything follows from it. */
export const tellStory = operation({
  label: "loop.tellStory",
  input: z.object({ story: z.custom<Story>(), message: z.custom<Message>() }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { story, message } }) => {
    await appendFile(join(dir, `${story.id}.jsonl`), `${JSON.stringify(message)}\n`);
    story.messages.push(message);
  },
});

const LOST =
  "This gave no answer, because the work stopped. Look what it did, if you need to know.";

/** Gives each call at the end an answer, when a stop left it with none. The model wants one. */
export const closeCalls = operation({
  label: "loop.closeCalls",
  input: z.object({ story: z.custom<Story>() }),
  depends: { tellStory },
  run: async ({ tellStory }, { input: { story } }) => {
    const last = story.messages.at(-1);
    if (last?.role !== "assistant" || typeof last.content === "string") return;

    const content = last.content.flatMap((block) =>
      block.type === "tool_use"
        ? [{ type: "tool_result" as const, tool_use_id: block.id, content: LOST, is_error: true }]
        : [],
    );
    if (!content.length) return;

    await tellStory.run({ input: { story, message: { role: "user", content } } });
  },
});

/** An old session. None: it is not here. */
export const openStory = operation({
  label: "loop.openStory",
  input: z.object({ id: idShape }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { id } }): Promise<Story | undefined> => {
    const file = join(dir, `${id}.jsonl`);
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) return undefined;

    // The last line can be a half: then the program stopped while it wrote it.
    const whole = text.slice(0, text.lastIndexOf("\n") + 1);
    if (whole !== text) await truncate(file, Buffer.byteLength(whole));
    const [head = "", ...lines] = whole.split("\n").slice(0, -1);
    const messages = lines.map((line) => message.parse(JSON.parse(line)));
    return { id, system: first.parse(JSON.parse(head)).system, messages };
  },
});
