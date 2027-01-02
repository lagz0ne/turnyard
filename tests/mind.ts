import type { Coder } from "@/host/accounts";

import { sendChunks, sendParts } from "./model";

// A model that gives the answers of a list, one for each call. It costs nothing. It speaks as Claude
// does, or as most other models do.

type Block =
  | { readonly text: string }
  | { readonly thought: string }
  | { readonly summary: string }
  | { readonly name: string; readonly input: unknown };

export type Answer = {
  readonly blocks: readonly Block[];
  /** Why it stops. None: it wants its calls, or it is done. */
  readonly why?: string;
  /** So much it read, in tokens. */
  readonly read?: number;
};

const partsOf = (block: Block, id: string) => {
  if ("text" in block) {
    return {
      start: { type: "text", text: "" },
      deltas: [{ type: "text_delta", text: block.text }],
    };
  }
  if ("thought" in block) {
    return {
      start: { type: "thinking", thinking: "", signature: "" },
      deltas: [
        { type: "thinking_delta", thinking: block.thought },
        { type: "signature_delta", signature: "c2lnbmVk" },
      ],
    };
  }
  if ("summary" in block) {
    return {
      start: { type: "compaction", content: null },
      deltas: [{ type: "compaction_delta", content: block.summary }],
    };
  }
  return {
    start: { type: "tool_use", id, name: block.name, input: {} },
    deltas: [{ type: "input_json_delta", partial_json: JSON.stringify(block.input) }],
  };
};

const WHY: Readonly<Record<string, string>> = {
  max_tokens: "length",
  refusal: "content_filter",
};

/** The same answer, in the form of OpenAI. */
const sayAsOthers = ({ blocks, why, read = 100 }: Answer, count: number) => {
  const calls = blocks.filter((block) => "name" in block);
  const usual = calls.length ? "tool_calls" : "stop";

  const deltas = blocks.flatMap((block): object[] => {
    if ("text" in block) return [{ content: block.text }];
    if ("thought" in block) return [{ reasoning_content: block.thought }];

    if (!("name" in block)) return [];

    const index = calls.indexOf(block);
    const id = `call_${count}_${index}`;
    const said = typeof block.input === "string" ? block.input : JSON.stringify(block.input);

    return [
      { tool_calls: [{ index, id, type: "function", function: { name: block.name } }] },
      { tool_calls: [{ index, function: { arguments: said.slice(0, 5) } }] },
      { tool_calls: [{ index, function: { arguments: said.slice(5) } }] },
    ];
  });

  return sendChunks(deltas, why ? (WHY[why] ?? why) : usual, read);
};

const sayAll = ({ blocks, why }: Answer, count: number) => {
  const usage = {
    input_tokens: 10,
    cache_creation_input_tokens: 200,
    cache_read_input_tokens: 3000,
    output_tokens: 1,
  };

  const message = {
    id: `msg_${count}`,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage,
  };

  const calls = blocks.some((block) => "name" in block);
  const stop_reason = why ?? (calls ? "tool_use" : "end_turn");

  const events = [
    { type: "message_start", message },
    ...blocks.flatMap((block, index) => {
      const { start, deltas } = partsOf(block, `toolu_${count}_${index}`);
      return [
        { type: "content_block_start", index, content_block: start },
        ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
        { type: "content_block_stop", index },
      ];
    }),
    {
      type: "message_delta",
      delta: { stop_reason, stop_sequence: null },
      usage: { output_tokens: 40 },
    },
    { type: "message_stop" },
  ];
  return sendParts(events, 0);
};

/** `asked` has each call, as the provider reads it. */
export const makeMind = (answers: readonly (Answer | Response)[], calls: Coder = "claude") => {
  const say = calls === "claude" ? sayAll : sayAsOthers;
  const paths: string[] = [];
  const asked: unknown[] = [];
  const heads: Headers[] = [];

  const answer = async (ask: Request) => {
    asked.push(await ask.json());
    paths.push(new URL(ask.url).pathname);
    heads.push(ask.headers);

    const next = answers[asked.length - 1];
    if (!next) return new Response("There is no answer left.", { status: 400 });
    return next instanceof Response ? next : say(next, asked.length);
  };
  return { asked, heads, paths, answer };
};
