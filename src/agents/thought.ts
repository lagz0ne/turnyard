import { operation } from "@tinkered/core";
import { z } from "zod/mini";

/** Long enough for two lines on a phone. */
const LONG = 160;

/** The last thought of an agent, on one line. Its older ones are of no use any more. */
export const lastThought = operation({
  label: "agents.lastThought",
  input: z.object({ thought: z.string() }),
  run: (_, { input: { thought } }) => {
    const last =
      thought
        .trim()
        .split(/\n\s*\n/)
        .at(-1) ?? "";
    const words = last.replaceAll("**", "").replaceAll(/\s+/g, " ").trim();
    return words.length > LONG ? `…${words.slice(1 - LONG)}` : words || "Thinks";
  },
});
