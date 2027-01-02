import { operation } from "@tinkered/core";
import { type FinishReason, type LanguageModelUsage, type ModelMessage, streamText } from "ai";
import type { TextStreamPart, ToolSet } from "ai";
import { z } from "zod/mini";

import { FULL as FULL_WORDS } from "@/agents/words";
import { LAST } from "@/presets/windows";

import { context, limit, mind } from "./mind";
import { closeCalls, type Story, tellStory } from "./story";
import { type Gave, giveUse, type Kit, type Shown, showUse, type Use } from "./tools";

// The loop: ask the model, do what it wants, tell it what came of it, until it wants nothing more.

/** What it says while it works. */
export type Word =
  | { readonly kind: "text"; readonly id: string; readonly text: string }
  | { readonly kind: "thought"; readonly text: string }
  | { readonly kind: "call"; readonly use: Use; readonly shown: Shown }
  | { readonly kind: "gave"; readonly use: Use; readonly shown: Shown; readonly gave: Gave }
  /** Its context is so long now. */
  | { readonly kind: "size"; readonly tokens: number }
  /** A summary took the place of what was before. */
  | { readonly kind: "short"; readonly id: string };

export type Over = "end_turn" | "max_tokens" | "refusal";

/** One answer of the model. */
type Answer = {
  readonly id: string;
  readonly messages: readonly ModelMessage[];
  readonly uses: readonly Use[];
  readonly why: FinishReason;
  readonly tokens: number;
};

type Heard = {
  readonly id: string;
  readonly uses: Use[];
  /** The parts of its text that are a summary. They are for the model, and not for a person. */
  readonly summaries: Set<string>;
  why: FinishReason;
  usage: LanguageModelUsage | undefined;
};

/** Claude makes a long session short by itself, and says it in this way. */
const summaryShape = z.looseObject({
  anthropic: z.looseObject({ type: z.literal("compaction") }),
});

/** What a piece of an answer says to a person. A summary is only for the model. */
const wordsOf = operation({
  label: "loop.wordsOf",
  input: z.object({ part: z.custom<TextStreamPart<ToolSet>>(), heard: z.custom<Heard>() }),
  run: (_, { input: { part, heard } }): Word[] => {
    const { id, summaries } = heard;
    if (part.type === "text-start" && summaryShape.safeParse(part.providerMetadata).success) {
      summaries.add(part.id);
      return [{ kind: "short", id }];
    }
    if (part.type === "text-delta" && !summaries.has(part.id)) {
      return [{ kind: "text", id, text: part.text }];
    }
    const isThought = part.type === "reasoning-delta" && part.text !== "";
    return isThought ? [{ kind: "thought", text: part.text }] : [];
  },
});

/** Keeps what the answer wants, and how it ended. */
const hear = operation({
  label: "loop.hear",
  input: z.object({ part: z.custom<TextStreamPart<ToolSet>>(), heard: z.custom<Heard>() }),
  run: (_, { input: { part, heard } }) => {
    if (part.type === "error") throw part.error;
    if (part.type === "tool-call") {
      heard.uses.push({ id: part.toolCallId, name: part.toolName, input: part.input });
    }
    if (part.type === "finish-step") {
      heard.why = part.finishReason;
      heard.usage = part.usage;
    }
  },
});

/** One call of the model. Its text grows. */
const ask = operation({
  label: "loop.ask",
  input: z.object({
    system: z.string(),
    messages: z.custom<readonly ModelMessage[]>(),
    tools: z.custom<ToolSet>(),
    /** It may use its tools. */
    works: z.boolean(),
  }),
  depends: { mind, hear, wordsOf },
  run: async function* (
    { mind, hear, wordsOf },
    { input: { system, messages, tools, works }, signal, random },
  ): AsyncGenerator<Word, Answer> {
    const answer = streamText({
      model: mind.model,
      maxOutputTokens: mind.most,
      system,
      tools,
      toolChoice: works ? "auto" : "none",
      messages: [...messages],
      providerOptions: mind.options,
      abortSignal: signal,
      // We throw it ourselves. Nothing may write on our line to Turnyard.
      onError: () => undefined,
    });
    const id = random.uuid();
    const heard: Heard = {
      id,
      uses: [],
      summaries: new Set(),
      why: "other",
      usage: undefined,
    };
    for await (const part of answer.stream) {
      hear.run({ input: { part, heard } });
      yield* wordsOf.run({ input: { part, heard } });
    }
    signal.throwIfAborted();

    const said = (await answer.response).messages.filter(({ role }) => role === "assistant");
    const { uses, why, usage } = heard;
    return { id, messages: said, uses, why, tokens: usage?.inputTokens ?? 0 };
  },
});

/** Does all calls of one answer, one after the other, and tells the model what came of them. */
const giveAll = operation({
  label: "loop.giveAll",
  input: z.object({
    story: z.custom<Story>(),
    kit: z.custom<Kit>(),
    uses: z.custom<readonly Use[]>(),
  }),
  depends: { showUse, giveUse, tellStory },
  run: async function* (
    { showUse, giveUse, tellStory },
    { input: { story, kit, uses } },
  ): AsyncGenerator<Word, void> {
    const content: Extract<ModelMessage, { role: "tool" }>["content"] = [];
    for (const use of uses) {
      const shown = showUse.run({ input: { use } });
      yield { kind: "call", use, shown };

      const gave = await giveUse.run({ input: { use, kit } });
      yield { kind: "gave", use, shown, gave };

      const output = { type: gave.good ? "text" : "error-text", value: gave.text } as const;
      content.push({ type: "tool-result", toolCallId: use.id, toolName: use.name, output });
    }
    await tellStory.run({ input: { story, line: { role: "tool", content } } });
  },
});

/** From this part of its room on, the session gets a summary. With a limit in its preset, a fresh session
 * comes long before that. */
const FULL = 0.7;

const SUMMARY = `This session is nearly as long as you can read. Write a summary, which takes the place of all before it. It is for you, so that you can go on with the work and nothing is lost:

- what the person asked for, in their words where the words matter;
- what you did and what you found, with the names of files and commands;
- what does not work yet, and what you tried;
- the next step.

Write only the summary.`;

/** Makes the session short, when its provider does not do that and the model can read little more. */
const shorten = operation({
  label: "loop.shorten",
  input: z.object({ story: z.custom<Story>(), kit: z.custom<Kit>() }),
  depends: { ask, tellStory, context: context.optional, limit: limit.optional },
  run: async function* (
    { ask, tellStory, context, limit },
    { input: { story, kit } },
  ): AsyncGenerator<Word, void> {
    const { system, messages, tokens } = story;
    const full = limit.present ? LAST : FULL;
    if (!context.present || tokens < context.value * full) return;

    const asked = [...messages, { role: "user", content: SUMMARY } as const];
    const talk = ask.run({ input: { system, messages: asked, tools: kit.tools, works: false } });
    const words: string[] = [];
    let next = await talk.next();
    while (!next.done) {
      if (next.value.kind === "text") words.push(next.value.text);
      next = await talk.next();
    }
    // With half a summary the work would be lost. So it tries again at the next call.
    if (next.value.why !== "stop" || !words.length) return;

    const text = `A summary of this session so far:\n\n${words.join("")}\n\nGo on from there.`;
    await tellStory.run({
      input: { story, line: { instead: [{ role: "user", content: [{ type: "text", text }] }] } },
    });
    yield { kind: "short", id: next.value.id };
  },
});

/** Its session is full, and it did not hear that yet: it hears it between two calls. */
const warn = operation({
  label: "loop.warn",
  input: z.object({ story: z.custom<Story>(), before: z.number() }),
  depends: { tellStory, limit: limit.optional },
  run: async ({ tellStory, limit }, { input: { story, before } }) => {
    if (!limit.present || story.tokens < limit.value || before >= limit.value) return;
    await tellStory.run({
      input: { story, line: { role: "user", content: [{ type: "text", text: FULL_WORDS }] } },
    });
  },
});

/** One turn: from new words to the end of the answer. */
export const turn = operation({
  label: "loop.turn",
  input: z.object({
    story: z.custom<Story>(),
    kit: z.custom<Kit>(),
    words: z.custom<readonly { readonly type: "text"; readonly text: string }[]>(),
  }),
  depends: { ask, giveAll, shorten, warn, tellStory, closeCalls },
  run: async function* (
    { ask, giveAll, shorten, warn, tellStory, closeCalls },
    { input: { story, kit, words } },
  ): AsyncGenerator<Word, Over> {
    await closeCalls.run({ input: { story } });
    yield* shorten.run({ input: { story, kit } });
    await tellStory.run({ input: { story, line: { role: "user", content: [...words] } } });
    for (;;) {
      const { system, messages, tokens: before } = story;
      const answer = yield* ask.run({
        input: { system, messages, tools: kit.tools, works: true },
      });
      const { uses, why, tokens } = answer;
      yield { kind: "size", tokens };
      if (why === "content-filter") return "refusal";

      // A call that was cut in the middle must not run, so the session forgets such an answer.
      const isCut = why === "length";
      if (isCut && uses.length) return "max_tokens";

      for (const line of answer.messages) await tellStory.run({ input: { story, line } });
      await tellStory.run({ input: { story, line: { tokens } } });
      if (isCut) return "max_tokens";
      if (!uses.length) return "end_turn";

      yield* giveAll.run({ input: { story, kit, uses } });
      await warn.run({ input: { story, before } });
      yield* shorten.run({ input: { story, kit } });
    }
  },
});
