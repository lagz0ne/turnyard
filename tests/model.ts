import { serve } from "bun";
import { z } from "zod/mini";

// A model that costs nothing: it plays the script in the task, for the real Claude Code. So a test
// needs no account and no network.
//
//   script: run touch a; both touch b & touch c; ask Which one? | red | blue; say Bye
//   script: back sleep 1; helper Look | run ls, say Found; say Bye

const block = z.looseObject({ type: z.string(), text: z.optional(z.string()) });

const choiceShape = z.object({ label: z.string() });

const messageShape = z.object({
  role: z.string(),
  content: z.union([z.string(), z.array(block)]),
});

const bodyShape = z.object({
  model: z.string(),
  tools: z.optional(z.array(z.looseObject({ name: z.optional(z.string()) }))),
  messages: z.array(messageShape),
  system: z.optional(z.unknown()),
});

type Message = z.infer<typeof messageShape>;

const blocksOf = ({ content }: Message) =>
  typeof content === "string" ? [{ type: "text", text: content }] : content;

const START = "script: ";

/** How a fresh session reads the next step that it gets. */
const NEXT = "as you wrote it down:\n- script: ";

/** The last script of a text. In the first words of a fresh session, the next step is the one to do. */
export const lineIn = (text: string) => {
  const [, next = ""] = text.split(NEXT);
  const script = next || text.slice(text.lastIndexOf(START) + START.length);
  return script.split("\n")[0] ?? "";
};

/** The steps of the last script, and how many of them the messages show as done. */
const placeIn = (messages: readonly Message[]) => {
  const at = messages.findLastIndex(
    (one) => one.role === "user" && blocksOf(one).some(({ text }) => text?.includes(START)),
  );
  const found = messages.slice(at, at + 1).flatMap(blocksOf);

  const text = found.findLast((one) => one.text?.includes(START))?.text ?? "";
  const line = lineIn(text);

  // After a cut, the program writes an answer of its own behind the call that did not end.
  const own = (one: Message) => blocksOf(one).some(({ text }) => text === "No response requested.");
  const said = messages.slice(at + 1).filter((one) => one.role === "assistant");
  const done = said.filter((one) => !own(one)).length;
  return { steps: line.split(";").map((step) => step.trim()), done };
};

type Use = { readonly name: string; readonly input: unknown };

const bash = (command: string, run_in_background?: boolean): Use => ({
  name: "Bash",
  input: { command, description: "Runs", run_in_background },
});

/** give run ls, say Found & @b say Two: work for a new thread, and for the thread b. `@b!` says it
 * at once. */
export const shareOf = (rest: string) => ({
  tasks: rest.split("&").map((one) => {
    const [, thread, now, text = ""] = /^(?:@([^\s!]+)(!)? )?(.*)$/.exec(one.trim()) ?? [];
    const delivery = now ? "immediate" : "queued";
    return { text: START + text.replaceAll(", ", "; "), role: "agent", thread, delivery };
  }),
  back: "all",
});

/** The steps that it hands on. */
export const nextOf = (rest: string) => ({ next: START + rest.replaceAll(", ", "; ") });

/** What the model answers at this step. */
const answerOf = (step: string): { thought?: string; text: string; uses: readonly Use[] } => {
  const [verb = "", ...words] = step.split(" ");
  const rest = words.join(" ");
  switch (verb) {
    case "run":
    case "fill":
      return { text: "I run it.", uses: [bash(rest)] };
    case "both":
      return { text: "I run both.", uses: rest.split("&").map((one) => bash(one.trim())) };
    case "back":
      return { text: "It runs beside me.", uses: [bash(rest, true)] };
    case "helper":
    case "helpers": {
      // helper Look | run ls, say Found: one that the agent waits for. `helpers` run beside it.
      const uses = rest.split("&").map((one) => {
        const [description = "", steps = ""] = one.split("|").map((part) => part.trim());
        const prompt = START + steps.replaceAll(", ", "; ");
        const run_in_background = verb === "helpers";
        return { name: "Agent", input: { description, prompt, run_in_background } };
      });
      return { text: "I get help.", uses };
    }
    case "give":
      return { text: "", uses: [{ name: "mcp__turnyard__delegate", input: shareOf(rest) }] };
    // handoff run ls, say Bye: these steps are for its next session.
    case "handoff":
      return { text: "", uses: [{ name: "mcp__turnyard__handoff", input: nextOf(rest) }] };
    case "look":
      return { text: "", uses: [{ name: "mcp__turnyard__read", input: { thread: rest } }] };
    // use tracker__add {"title":"x"}: a tool of another server.
    case "use": {
      const [name = "", ...input] = words;
      return {
        text: "",
        uses: [{ name: `mcp__turnyard__${name}`, input: JSON.parse(input.join(" ") || "{}") }],
      };
    }
    case "skill":
      return { text: "", uses: [{ name: "Skill", input: { skill: rest } }] };
    case "write": {
      const [file_path = "", ...content] = words;
      return {
        text: "",
        uses: [{ name: "Write", input: { file_path, content: content.join(" ") } }],
      };
    }
    case "ask": {
      const questions = rest.split("&").map((one) => {
        const [question = "", ...choices] = one.split("|").map((part) => part.trim());
        const options = choices.map((choice) => {
          const [label = "", description = ""] = choice.split("=");
          return { label, description };
        });
        return { question, header: "Choice", options, multiSelect: false };
      });
      return { text: "", uses: [{ name: "AskUserQuestion", input: { questions } }] };
    }
    case "think":
      return { thought: rest, text: "I know.", uses: [] };
    case "slowly":
    case "spell":
    default:
      return { text: rest || "Done.", uses: [] };
  }
};

/** Each agent has its own name for a tool, and its own fields. So the script can stay the same. */
const fitTo = (names: readonly string[], { name, input }: Use): Use => {
  const has = (end: string) => names.find((one) => one.toLowerCase().endsWith(end.toLowerCase()));
  if (names.includes(name)) return { name, input };
  if (name !== "AskUserQuestion") {
    return { name: has(name.replace("mcp__turnyard_", "turnyard")) ?? name, input };
  }

  const { questions } = z
    .object({
      questions: z.array(z.looseObject({ question: z.string(), options: z.array(choiceShape) })),
    })
    .parse(input);
  const [first] = questions;
  const choices = first?.options.map(({ label }) => label);
  return { name: has("turnyard_ask") ?? name, input: { question: first?.question, choices } };
};

/** An answer of a model, each part on its own. With `pace`, they come one after the other. */
export const sendParts = (events: readonly { readonly type: string }[], pace: number) => {
  const text = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(out) {
      for (const one of events) {
        out.enqueue(text.encode(`event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`));
        if (pace) await Bun.sleep(pace);
      }
      out.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
};

/** An answer in the form of OpenAI, which most providers have. */
export const sendChunks = (deltas: readonly object[], finish_reason: string, read: number) => {
  const usage = {
    prompt_tokens: read,
    completion_tokens: 20,
    total_tokens: read + 20,
    prompt_tokens_details: { cached_tokens: 60 },
  };
  const choices = [
    ...deltas.map((delta) => ({ choices: [{ index: 0, delta, finish_reason: null }] })),
    { choices: [{ index: 0, delta: {}, finish_reason }], usage },
  ];
  const lines = choices.map((one) => {
    const chunk = { id: "c", object: "chat.completion.chunk", created: 1, model: "m", ...one };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  const headers = { "content-type": "text/event-stream" };
  return new Response(`${lines.join("")}data: [DONE]\n\n`, { headers });
};

/** The pace of `spell`: a model that writes word by word. */
export const SPELL = 100;

/** The pieces of a text. */
export const piecesOf = (text: string) => text.match(/\S+\s*/g) ?? [];

export type Way = {
  readonly pace: number;
  /** So many tokens more are in the session now. */
  readonly more: number;
};

const WAY = { pace: 0, more: 0 };

/** `fill ls`: the same as `run`, and the session is long now. */
export const wayOf = (step: string): Way => ({
  pace: step.startsWith("spell") ? SPELL : 0,
  more: step.startsWith("fill") ? 9000 : 0,
});

const streamOf = (
  model: string,
  { thought, text, uses }: ReturnType<typeof answerOf>,
  { pace, more }: Way = WAY,
) => {
  const pieces = pace ? piecesOf(text) : [text];
  const blocks = [
    ...(thought
      ? [
          {
            start: { type: "thinking", thinking: "", signature: "" },
            deltas: [
              ...piecesOf(thought).map((thinking) => ({ type: "thinking_delta", thinking })),
              { type: "signature_delta", signature: "c2lnbmVk" },
            ],
          },
        ]
      : []),
    ...(text
      ? [
          {
            start: { type: "text", text: "" },
            deltas: pieces.map((piece) => ({ type: "text_delta", text: piece })),
          },
        ]
      : []),
    ...uses.map(({ name, input }) => ({
      start: {
        type: "tool_use",
        id: `toolu_${crypto.randomUUID().replaceAll("-", "")}`,
        name,
        input: {},
      },
      deltas: [{ type: "input_json_delta", partial_json: JSON.stringify(input) }],
    })),
  ];
  const usage = {
    input_tokens: 10,
    cache_creation_input_tokens: 200,
    cache_read_input_tokens: 3000 + more,
    output_tokens: 1,
  };
  const events = [
    {
      type: "message_start",
      message: {
        id: `msg_${crypto.randomUUID()}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    },
    ...blocks.flatMap(({ start, deltas }, index) => [
      { type: "content_block_start", index, content_block: start },
      ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: uses.length ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 40 },
    },
    { type: "message_stop" },
  ];
  return sendParts(events, pace);
};

const chatShape = z.object({
  model: z.string(),
  tools: z.optional(z.array(z.object({ function: z.object({ name: z.string() }) }))),
  messages: z.array(
    z.looseObject({
      role: z.string(),
      content: z.optional(z.nullable(z.union([z.string(), z.array(block)]))),
    }),
  ),
});

/** A call in the form of OpenAI, as Claude would read it. */
const readChat = (call: unknown): z.infer<typeof bodyShape> => {
  const { model, tools = [], messages } = chatShape.parse(call);
  const own = messages.flatMap(({ role, content }) => {
    if (role === "system") return [];
    return [{ role: role === "tool" ? "user" : role, content: content ?? "" }];
  });
  const system = messages.find(({ role }) => role === "system")?.content;
  return { model, tools: tools.map((one) => one.function), messages: own, system };
};

const chatOf = ({ thought, text, uses }: ReturnType<typeof answerOf>) => {
  const tool_calls = uses.map(({ name, input }, index) => {
    const said = { name, arguments: JSON.stringify(input) };
    return { index, id: crypto.randomUUID(), type: "function", function: said };
  });
  const deltas = [
    ...(thought ? [{ reasoning_content: thought }] : []),
    ...(text ? [{ content: text }] : []),
    ...(uses.length ? [{ tool_calls }] : []),
  ];
  return sendChunks(deltas, uses.length ? "tool_calls" : "stop", 100);
};

type Read = {
  readonly body: z.infer<typeof bodyShape>;
  readonly tell: (said: ReturnType<typeof answerOf>, way: Way) => Response;
};

/** Both forms of a call, by the address. */
const reads: Readonly<Record<string, (call: unknown) => Read>> = {
  "/v1/messages": (call) => {
    const body = bodyShape.parse(call);
    return { body, tell: (said, way) => streamOf(body.model, said, way) };
  },
  "/v1/chat/completions": (call) => ({ body: readChat(call), tell: (said) => chatOf(said) }),
};

/** A model that takes its time over its last words: `slowly Bye`. */
const thinkOver = (step: string) => Bun.sleep(step.startsWith("slowly") ? 1000 : 0);

const keyOf = ({ headers }: Request) =>
  headers.get("x-api-key") ?? headers.get("authorization") ?? "";

/** What the provider says to an account that ended or that is full. */
const troubleOf = (refused: boolean, until?: number) => {
  if (refused) {
    const error = { type: "authentication_error", message: "Invalid sign-in." };
    return Response.json({ type: "error", error }, { status: 401 });
  }
  if (until === undefined) return undefined;
  const headers = {
    "x-should-retry": "false",
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-reset": String(until),
  };
  const error = { type: "rate_limit_error", message: "Full." };
  return Response.json({ type: "error", error }, { status: 429, headers });
};

export const makeModel = () => {
  const asked: z.infer<typeof bodyShape>[] = [];
  const keys = new Set<string>();
  const refused = new Set<string>();
  /** Until when a plan is full, in seconds. */
  const plans = new Map<string, number>();
  let full = 0;

  const server = serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const read = reads[new URL(request.url).pathname];
      if (!read) return Response.json({ input_tokens: 1 });

      const { body, tell } = read(await request.json());
      const key = keyOf(request);
      keys.add(key);
      const trouble = troubleOf(refused.has(key), plans.get(key));
      if (trouble) return trouble;
      // Small calls of the program itself, such as one for a title, have no tools.
      const names = (body.tools ?? []).flatMap(({ name }) => name ?? []);
      if (!names.some((name) => name.toLowerCase() === "bash")) {
        return streamOf(body.model, { text: "Fine.", uses: [] });
      }

      asked.push(body);
      const { steps, done } = placeIn(body.messages);
      if (full > 0) {
        full -= 1;
        return Response.json(
          { type: "error", error: { type: "rate_limit_error", message: "Full." } },
          { status: 429, headers: { "x-should-retry": "false" } },
        );
      }
      const step = steps[done] ?? "";
      await thinkOver(step);
      const { uses, ...said } = answerOf(step);
      const fit = uses.map((use) => fitTo(names, use));
      return tell({ ...said, uses: fit }, wayOf(step));
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    /** Each call that the agent made. */
    asked,
    /** All words in its last call. */
    heard: () =>
      (asked.at(-1)?.messages ?? [])
        .flatMap(blocksOf)
        .map(({ text }) => text ?? "")
        .join("\n"),
    keys,
    /** This account ended. */
    refuse: (key: string) => void refused.add(key),
    /** This plan is full, until this second. */
    fillPlan: (key: string, until: number) => void plans.set(key, until),
    /** The next calls get "too many". */
    fill: (calls: number) => {
      full = calls;
    },
    close: () => server.stop(true),
  };
};
