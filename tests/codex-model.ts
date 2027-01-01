import { serve } from "bun";
import { z } from "zod/mini";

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
  const line = text.slice(text.lastIndexOf(START) + START.length).split("\n")[0] ?? "";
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

const streamOf = (item: ReturnType<typeof answerOf>) => {
  const id = `resp_${crypto.randomUUID()}`;
  const whole = { ...item, id: `item_${crypto.randomUUID()}` };

  const usage = {
    input_tokens: 3210,
    input_tokens_details: { cached_tokens: 3000 },
    output_tokens: 40,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 3250,
  };
  const events = [
    { type: "response.created", response: { id } },
    { type: "response.output_item.added", output_index: 0, item: whole },
    { type: "response.output_item.done", output_index: 0, item: whole },
    { type: "response.completed", response: { id, usage } },
  ];
  const frames = events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`);
  return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
};

export const makeCodexModel = () => {
  const asked: z.infer<typeof bodyShape>[] = [];
  const keys = new Set<string>();
  const paths = new Set<string>();
  let full = 0;

  const server = serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      paths.add(new URL(request.url).pathname);
      keys.add(request.headers.get("authorization") ?? "");
      const body = bodyShape.parse(await request.json());
      asked.push(body);
      if (full) {
        const error = { type: "usage_limit_reached", message: "Full.", resets_at: full };
        return Response.json({ error }, { status: 429 });
      }

      const { steps, done } = placeIn(body.input);
      const step = steps[done] ?? "";
      await Bun.sleep(step.startsWith("slowly") ? 1000 : 0);
      return streamOf(answerOf(step));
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
    /** From now on the plan is full, until this second. */
    fill: (until: number) => {
      full = until;
    },
    close: () => server.stop(true),
  };
};
