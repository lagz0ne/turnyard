import { appendFile, mkdir, readFile, truncate } from "node:fs/promises";
import { join } from "node:path";

import { operation, tag } from "@tinkered/core";
import type { ModelMessage } from "ai";
import { z } from "zod/mini";

// A session: one file, with one line for each message. It only grows, so the cache of the provider
// stays good, and the thoughts of the model stay valid.

/** The folder of all sessions. */
export const dir = tag<string>({ label: "loop.dir" });

/** A message in the form of the AI SDK, which is the same for each provider. */
export type Message = ModelMessage;

export type Story = {
  readonly id: string;
  readonly system: string;
  /** What the model reads now. */
  messages: Message[];
  /** All words of a person, also those that a summary took the place of. */
  readonly heard: string[];
  /** So long it was at the last answer, in tokens. */
  tokens: number;
};

/** The form of the lines. A session in another form is not for this program. */
const FORM = 2;

const first = z.object({ system: z.string(), form: z.literal(FORM) });

/** A line: one more message, how long the session is now, or what the model reads from now on in place
 * of all before. */
type Line = Message | { readonly tokens: number } | { readonly instead: Message[] };

/** The file is ours, so its words have their right shape. */
const line = z.custom<Line>((one) => typeof one === "object" && one !== null);

const idShape = z.string().check(z.regex(/^[\w-]+$/));

/** A new session. */
export const makeStory = operation({
  label: "loop.makeStory",
  input: z.object({ system: z.string() }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { system }, random }): Promise<Story> => {
    const id = random.uuid();
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, `${id}.jsonl`), `${JSON.stringify({ system, form: FORM })}\n`);
    return { id, system, messages: [], heard: [], tokens: 0 };
  },
});

/** Puts a line into the session that is in memory. */
const take = operation({
  label: "loop.takeLine",
  input: z.object({ story: z.custom<Story>(), line: z.custom<Line>() }),
  run: (_, { input: { story, line } }) => {
    if ("instead" in line) {
      story.messages = line.instead;
      story.tokens = 0;
      return;
    }
    if ("tokens" in line) {
      story.tokens = line.tokens;
      return;
    }

    story.messages.push(line);
    if (line.role !== "user" || typeof line.content === "string") return;
    story.heard.push(...line.content.flatMap((part) => (part.type === "text" ? [part.text] : [])));
  },
});

/** One more line. It is on disk before anything follows from it. */
export const tellStory = operation({
  label: "loop.tellStory",
  input: z.object({ story: z.custom<Story>(), line: z.custom<Line>() }),
  depends: { dir: dir.required, take },
  run: async ({ dir, take }, { input: { story, line } }) => {
    await appendFile(join(dir, `${story.id}.jsonl`), `${JSON.stringify(line)}\n`);
    take.run({ input: { story, line } });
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

    const content = last.content.flatMap((part) => {
      if (part.type !== "tool-call") return [];
      const { toolCallId, toolName } = part;
      const output = { type: "error-text", value: LOST } as const;
      return [{ type: "tool-result", toolCallId, toolName, output } as const];
    });
    if (!content.length) return;

    await tellStory.run({ input: { story, line: { role: "tool", content } } });
  },
});

/** An old session. None: it is not here, or it has an older form. */
export const openStory = operation({
  label: "loop.openStory",
  input: z.object({ id: idShape }),
  depends: { dir: dir.required, take },
  run: async ({ dir, take }, { input: { id } }): Promise<Story | undefined> => {
    const file = join(dir, `${id}.jsonl`);
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) return undefined;

    // The last line can be a half: then the program stopped while it wrote it.
    const whole = text.slice(0, text.lastIndexOf("\n") + 1);
    if (whole !== text) await truncate(file, Buffer.byteLength(whole));
    const [head = "{}", ...lines] = whole.split("\n").slice(0, -1);
    const known = first.safeParse(JSON.parse(head)).data;
    if (!known) return undefined;

    const story: Story = { id, system: known.system, messages: [], heard: [], tokens: 0 };
    for (const one of lines) take.run({ input: { story, line: line.parse(JSON.parse(one)) } });
    return story;
  },
});
