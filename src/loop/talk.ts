import Anthropic from "@anthropic-ai/sdk";
import { operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { closeCalls, type Story, tellStory } from "./story";
import { type Gave, giveUse, type Kit, type Shown, showUse, type Use, wire } from "./tools";

// The loop: ask the model, do what it wants, tell it what came of it, until it wants nothing more.

/** The address and the key for the model. */
export const provider = tag<{ readonly url: string; readonly key: string }>({
  label: "loop.provider",
});

export const model = tag<string>({ label: "loop.model" });

const client = resource({
  label: "loop.client",
  depends: { provider: provider.required, wire: wire.required },
  factory: ({ provider: { url, key }, wire }) =>
    new Anthropic({ baseURL: url, authToken: key, apiKey: null, fetch: wire }),
});

/** What it says while it works. */
export type Word =
  | { readonly kind: "text"; readonly id: string; readonly text: string }
  | { readonly kind: "thought"; readonly text: string }
  | { readonly kind: "call"; readonly use: Use; readonly shown: Shown }
  | { readonly kind: "gave"; readonly use: Use; readonly shown: Shown; readonly gave: Gave }
  /** Its context is so long now. */
  | { readonly kind: "size"; readonly tokens: number }
  /** The provider made the context short. */
  | { readonly kind: "short"; readonly id: string };

export type Over = "end_turn" | "max_tokens" | "refusal";

/** The newest parts of the interface that we use, each by its name there. */
const BETAS = [
  "compact-2026-01-12",
  "thinking-binding-controls-2026-08-01",
  "thinking-display-updates-2026-08-18",
];

const MOST = 64_000;

/** What one piece of an answer says. */
const wordsOf = operation({
  label: "loop.wordsOf",
  input: z.object({
    event: z.custom<Anthropic.Beta.BetaRawMessageStreamEvent>(),
    id: z.string(),
  }),
  run: (_, { input: { event, id } }): Word[] => {
    if (event.type !== "content_block_delta") return [];

    const { delta } = event;
    if (delta.type === "text_delta") return [{ kind: "text", id, text: delta.text }];
    const isThought = delta.type === "thinking_delta" && delta.thinking !== "";
    return isThought ? [{ kind: "thought", text: delta.thinking }] : [];
  },
});

/** One call of the model. Its text grows. */
const ask = operation({
  label: "loop.ask",
  input: z.object({ story: z.custom<Story>(), kit: z.custom<Kit>() }),
  depends: { client, wordsOf, model: model.required },
  run: async function* (
    { client, wordsOf, model },
    { input: { story, kit }, signal },
  ): AsyncGenerator<Word, Anthropic.Beta.BetaMessage> {
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: MOST,
        system: story.system,
        tools: kit.tools,
        messages: story.messages,
        // A person can need more than five minutes for an answer.
        cache_control: { type: "ephemeral", ttl: "1h" },
        thinking: {
          type: "adaptive",
          display: "updates",
          // Our tools can change between two runs, and the account too.
          block_binding: { prefix_mismatch_behavior: "drop_block" },
        },
        output_config: { effort: "medium" },
        context_management: { edits: [{ type: "compact_20260112" }] },
        betas: BETAS,
      },
      { signal },
    );
    let id = "";
    for await (const event of stream) {
      if (event.type === "message_start") id = event.message.id;
      yield* wordsOf.run({ input: { event, id } });
    }
    return stream.finalMessage();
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
    const content: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const use of uses) {
      const shown = showUse.run({ input: { use } });
      yield { kind: "call", use, shown };

      const gave = await giveUse.run({ input: { use, kit } });
      yield { kind: "gave", use, shown, gave };

      const { text, good } = gave;
      content.push({ type: "tool_result", tool_use_id: use.id, content: text, is_error: !good });
    }
    await tellStory.run({ input: { story, message: { role: "user", content } } });
  },
});

/** What an answer says beside its words. */
const aside = operation({
  label: "loop.aside",
  input: z.object({ answer: z.custom<Anthropic.Beta.BetaMessage>() }),
  run: (_, { input: { answer } }): Word[] => {
    const { usage, content, id } = answer;
    const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens } = usage;
    const tokens =
      input_tokens + (cache_read_input_tokens ?? 0) + (cache_creation_input_tokens ?? 0);
    const isShort = content.some(({ type }) => type === "compaction");
    return [...(isShort ? [{ kind: "short", id } as const] : []), { kind: "size", tokens }];
  },
});

/** One turn: from new words to the end of the answer. */
export const turn = operation({
  label: "loop.turn",
  input: z.object({
    story: z.custom<Story>(),
    kit: z.custom<Kit>(),
    words: z.custom<Anthropic.Beta.BetaTextBlockParam[]>(),
  }),
  depends: { ask, aside, giveAll, tellStory, closeCalls },
  run: async function* (
    { ask, aside, giveAll, tellStory, closeCalls },
    { input: { story, kit, words } },
  ): AsyncGenerator<Word, Over> {
    await closeCalls.run({ input: { story } });
    await tellStory.run({ input: { story, message: { role: "user", content: words } } });
    for (;;) {
      const answer = yield* ask.run({ input: { story, kit } });
      yield* aside.run({ input: { answer } });
      const { content, stop_reason: why } = answer;
      if (why === "refusal") return "refusal";

      const uses = content.filter((block) => block.type === "tool_use");
      // A call that was cut in the middle must not run, so the session forgets such an answer.
      const isCut = why === "max_tokens" || why === "model_context_window_exceeded";
      if (isCut && uses.length) return "max_tokens";

      await tellStory.run({ input: { story, message: { role: "assistant", content } } });
      if (isCut) return "max_tokens";
      if (why !== "tool_use") return "end_turn";

      yield* giveAll.run({ input: { story, kit, uses } });
    }
  },
});
