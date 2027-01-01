import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { CHILDREN } from "@/thread/numbers";
import { type Call, shareShape } from "@/thread/shapes";

import type { Caller, Told } from "./wishes";

// Our own tools for an agent, over MCP: each agent can call them in the same way. There is one. It
// gives work to other threads. The gate knows by the pass whose call it is.

const agentsSlot = tag<Operation.Handle<Promise<string[]>, { project: string }>>({
  label: "tools.agents",
});

const wishSlot = tag<Operation.Handle<Promise<Told>, { thread: string; call: Call }>>({
  label: "tools.wish",
});

/** What an agent reads about the tool. */
const describe = operation({
  label: "tools.describe",
  input: z.object({ agents: z.array(z.string()) }),
  run: (_, { input: { agents } }) => ({
    name: "send",
    description:
      "Gives parts of your work to new threads. Each one is an agent with its own copy of your files as they are now, and it works at the same time as you. Use it for parts that are large and do not need each other; for a small one, do it here. The thread knows nothing but its text, so write all that it needs. The person may have to say yes first. You do not wait for the threads: end your turn, and their results come to you as a new task.",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: CHILDREN,
          items: {
            type: "object",
            properties: {
              text: { type: "string", description: "The whole task, in plain words." },
              agent: { type: "string", enum: agents, description: "None: the same as you." },
            },
            required: ["text"],
            additionalProperties: false,
          },
        },
        back: {
          type: "string",
          enum: ["all", "each", "no"],
          description:
            "How the results come: all in one task when the last thread is done (the usual one), each one at once, or not at all.",
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  }),
});

const callShape = z.object({
  name: z.literal("send"),
  arguments: z.extend(shareShape, { back: z._default(shareShape.shape.back, "all") }),
});

type Result = { readonly content: { type: "text"; text: string }[]; readonly isError: boolean };

const resultOf = operation({
  label: "tools.resultOf",
  input: z.object({ text: z.string(), good: z.boolean() }),
  run: (_, { input: { text, good } }): Result => ({
    content: [{ type: "text", text }],
    isError: !good,
  }),
});

/** The agent calls the tool. None: its run is over. */
const callSend = operation({
  label: "tools.callSend",
  input: z.object({ params: z.unknown(), thread: z.custom<Caller>() }),
  depends: { agents: agentsSlot.required, wish: wishSlot.required, resultOf },
  run: async ({ agents, wish, resultOf }, { input: { params, thread } }) => {
    const call = z.safeParse(callShape, params);
    if (!call.success) {
      return resultOf.run({ input: { text: z.prettifyError(call.error), good: false } });
    }

    const share = call.data.arguments;
    const known = await agents.run({ input: { project: thread.project } });
    const other = share.tasks.find(({ agent }) => agent !== undefined && !known.includes(agent));
    if (other) {
      const text = `There is no agent "${other.agent}" here. There is: ${known.join(", ")}.`;
      return resultOf.run({ input: { text, good: false } });
    }

    const input = share.tasks.length === 1 ? "1 task" : `${share.tasks.length} tasks`;
    const told = await wish.run({
      input: { thread: thread.id, call: { name: "send", input, share } },
    });
    if (!told) return undefined;
    return resultOf.run({ input: { text: told.text, good: told.end === "done" } });
  },
});

const askShape = z.object({
  id: z.optional(z.union([z.string(), z.number()])),
  method: z.string(),
  params: z.optional(z.unknown()),
});

const helloShape = z.object({ protocolVersion: z.string() });

/** What one message gets. None: no answer comes any more. */
const reply = operation({
  label: "tools.reply",
  input: z.object({ said: askShape, thread: z.custom<Caller>() }),
  depends: { agents: agentsSlot.required, describe, callSend },
  run: async ({ agents, describe, callSend }, { input: { said, thread } }) => {
    const { method, params } = said;
    switch (method) {
      case "initialize":
        return {
          result: {
            // We use only what each version has.
            protocolVersion: helloShape.parse(params).protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "turnyard", version: "1" },
          },
        };
      case "ping":
        return { result: {} };
      case "tools/list": {
        const known = await agents.run({ input: { project: thread.project } });
        return { result: { tools: [describe.run({ input: { agents: known } })] } };
      }
      case "tools/call": {
        const result = await callSend.run({ input: { params, thread } });
        return result && { result };
      }
      default:
        return { error: { code: -32601, message: `There is no "${method}" here.` } };
    }
  },
});

/** One call from a container. */
const serve = operation({
  label: "tools.serve",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    answer: z.custom<ServerResponse>(),
    thread: z.custom<Caller>(),
  }),
  depends: { reply },
  run: async ({ reply }, { input: { ask, answer, thread } }) => {
    if (ask.method !== "POST") return void answer.writeHead(405, { allow: "POST" }).end();

    const said = askShape.parse(JSON.parse(await text(ask)));
    if (said.id === undefined) return void answer.writeHead(202).end();

    const got = await reply.run({ input: { said, thread } });
    // Its container ends now, and this call with it.
    if (!got) return;
    answer.writeHead(200, { "content-type": "application/json" });
    answer.end(JSON.stringify({ jsonrpc: "2.0", id: said.id, ...got }));
  },
});

export const tools = capsule({
  label: "tools",
  config: {
    /** The agents that the accounts of a project can pay. */
    agents: agentsSlot.required,
    /** Asks the run of a thread, and waits for what comes of it. */
    wish: wishSlot.required,
  },
  exports: { serve },
});
