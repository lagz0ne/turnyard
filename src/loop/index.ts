import {
  agent,
  type ContentBlock,
  type McpServer,
  methods,
  PROTOCOL_VERSION,
  type PromptResponse,
  RequestError,
  type SessionConfigOption,
  type SessionUpdate,
  type Stream,
  type ToolCallContent,
} from "@agentclientprotocol/sdk";
import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { rules } from "./rules";
import { patience, work } from "./shell";
import { dir, makeStory, openStory, type Story } from "./story";
import { model, type Over, provider, turn, type Word } from "./talk";
import { type Gave, type Kit, openKit, type Server, wire } from "./tools";

// Our own small agent. It speaks ACP as each other agent does, so nothing else in Turnyard knows it.
// It runs in the container of its thread, and has only a pass for the gate.

const version = tag<string>({ label: "loop.version" });

/** The number that JSON-RPC has for a fault inside. */
const FAILED = -32603;

/** A session that is open now. */
type Open = { readonly story: Story; readonly kit: Kit; stop: AbortController };

const sessions = resource({
  label: "loop.sessions",
  factory: (_, { defer }) => {
    const all = new Map<string, Open>();
    defer(async () => {
      for (const { kit } of all.values()) await kit.close();
    });
    return all;
  },
});

/** The servers of tools that we can use. */
const serversOf = operation({
  label: "loop.serversOf",
  input: z.object({ all: z.custom<readonly McpServer[]>() }),
  run: (_, { input: { all } }): Server[] =>
    all.flatMap((one) =>
      "type" in one && one.type === "http"
        ? [{ name: one.name, url: one.url, headers: one.headers }]
        : [],
    ),
});

const textOf = operation({
  label: "loop.textOf",
  input: z.object({ blocks: z.custom<readonly ContentBlock[]>() }),
  run: (_, { input: { blocks } }) =>
    blocks.flatMap((block) =>
      block.type === "text" ? [{ type: "text" as const, text: block.text }] : [],
    ),
});

/** What a call gave, as ACP says it. */
const contentOf = operation({
  label: "loop.contentOf",
  input: z.object({ gave: z.custom<Gave>(), path: z.string() }),
  run: (_, { input: { gave, path } }): ToolCallContent[] =>
    gave.now === undefined
      ? [{ type: "content", content: { type: "text", text: gave.text } }]
      : [{ type: "diff", path, oldText: gave.was ?? null, newText: gave.now }],
});

/** A word of the loop, as ACP says it. */
const updateOf = operation({
  label: "loop.updateOf",
  input: z.object({ word: z.custom<Word>() }),
  depends: { contentOf },
  run: ({ contentOf }, { input: { word } }): SessionUpdate => {
    switch (word.kind) {
      case "text": {
        const content = { type: "text" as const, text: word.text };
        return { sessionUpdate: "agent_message_chunk", messageId: word.id, content };
      }
      case "thought":
        return {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: word.text },
        };
      case "call":
        return {
          sessionUpdate: "tool_call",
          toolCallId: word.use.id,
          title: word.shown.title,
          kind: word.shown.kind,
          status: "in_progress",
          rawInput: word.use.input,
        };
      case "gave":
        return {
          sessionUpdate: "tool_call_update",
          toolCallId: word.use.id,
          status: word.gave.good ? "completed" : "failed",
          content: contentOf.run({ input: { gave: word.gave, path: word.shown.title } }),
        };
      case "size":
        return { sessionUpdate: "usage_update", used: word.tokens, size: 1_000_000 };
      case "short":
        return { sessionUpdate: "compaction_update", compactionId: word.id, status: "completed" };
    }
  },
});

/** The words of a person in an old session. Who loads it looks for what it heard. */
const heardIn = operation({
  label: "loop.heardIn",
  input: z.object({ story: z.custom<Story>() }),
  run: (_, { input: { story } }) =>
    story.messages.flatMap(({ role, content }) => {
      if (role !== "user" || typeof content === "string") return [];
      return content.flatMap((block) => (block.type === "text" ? [block.text] : []));
    }),
});

/** A turn of one session, until its end or a stop. */
const play = operation({
  label: "loop.play",
  input: z.object({
    open: z.custom<Open>(),
    blocks: z.custom<readonly ContentBlock[]>(),
    tell: z.custom<(update: SessionUpdate) => void>(),
  }),
  depends: { turn, textOf, updateOf },
  run: async ({ turn, textOf, updateOf }, { input: { open, blocks, tell } }): Promise<Over> => {
    const words = textOf.run({ input: { blocks } });
    const talk = turn.run({ input: { story: open.story, kit: open.kit, words } });
    for (;;) {
      const next = await talk.next();
      if (next.done) return next.value;

      tell(updateOf.run({ input: { word: next.value } }));
    }
  },
});

/** The model that it has. Only who starts it can choose another one. */
const optionsOf = operation({
  label: "loop.optionsOf",
  depends: { model: model.required },
  run: ({ model }): SessionConfigOption[] => [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: model,
      options: [{ value: model, name: model }],
    },
  ],
});

/** Opens the tools of a session. From now on it can hear a prompt. */
const open = operation({
  label: "loop.open",
  input: z.object({ story: z.custom<Story>(), servers: z.custom<readonly McpServer[]>() }),
  depends: { sessions, serversOf, openKit, optionsOf },
  run: async ({ sessions, serversOf, openKit, optionsOf }, { input: { story, servers } }) => {
    const all = serversOf.run({ input: { all: servers } });
    const kit = await openKit.run({ input: { servers: all } });
    sessions.set(story.id, { story, kit, stop: new AbortController() });
    return { configOptions: optionsOf.run() };
  },
});

/** One prompt, from its words to why it stopped. */
const answer = operation({
  label: "loop.answer",
  input: z.object({
    id: z.string(),
    blocks: z.custom<readonly ContentBlock[]>(),
    tell: z.custom<(update: SessionUpdate) => void>(),
  }),
  depends: { sessions, play },
  run: async ({ sessions, play }, { input: { id, blocks, tell } }): Promise<PromptResponse> => {
    const open = sessions.get(id);
    if (!open) throw RequestError.resourceNotFound(id);

    open.stop = new AbortController();
    const { signal } = open.stop;
    const got = await play.settle({ input: { open, blocks, tell }, signal });
    if (signal.aborted) return { stopReason: "cancelled" };
    if (got.status === "success") return { stopReason: got.value };
    const why = got.status === "failed" && got.error instanceof Error ? got.error.message : "";
    throw new RequestError(FAILED, why || "It stopped.");
  },
});

/** Speaks ACP on this line, until it ends. */
const speak = operation({
  label: "loop.speak",
  input: z.object({ line: z.custom<Stream>() }),
  depends: {
    sessions,
    rules,
    makeStory,
    openStory,
    heardIn,
    open,
    answer,
    version: version.required,
  },
  run: async (deps, { input: { line } }) => {
    const { sessions, version } = deps;
    const program = agent({ name: "turnyard-loop" })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "turnyard-loop", title: "Loop", version },
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          sessionCapabilities: { systemPrompt: {} },
        },
      }))
      .onRequest(methods.agent.session.new, async ({ params: { systemPrompt, mcpServers } }) => {
        const system = await deps.rules.run({ input: { systemPrompt } });
        const story = await deps.makeStory.run({ input: { system } });
        const opened = await deps.open.run({ input: { story, servers: mcpServers } });
        return { sessionId: story.id, ...opened };
      })
      .onRequest(methods.agent.session.load, async ({ params, client }) => {
        const { sessionId, mcpServers: servers } = params;
        const story = await deps.openStory.run({ input: { id: sessionId } });
        if (!story) throw RequestError.resourceNotFound(sessionId);

        for (const text of deps.heardIn.run({ input: { story } })) {
          const content = { type: "text" as const, text };
          const update = { sessionUpdate: "user_message_chunk" as const, content };
          await client.notify(methods.client.session.update, { sessionId, update });
        }
        return deps.open.run({ input: { story, servers } });
      })
      .onRequest(methods.agent.session.prompt, ({ params: { sessionId, prompt }, client }) => {
        const tell = (update: SessionUpdate) =>
          void client.notify(methods.client.session.update, { sessionId, update });
        return deps.answer.run({ input: { id: sessionId, blocks: prompt, tell } });
      })
      .onNotification(methods.agent.session.cancel, ({ params }) => {
        sessions.get(params.sessionId)?.stop.abort();
      });
    await program.connect(line).closed;
  },
});

export const loop = capsule({
  label: "loop",
  config: {
    version: version.required,
    /** The folder of the thread, and the one for the sessions. */
    work: work.required,
    dir: dir.required,
    /** A command can take so many milliseconds. */
    patience: patience.required,
    /** The gate, and the pass for it. */
    provider: provider.required,
    model: model.required,
    wire: wire.required,
  },
  exports: { speak },
});
