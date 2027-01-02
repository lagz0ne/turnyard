import { type AnthropicLanguageModelOptions, createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { resource, tag } from "@tinkered/core";
import { jsonSchema, type LanguageModel, type streamText, tool, type ToolSet } from "ai";

import type { Coder } from "@/host/accounts";
import { LAST } from "@/presets/windows";

// The model, by the AI SDK. It knows how each provider wants a call, so the rest of the loop does not.

/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "loop.wire" });

export type Provider = {
  /** Our gate, and the pass for it. */
  readonly url: string;
  readonly key: string;
  /** Whose kind of calls it speaks. */
  readonly calls: Coder;
};

export const provider = tag<Provider>({ label: "loop.provider" });

export const model = tag<string>({ label: "loop.model" });

/** So many tokens the model can read. None: its provider makes a long session short by itself. */
export const context = tag<number>({ label: "loop.context" });

/** So many tokens its preset permits in one session. None: it makes a long session short, and goes on. */
export const limit = tag<number>({ label: "loop.limit" });

/** What a model of Claude can read. */
const WIDE = 1_000_000;

export const SHELL = "bash";
export const FILES = "str_replace_based_edit_tool";

export type Mind = {
  readonly model: LanguageModel;
  /** The shell and the tool for files, as this model knows them. */
  readonly tools: ToolSet;
  /** The most that one answer has. */
  readonly most: number;
  readonly options: NonNullable<Parameters<typeof streamText>[0]["providerOptions"]>;
};

/** The words for a model that did not learn these tools. */
const ABOUT = {
  shell:
    "Runs a command in a shell that stays open, so `cd` and `export` stay. Give `command`, or `restart: true` for a new shell.",
  files:
    "Looks at files and changes them. `view`: a file or a folder, with `view_range` [first, last] for a part of it. `create`: writes `file_text` into a file. `str_replace`: `new_str` takes the place of `old_str`, which must be in the file exactly once. `insert`: puts `insert_text` after the line `insert_line`, and 0 is the start.",
};

const text = { type: "string" } as const;
const whole = { type: "integer" } as const;

const COMPACT = { type: "compact_20260112" } as const;

/** How a call for Claude is made. A person can need more than five minutes for an answer. */
const CLAUDE = {
  cacheControl: { type: "ephemeral", ttl: "1h" },
  // Our tools can change between two runs, and the account too.
  thinking: {
    type: "adaptive",
    display: "updates",
    blockBinding: { prefixMismatchBehavior: "drop_block" },
  },
  effort: "medium",
} satisfies AnthropicLanguageModelOptions;

const MOST = 64_000;

export const mind = resource({
  label: "loop.mind",
  depends: {
    provider: provider.required,
    model: model.required,
    context: context.optional,
    limit: limit.optional,
    wire: wire.required,
  },
  factory: ({ provider: { url, key, calls }, model, context, limit, wire }): Mind => {
    const baseURL = `${url.replace(/\/$/, "")}/v1`;
    if (calls === "claude") {
      const own = createAnthropic({ baseURL, authToken: key, fetch: wire });
      const tools = {
        // Claude learned these two, so it gets them by their names.
        [SHELL]: own.tools.bash_20250124({ execute: null }),
        [FILES]: own.tools.textEditor_20250728({}),
      };

      // With a limit, a fresh session comes long before this.
      const late = { ...COMPACT, trigger: { type: "input_tokens", value: WIDE * LAST } } as const;
      const edits = [limit.present ? late : COMPACT];
      const options = { anthropic: { ...CLAUDE, contextManagement: { edits } } };

      return { model: own(model), tools, most: MOST, options };
    }

    const own = createOpenAICompatible({
      name: "gate",
      baseURL,
      apiKey: key,
      includeUsage: true,
      fetch: wire,
    });
    const tools = {
      [SHELL]: tool({
        description: ABOUT.shell,
        inputSchema: jsonSchema({
          type: "object",
          properties: { command: text, restart: { type: "boolean" } },
        }),
      }),
      [FILES]: tool({
        description: ABOUT.files,
        inputSchema: jsonSchema({
          type: "object",
          properties: {
            command: { type: "string", enum: ["view", "create", "str_replace", "insert"] },
            path: text,
            view_range: { type: "array", items: whole },
            file_text: text,
            old_str: text,
            new_str: text,
            insert_line: whole,
            insert_text: text,
          },
          required: ["command", "path"],
        }),
      }),
    };
    // An answer and what the model reads share the same room.
    const most = context.present ? Math.min(MOST, Math.floor(context.value / 4)) : MOST;
    return { model: own(model), tools, most, options: {} };
  },
});
