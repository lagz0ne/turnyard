import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// Each program makes a summary by itself when its session is nearly full. A role that hands off must do
// that before: else the agent forgets, and nobody chose what.

/** An agent as a person set it. */
export const engineShape = z.object({
  /** The program. */
  agent: z.string(),
  model: z.optional(z.string()),
  /** The tokens that fit in its model, when a person said it. */
  context: z.optional(z.number()),
});

/** Claude Code: 33,000 tokens before the end of the window. */
const CLAUDE = 967_000;
const SMALL = 167_000;

/** Codex: at 90% of the window of its model. The newest ones have a large one. */
const CODEX = 244_800;
const LARGE = 450_000;
const LARGE_ONES = ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra"];

/** Our own agent: at this part of its window, when its role hands off. */
export const LAST = 0.9;
const MILLION = 1_000_000;

/** At so many tokens the program makes its own summary. None: we do not know. */
export const summaryAt = operation({
  label: "presets.summaryAt",
  input: engineShape,
  run: (_, { input: { agent, model = "", context } }) => {
    switch (agent) {
      case "claude":
        return model.includes("haiku-4") ? SMALL : CLAUDE;
      case "codex":
        return LARGE_ONES.includes(model) ? LARGE : CODEX;
      case "loop":
        return LAST * (context ?? MILLION);
      default:
        return undefined;
    }
  },
});
