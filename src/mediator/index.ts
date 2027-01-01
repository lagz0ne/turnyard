import {
  Client,
  ProtocolError,
  StreamableHTTPClientTransport,
  type Tool,
} from "@modelcontextprotocol/client";
import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { usedSlot } from "@/records/shape";
import type { Acted } from "@/thread/change";
import type { Effect } from "@/thread/shapes";

import { JOINT, type Offer, resultShape, type Servers, type Used } from "./shapes";

// The door to the MCP servers of other people. An agent never talks to one: it calls a tool of ours,
// and the mediator looks at your rule, adds the sign-in and makes the call. It runs only at the server.

const serversSlot = tag<Servers>({ label: "mediator.servers" });

/** Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "mediator.wire" });

const keySlot = tag<Operation.Handle<Promise<string | undefined>, { name: string }>>({
  label: "mediator.key",
});

/** A server that does not answer in this time does not work. A machine of ours waits 15 seconds. */
const SLOW = 12_000;

/** A line to one server. Who opens it closes it. */
const connect = operation({
  label: "mediator.connect",
  input: z.object({ name: z.string(), until: z.instanceof(AbortSignal) }),
  depends: { servers: serversSlot.required, wire: wire.required, key: keySlot.required },
  run: async ({ servers, wire, key }, { input: { name, until } }) => {
    const { url = "" } = servers[name] ?? {};
    const token = await key.run({ input: { name } });
    const sent: number[] = [];
    const client = new Client({ name: "turnyard", version: "1" });

    const line = new StreamableHTTPClientTransport(new URL(url), {
      fetch: async (...call) => {
        const got = await wire(...call);
        sent.push(got.status);
        return got;
      },
      requestInit: { signal: until, headers: token ? { authorization: `Bearer ${token}` } : {} },
    });
    try {
      await client.connect(line, { signal: until });
      return client;
    } catch (cause) {
      await client.close();
      const refused = sent.some((status) => status === 401 || status === 403);
      const why = refused
        ? `${name} does not take the sign-in. Run: turnyard login ${name} --server`
        : `${name} does not answer.`;
      throw new Error(why, { cause });
    }
  },
});

/** The tools that a server has. */
const toolsOf = operation({
  label: "mediator.toolsOf",
  input: z.object({ name: z.string() }),
  depends: { connect },
  run: async ({ connect }, { input: { name }, signal }): Promise<Tool[]> => {
    const until = AbortSignal.any([signal, AbortSignal.timeout(SLOW)]);
    const client = await connect.run({ input: { name, until } });
    try {
      return (await client.listTools(undefined, { signal: until })).tools;
    } finally {
      await client.close();
    }
  },
});

/** What each server has, as long as this program runs: an agent sees the same list each time. */
const known = resource({
  label: "mediator.known",
  factory: () => new Map<string, readonly Tool[]>(),
});

/** The tools of one server that your rules name. */
const offerOne = operation({
  label: "mediator.offerOne",
  input: z.object({ name: z.string() }),
  depends: { servers: serversSlot.required, known, toolsOf },
  run: async ({ servers, known, toolsOf }, { input: { name }, log }): Promise<Offer[]> => {
    const got = known.get(name) ?? (await toolsOf.settle({ input: { name } }));
    if ("status" in got && got.status !== "success") {
      log.warn("mediator: a server gives no tools", { name });
      return [];
    }

    const all = "status" in got ? got.value : got;
    known.set(name, all);
    const { tools = {} } = servers[name] ?? {};
    return all
      .filter((tool) => Object.hasOwn(tools, tool.name))
      .map(({ name: tool, description = "", inputSchema }) => ({
        name: `${name}${JOINT}${tool}`,
        description: `From ${name}. ${tools[tool] === "ask" ? "The person must say yes to each call. " : ""}${description}`,
        inputSchema,
      }));
  },
});

/** All tools of other servers for the agents of a project. */
const offer = operation({
  label: "mediator.offer",
  input: z.object({ project: z.string() }),
  depends: { servers: serversSlot.required, offerOne },
  run: async ({ servers, offerOne }, { input: { project } }): Promise<Offer[]> => {
    const mine = Object.entries(servers).filter(([, { projects }]) => projects.includes(project));
    const all = await Promise.all(mine.map(([name]) => offerOne.run({ input: { name } })));
    return all.flat();
  },
});

const calledShape = z.object({
  project: z.string(),
  server: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()),
});

/** Your rule for a tool, in this project. None: nobody may call it. */
const ruleOf = operation({
  label: "mediator.ruleOf",
  input: z.pick(calledShape, { project: true, server: true, tool: true }),
  depends: { servers: serversSlot.required },
  run: ({ servers }, { input: { project, server, tool } }) => {
    const known = Object.hasOwn(servers, server) ? servers[server] : undefined;
    if (!known?.projects.includes(project)) return undefined;
    return Object.hasOwn(known.tools, tool) ? known.tools[tool] : undefined;
  },
});

/** Makes the call. A throw: nobody knows if it happened. */
const callTool = operation({
  label: "mediator.callTool",
  input: calledShape,
  depends: { connect, used: usedSlot.required },
  run: async ({ connect, used }, { input: { project, server, tool, args }, signal }) => {
    used.run({ input: { what: `${server} ${tool}`, by: `project ${project}` } });
    const until = AbortSignal.any([signal, AbortSignal.timeout(SLOW)]);
    const line = await connect.settle({ input: { name: server, until } });
    if (line.status !== "success") {
      const { message } = z.object({ message: z.string() }).parse("error" in line && line.error);
      return { kind: "no", why: message } as const;
    }

    const client = line.value;
    try {
      const got = await client.callTool({ name: tool, arguments: args }, { signal: until });
      const { content, isError = false } = got;
      return { kind: "result", result: resultShape.parse({ content, isError }) } as const;
    } catch (error) {
      // The server itself said no.
      if (error instanceof ProtocolError) return { kind: "no", why: error.message } as const;
      throw error;
    } finally {
      await client.close();
    }
  },
});

/** An agent calls a tool of another server. */
const use = operation({
  label: "mediator.use",
  input: z.object({
    project: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    /** You must say yes to each call, also when your rule needs no question. */
    ask: z.optional(z.boolean()),
  }),
  depends: { ruleOf, callTool },
  run: async ({ ruleOf, callTool }, { input: { project, name, args, ask } }): Promise<Used> => {
    const [server = "", ...rest] = name.split(JOINT);
    const call = { project, server, tool: rest.join(JOINT), args };
    const rule = ruleOf.run({ input: call });
    switch (rule && ask ? "ask" : rule) {
      case "yes": {
        const got = await callTool.settle({ input: call });
        if (got.status === "success") return got.value;
        return { kind: "no", why: `${server} gave no answer. The call may have happened.` };
      }
      case "ask": {
        const input = JSON.stringify(args);
        const data = JSON.stringify(call);
        return { kind: "ask", call: { name: `${server} ${call.tool}`, input, data } };
      }
      case undefined:
        return { kind: "no", why: `There is no tool "${name}" here.` };
    }
  },
});

/** You said yes. The rule counts at this moment, not the one of before. */
const act = operation({
  label: "mediator.act",
  input: z.custom<Effect>(),
  depends: { servers: serversSlot.required, ruleOf, callTool },
  run: async (deps, { input: { name, data = "" } }): Promise<Acted | undefined> => {
    const [server = ""] = name.split(" ");
    if (!Object.hasOwn(deps.servers, server)) return undefined;

    const call = calledShape.parse(JSON.parse(data));
    if (!deps.ruleOf.run({ input: call })) return { end: "failed", text: "It is not allowed now." };
    const got = await deps.callTool.run({ input: call });
    if (got.kind === "no") return { end: "failed", text: got.why };

    const { content, isError } = got.result;
    const text = content.map((one) => ("text" in one ? String(one.text) : `(${one.type})`));
    return { end: isError ? "failed" : "done", text: text.join("\n") };
  },
});

/** For the look at this machine: what each server has, and which of your rules fit nothing. */
const look = operation({
  label: "mediator.look",
  input: z.object({ name: z.string() }),
  depends: { servers: serversSlot.required, toolsOf },
  run: async ({ servers, toolsOf }, { input: { name } }) => {
    const all = (await toolsOf.run({ input: { name } })).map((tool) => tool.name);
    const mine = Object.keys(servers[name]?.tools ?? {});
    const none = mine.filter((tool) => !all.includes(tool));
    if (none.length) {
      throw new Error(`It has no ${none.join(", ")}. It has: ${all.join(", ")}.`);
    }
    return `${mine.length} of its ${all.length} tools`;
  },
});

const list = operation({
  label: "mediator.list",
  depends: { servers: serversSlot.required },
  run: ({ servers }) => Object.keys(servers),
});

export const mediator = capsule({
  label: "mediator",
  config: {
    servers: serversSlot.required,
    wire: wire.required,
    /** The sign-in for a server. */
    key: keySlot.required,
    used: usedSlot.required,
  },
  exports: { offer, use, act, look, list },
});
