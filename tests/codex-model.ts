import { serve } from "bun";
import { z } from "zod/mini";

import { piecesOf, sendParts, lineIn, nextOf, shareOf, type Way, wayOf } from "./model";

// A model that costs nothing: it plays the script in the task, for the real Codex. The words are the
// same as in `model.ts`:
//
//   script: run touch a; ask Which one? | red | blue; say Bye

const partShape = z.looseObject({ text: z.optional(z.string()) });

const itemShape = z.looseObject({
  type: z.optional(z.string()),
  role: z.optional(z.string()),
  content: z.optional(z.nullable(z.array(partShape))),
});

const bodyShape = z.looseObject({ model: z.string(), input: z.array(itemShape) });

type Item = z.infer<typeof itemShape>;

const START = "script: ";

const wordsOf = ({ content }: Item) => (content ?? []).map(({ text }) => text ?? "");

const isCall = ({ type = "" }: Item) => ["function_call", "custom_tool_call"].includes(type);

/** The steps of the last script, and how many of them the input shows as done. */
const placeIn = (input: readonly Item[]) => {
  const at = input.findLastIndex(
    (one) => one.role === "user" && wordsOf(one).some((text) => text.includes(START)),
  );
  const text =
    input
      .slice(at, at + 1)
      .flatMap(wordsOf)
      .findLast((one) => one.includes(START)) ?? "";
  const line = lineIn(text);
  const done = input.slice(at + 1).filter((one) => isCall(one) || one.role === "assistant").length;
  return { steps: line.split(";").map((step) => step.trim()), done };
};

/** Codex runs a little program for each call: the calls are functions in it. */
const program = (code: string) => ({
  type: "custom_tool_call",
  call_id: `call_${crypto.randomUUID()}`,
  name: "exec",
  input: code,
});

/** It thinks, and says in short what it thinks. */
const think = (text: string) => ({
  type: "reasoning",
  summary: [{ type: "summary_text", text }],
  encrypted_content: "false",
});

const say = (text: string) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text, annotations: [] }],
});

/** What the model answers at this step. */
const answerOf = (step: string) => {
  const [verb = "", ...words] = step.split(" ");
  const rest = words.join(" ");
  switch (verb) {
    case "run":
    case "fill":
      return program(`text(await tools.exec_command(${JSON.stringify({ cmd: rest })}));`);
    case "write": {
      const [file = "", ...content] = words;
      const patch = `*** Begin Patch\n*** Add File: ${file}\n+${content.join(" ")}\n*** End Patch\n`;
      return program(`text(await tools.apply_patch(${JSON.stringify(patch)}));`);
    }
    case "ask": {
      const [question, ...choices] = rest.split("|").map((part) => part.trim());
      return program(`text(await tools.ask(${JSON.stringify({ question, choices })}));`);
    }
    case "give":
      return program(
        `text(await tools.mcp__turnyard__delegate(${JSON.stringify(shareOf(rest))}));`,
      );
    case "handoff":
      return program(`text(await tools.mcp__turnyard__handoff(${JSON.stringify(nextOf(rest))}));`);
    case "look":
      return program(`text(await tools.mcp__turnyard__read(${JSON.stringify({ thread: rest })}));`);
    case "use": {
      const [name = "", ...input] = words;
      return program(`text(await tools.mcp__turnyard__${name}(${input.join(" ") || "{}"}));`);
    }
    // Codex's own tool for questions.
    case "wonder": {
      const questions = rest.split("&").map((one) => {
        const [title, ...options] = one.split("|").map((part) => part.trim());
        return { title, options };
      });
      return {
        type: "function_call",
        call_id: `call_${crypto.randomUUID()}`,
        name: "request_user_input_async",
        arguments: JSON.stringify({ questions }),
      };
    }
    default:
      return say(rest || "Done.");
  }
};

/** One item of an answer. Its words come in pieces. */
const partsOf = (
  item: ReturnType<typeof answerOf> | ReturnType<typeof think>,
  output_index: number,
) => {
  const whole = { ...item, id: `item_${crypto.randomUUID()}` };
  const place = { item_id: whole.id, output_index };
  const piece = (type: string, text: string, where: object) =>
    piecesOf(text).map((delta) => ({ type, ...place, ...where, delta }));
  const thought = { summary_index: 0 };

  return [
    { type: "response.output_item.added", output_index, item: whole },
    ...("summary" in item
      ? item.summary.flatMap(({ text }) => [
          { type: "response.reasoning_summary_part.added", ...place, ...thought },
          ...piece("response.reasoning_summary_text.delta", text, thought),
        ])
      : []),
    ...("content" in item
      ? item.content.flatMap(({ text }) =>
          piece("response.output_text.delta", text, { content_index: 0 }),
        )
      : []),
    { type: "response.output_item.done", output_index, item: whole },
  ];
};

const streamOf = (items: readonly Parameters<typeof partsOf>[0][], { pace, more }: Way) => {
  const id = `resp_${crypto.randomUUID()}`;
  const usage = {
    input_tokens: 3210 + more,
    input_tokens_details: { cached_tokens: 3000 + more },
    output_tokens: 40,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 3250 + more,
  };
  const events = [
    { type: "response.created", response: { id } },
    ...items.flatMap(partsOf),
    { type: "response.completed", response: { id, usage } },
  ];
  return sendParts(events, pace);
};

export const makeCodexModel = () => {
  const asked: z.infer<typeof bodyShape>[] = [];
  const keys = new Set<string>();
  const paths = new Set<string>();
  let full = 0;
  const refused = new Set<string>();

  const server = serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      paths.add(new URL(request.url).pathname);
      const key = request.headers.get("authorization") ?? "";
      keys.add(key);
      if (refused.has(key)) {
        return Response.json({ error: { message: "Invalid sign-in." } }, { status: 401 });
      }
      const body = bodyShape.parse(await request.json());
      asked.push(body);
      if (full) {
        const error = { type: "usage_limit_reached", message: "Full.", resets_at: full };
        return Response.json({ error }, { status: 429 });
      }

      const { steps, done } = placeIn(body.input);
      const step = steps[done] ?? "";
      await Bun.sleep(step.startsWith("slowly") ? 1000 : 0);
      const [verb, ...thought] = step.split(" ");
      const thinks = [think(thought.join(" ")), say("I know.")];
      return streamOf(verb === "think" ? thinks : [answerOf(step)], wayOf(step));
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    /** Each call that the agent made. */
    asked,
    /** All words in its last call. */
    heard: () => (asked.at(-1)?.input ?? []).flatMap(wordsOf).join("\n"),
    keys,
    paths,
    /** This account ended. */
    refuse: (key: string) => void refused.add(key),
    /** From now on the plan is full, until this second. */
    fill: (until: number) => {
      full = until;
    },
    close: () => server.stop(true),
  };
};
