import type {
  ContentBlock,
  SessionUpdate,
  ToolCallContent,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { lastThought } from "@/agents/thought";
import type { Said } from "@/host/agent";

// What an ACP agent says, as the words of an agent. Only the stable parts of ACP are here, and
// nothing for one agent alone.

/** A line shows this many characters of a call and of its result. The session has all of it. */
const SHOWN = 2000;

/** What the run knows of the program. */
export type Hearing = {
  /** The folder of the thread. A line names a file from there. */
  readonly work: string;
  /** Its text until now. It can be the answer of the turn, so it waits here for what comes next. */
  held: string;
  /** The message that this text belongs to, when the agent names it. */
  message: string | undefined;
  /** The calls that did not end yet, as far as it said them. */
  readonly calls: Map<string, ToolCallUpdate>;
  /** How long its context is. */
  context: number;
  thought: string;
};

/** The text that it is done with. */
export const release = operation({
  label: "acp.release",
  input: z.object({ hearing: z.custom<Hearing>() }),
  run: (_, { input: { hearing } }): Said[] => {
    const text = hearing.held;
    hearing.held = "";
    hearing.message = undefined;
    return text.trim() ? [{ kind: "text", text }] : [];
  },
});

const textOf = operation({
  label: "acp.textOf",
  input: z.object({ content: z.custom<ContentBlock>() }),
  run: (_, { input: { content } }) => (content.type === "text" ? content.text : ""),
});

/** What a call gave, as text. */
const resultOf = operation({
  label: "acp.resultOf",
  input: z.object({ content: z.custom<readonly ToolCallContent[]>() }),
  depends: { textOf },
  run: ({ textOf }, { input: { content } }) =>
    content
      .map((one) => {
        if (one.type === "content") return textOf.run({ input: { content: one.content } });
        if (one.type !== "diff") return "";
        const old = (one.oldText ?? "").split("\n").map((line) => `-${line}`);
        const now = one.newText.split("\n").map((line) => `+${line}`);
        return [one.path, ...(one.oldText ? old : []), ...now].join("\n");
      })
      .filter(Boolean)
      .join("\n"),
});

/** The names that the lines of each agent have. */
const names: Partial<Record<ToolKind, string>> = {
  execute: "Bash",
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  fetch: "WebFetch",
};

/** A call, as the lines of the thread show it. */
const callOf = operation({
  label: "acp.callOf",
  input: z.object({ call: z.custom<ToolCallUpdate>(), work: z.string() }),
  run: (_, { input: { call, work } }) => {
    const title = call.title ?? "";
    const known = call.kind ? names[call.kind] : undefined;
    const input = known ? title : JSON.stringify(call.rawInput ?? {});
    return {
      name: known ?? (call.name || title || "Tool"),
      input: input.replaceAll(`${work}/`, "").slice(0, SHOWN),
    };
  },
});

/** A call begins, goes on, or ends. An update names only what is new. */
const hearCall = operation({
  label: "acp.hearCall",
  input: z.object({ update: z.custom<ToolCallUpdate>(), hearing: z.custom<Hearing>() }),
  depends: { release, callOf, resultOf },
  run: ({ release, callOf, resultOf }, { input: { update, hearing } }): Said[] => {
    const { calls, work } = hearing;
    const before = release.run({ input: { hearing } });
    const fresh = Object.entries(update).filter(([, value]) => value !== null);
    const call = { ...calls.get(update.toolCallId), ...update, ...Object.fromEntries(fresh) };
    const { name, input } = callOf.run({ input: { call, work } });
    if (call.status !== "completed" && call.status !== "failed") {
      calls.set(call.toolCallId, call);
      return [...before, { kind: "now", text: `${name} ${input}` }];
    }

    calls.delete(call.toolCallId);
    const text = resultOf.run({ input: { content: call.content ?? [] } });
    const end = text.replaceAll(`${work}/`, "").trimEnd().slice(0, SHOWN);
    const failed = call.status === "failed" ? "failed. " : "";
    return [...before, { kind: "did", name, input, end: `${failed}${end}` }];
  },
});

/** One message of the agent. */
export const hear = operation({
  label: "acp.hear",
  input: z.object({ update: z.custom<SessionUpdate>(), hearing: z.custom<Hearing>() }),
  depends: { release, textOf, hearCall, lastThought },
  run: (deps, { input: { update, hearing } }): Said[] => {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const { content, messageId } = update;
        const other = messageId && hearing.message && messageId !== hearing.message;
        const before = other ? deps.release.run({ input: { hearing } }) : [];
        const text = deps.textOf.run({ input: { content } });

        hearing.message = messageId ?? undefined;
        hearing.held += text;
        hearing.thought = "";
        return [...before, { kind: "grow", text }];
      }
      case "agent_thought_chunk": {
        hearing.thought += deps.textOf.run({ input: { content: update.content } });
        const text = deps.lastThought.run({ input: { thought: hearing.thought } });
        return [{ kind: "now", text }];
      }
      case "tool_call":
      case "tool_call_update":
        hearing.thought = "";
        return deps.hearCall.run({ input: { update, hearing } });
      case "usage_update":
        hearing.context = update.used;
        // It hears nothing before the end of its turn.
        return [{ kind: "context", size: update.used, late: true }];
      case "compaction_update":
        if (update.status !== "completed") return [];
        return [{ kind: "summary", before: hearing.context }];
      // Our own words, its plans, and what it can do. And all that is new in a later version.
      case "user_message_chunk":
      case "plan":
      case "plan_update":
      case "plan_removed":
      case "available_commands_update":
      case "current_mode_update":
      case "config_option_update":
      case "session_info_update":
      case "notice":
      case "compaction_summary_chunk":
      case "subagent_update":
      case "session_message":
      case "session_message_chunk":
        return [];
    }
  },
});
