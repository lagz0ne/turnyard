import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { lastThought } from "@/agents/thought";
import type { Said } from "@/host/agent";
import type { Payer, Work } from "@/thread/shapes";

import { hearBeside, stopWorks } from "./beside";
import type { Asking } from "./person";

// What Claude Code says, as the words of an agent.

/** A line shows this many characters of a call and of its result. The session has all of it. */
const SHOWN = 2000;

const block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("tool_use"),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    content: z.optional(
      z.union([z.string(), z.array(z.looseObject({ text: z.optional(z.string()) }))]),
    ),
    is_error: z.optional(z.boolean()),
  }),
]);

type Call = { readonly name: string; readonly input: Readonly<Record<string, unknown>> };

/** What the run knows of the program. */
export type Hearing = {
  /** The folder of the thread. A line names a file from there. */
  readonly work: string;
  /** Its last text. It can be the answer of the turn, so it waits here for what comes next. */
  held?: string | undefined;
  /** Calls with no result yet. */
  readonly calls: Map<string, Call>;
  /** Words that it has not read yet. Its answer is not the last one before it did. */
  readonly unread: Set<string>;
  /** What the person must answer. The program ends its work for it. */
  asking?: Asking | undefined;
  /** So many tokens are in its session. */
  context: number;
  /** What it thinks, as far as it says it. */
  thought: string;
  /** Who pays. */
  readonly payer: Payer;
  /** When the plan has room again. */
  readonly resets: () => number;
  opened: boolean;
  /** Its last message: a branch can start there. */
  point?: string | undefined;
  /** Subagents and background commands that did not end yet. */
  readonly works: Map<string, Work>;
  /** The calls that started them. */
  readonly beside: Set<string>;
  /** Something runs in the background. */
  live: boolean;
  /** Its last words. They are the end when nothing runs beside it. */
  end?: Extract<Said, { kind: "end" }> | undefined;
  /** When the end does not wait any more. */
  limit: number;
  /** How long work beside it can go on after its last words. */
  readonly linger: number;
};

const release = operation({
  label: "claude.release",
  input: z.object({ hearing: z.custom<Hearing>() }),
  run: (_, { input: { hearing } }): Said[] => {
    const { held } = hearing;
    hearing.held = undefined;
    return held ? [{ kind: "text", text: held }] : [];
  },
});

/** The part of a call that a person wants to see. */
const shortOf = operation({
  label: "claude.shortOf",
  input: z.custom<Call>(),
  run: (_, { input: { input } }) => {
    const { command, file_path, url, query, pattern } = input;
    const part = [command, file_path, url, query, pattern].find((one) => typeof one === "string");
    return typeof part === "string" ? part : JSON.stringify(input);
  },
});

/** A call, in a few words. */
const nameCall = operation({
  label: "claude.nameCall",
  input: z.object({
    call: z.custom<Call>(),
    hearing: z.custom<Hearing>(),
    by: z.optional(z.string()),
  }),
  depends: { shortOf },
  run: ({ shortOf }, { input: { call, hearing, by } }) => {
    const input = shortOf.run({ input: call }).replaceAll(`${hearing.work}/`, "").slice(0, SHOWN);
    return `${by === undefined ? "" : `${by}: `}${call.name} ${input}`;
  },
});

type Block = z.infer<typeof block>;

/** What a call gave. */
const hearOutcome = operation({
  label: "claude.hearOutcome",
  input: z.object({
    part: z.custom<Extract<Block, { type: "tool_result" }>>(),
    hearing: z.custom<Hearing>(),
    by: z.optional(z.string()),
  }),
  depends: { shortOf },
  run: ({ shortOf }, { input: { part, hearing, by } }): Said[] => {
    const call = hearing.calls.get(part.tool_use_id);
    // The thread has the question and the answer already, and the work.
    const known = call?.name === "AskUserQuestion" || hearing.beside.has(part.tool_use_id);
    if (!call || known) return [];

    const { content = "" } = part;
    const whole = typeof content === "string" ? content : content.map((one) => one.text).join("\n");
    const text = whole.replaceAll(`${hearing.work}/`, "");
    const input = shortOf.run({ input: call }).replaceAll(`${hearing.work}/`, "").slice(0, SHOWN);
    const end = `${part.is_error ? "failed. " : ""}${text.slice(0, SHOWN)}`;
    return [{ kind: "did", name: call.name, input, end, by }];
  },
});

/** One block of a whole message. */
const hearBlock = operation({
  label: "claude.hearBlock",
  input: z.object({
    raw: z.unknown(),
    hearing: z.custom<Hearing>(),
    /** The subagent that says it. None: the agent itself. */
    by: z.optional(z.string()),
  }),
  depends: { release, nameCall, hearOutcome },
  run: ({ release, nameCall, hearOutcome }, { input: { raw, hearing, by } }): Said[] => {
    const part = block.safeParse(raw).data;
    switch (part?.type) {
      case undefined:
        return [];
      case "text": {
        // A subagent talks only with the agent.
        if (by !== undefined) return [];
        const before = release.run({ input: { hearing } });
        hearing.held = part.text;
        return before;
      }
      case "tool_use": {
        const call = { name: part.name, input: part.input };
        hearing.calls.set(part.id, call);
        const before = by === undefined ? release.run({ input: { hearing } }) : [];
        return [...before, { kind: "now", text: nameCall.run({ input: { call, hearing, by } }) }];
      }
      case "tool_result":
        return hearOutcome.run({ input: { part, hearing, by } });
    }
  },
});

/** The last words of a run. They are the end when nothing runs beside it. */
const hearResult = operation({
  label: "claude.hearResult",
  input: z.object({ message: z.custom<SDKResultMessage>(), hearing: z.custom<Hearing>() }),
  depends: { release, stopWorks },
  run: ({ release, stopWorks }, { input: { message, hearing }, clock }): Said[] => {
    const { asking } = hearing;
    if (asking) {
      const before = release.run({ input: { hearing } });
      return [...before, ...stopWorks.run({ input: { hearing } }), { kind: "ask", ...asking }];
    }

    const text = message.subtype === "success" ? message.result : message.errors.join("; ");
    if (message.is_error) {
      const resets = hearing.resets();
      const again = resets ? Math.max(0, resets - clock.currentTimeMillis()) : undefined;
      const why = text || message.subtype;
      return [...stopWorks.run({ input: { hearing } }), { kind: "fault", why, again }];
    }
    if (hearing.unread.size) return release.run({ input: { hearing } });
    hearing.end = { kind: "end", text, point: hearing.point };
    hearing.limit = clock.currentTimeMillis() + hearing.linger;
    return [];
  },
});

/** The SDK sends this one, but its types do not name it. */
const lifeShape = z.object({
  type: z.literal("command_lifecycle"),
  command_uuid: z.string(),
  state: z.string(),
});

/** The program reads our words: from then on its answer is for them too. */
const hearRead = operation({
  label: "claude.hearRead",
  input: z.object({ message: z.unknown(), hearing: z.custom<Hearing>() }),
  run: (_, { input: { message, hearing } }) => {
    const life = lifeShape.safeParse(message).data;
    if (life && life.state !== "queued") hearing.unread.delete(life.command_uuid);
  },
});

type Piece = Extract<SDKMessage, { type: "stream_event" }>["event"];

/** A part of its answer begins: it thinks, or it writes a call. */
const hearBegin = operation({
  label: "claude.hearBegin",
  input: z.object({
    part: z.custom<Extract<Piece, { type: "content_block_start" }>["content_block"]>(),
    hearing: z.custom<Hearing>(),
  }),
  run: (_, { input: { part, hearing } }): Said[] => {
    hearing.thought = "";
    if (part.type === "tool_use") return [{ kind: "now", text: part.name }];
    return part.type === "thinking" ? [{ kind: "now", text: "Thinks" }] : [];
  },
});

const hearPiece = operation({
  label: "claude.hearPiece",
  input: z.object({ event: z.custom<Piece>(), hearing: z.custom<Hearing>() }),
  depends: { hearBegin, lastThought },
  run: ({ hearBegin, lastThought }, { input: { event, hearing } }): Said[] => {
    if (event.type === "content_block_start") {
      return hearBegin.run({ input: { part: event.content_block, hearing } });
    }
    if (event.type !== "content_block_delta") return [];

    const { delta } = event;
    if (delta.type === "text_delta") return [{ kind: "grow", text: delta.text }];
    if (delta.type !== "thinking_delta" || !delta.thinking) return [];
    hearing.thought += delta.thinking;
    return [{ kind: "now", text: lastThought.run({ input: { thought: hearing.thought } }) }];
  },
});

type Init = Extract<SDKMessage, { type: "system"; subtype: "init" }>;

/** The program starts to work. It says so again for each time that it goes on. */
const hearInit = operation({
  label: "claude.hearInit",
  input: z.object({ message: z.custom<Init>(), hearing: z.custom<Hearing>() }),
  run: (_, { input: { message, hearing } }): Said[] => {
    // Its last words were not the end.
    hearing.end = undefined;
    if (hearing.opened) return [];
    hearing.opened = true;
    const { claude_code_version: version, model } = message;
    return [{ kind: "run", agent: "claude", version, model, ...hearing.payer }];
  },
});

type Told = Extract<SDKMessage, { type: "system" }>;

/** What the program says about itself. */
const hearSelf = operation({
  label: "claude.hearSelf",
  input: z.object({ message: z.custom<Told>(), hearing: z.custom<Hearing>() }),
  depends: { hearInit, hearBeside },
  run: ({ hearInit, hearBeside }, { input: { message, hearing } }): Said[] => {
    if (message.subtype === "init") return hearInit.run({ input: { message, hearing } });
    if (message.subtype !== "compact_boundary") {
      return hearBeside.run({ input: { message, hearing } });
    }

    const { pre_tokens: before, post_tokens: after } = message.compact_metadata;
    return [{ kind: "summary", before, after }];
  },
});

/** Text that grows, and notes about the state of the program. */
const hearNote = operation({
  label: "claude.hearNote",
  input: z.object({ message: z.custom<SDKMessage>(), hearing: z.custom<Hearing>() }),
  depends: { hearPiece, hearSelf },
  run: ({ hearPiece, hearSelf }, { input: { message, hearing } }): Said[] => {
    if (message.type === "stream_event") {
      if (message.parent_tool_use_id) return [];
      return hearPiece.run({ input: { event: message.event, hearing } });
    }

    return message.type === "system" ? hearSelf.run({ input: { message, hearing } }) : [];
  },
});

type Whole = Extract<SDKMessage, { type: "assistant" | "user" }>;

/** How long its session is now. It says so when it wants a tool: then it can still hear something. */
const hearSize = operation({
  label: "claude.hearSize",
  input: z.object({ message: z.custom<Whole>(), hearing: z.custom<Hearing>() }),
  run: (_, { input: { message, hearing } }): Said[] => {
    if (message.type !== "assistant" || message.parent_tool_use_id) return [];

    hearing.point = message.uuid;
    const { usage, content } = message.message;
    const read = (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    hearing.context = read + usage.input_tokens + usage.output_tokens;
    const wants = content.some(({ type }) => type === "tool_use");
    return wants ? [{ kind: "context", size: hearing.context, late: false }] : [];
  },
});

/** A whole message of the agent, or of one of its subagents. */
const hearWhole = operation({
  label: "claude.hearWhole",
  input: z.object({ message: z.custom<Whole>(), hearing: z.custom<Hearing>() }),
  depends: { hearBlock, hearSize },
  run: ({ hearBlock, hearSize }, { input: { message, hearing } }): Said[] => {
    const { task_description: what = "Agent" } = "task_description" in message ? message : {};
    const by = message.parent_tool_use_id ? what : undefined;
    const size = hearSize.run({ input: { message, hearing } });

    const { content } = message.message;
    if (typeof content === "string") return size;

    return [...content.flatMap((raw) => hearBlock.run({ input: { raw, hearing, by } })), ...size];
  },
});

/** One message of the program. */
export const hear = operation({
  label: "claude.hear",
  input: z.object({ message: z.custom<SDKMessage>(), hearing: z.custom<Hearing>() }),
  depends: { hearWhole, hearResult, hearNote, hearRead },
  run: (deps, { input: { message, hearing } }): Said[] => {
    const { hearWhole, hearResult, hearNote, hearRead } = deps;
    hearRead.run({ input: { message, hearing } });
    if (message.type === "result") {
      const size: Said = { kind: "context", size: hearing.context, late: true };
      return [size, ...hearResult.run({ input: { message, hearing } })];
    }
    return message.type === "assistant" || message.type === "user"
      ? hearWhole.run({ input: { message, hearing } })
      : hearNote.run({ input: { message, hearing } });
  },
});
