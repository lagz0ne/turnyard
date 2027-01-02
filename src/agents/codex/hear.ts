import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { lastThought } from "@/agents/thought";
import type { Said } from "@/host/agent";

import type { News } from "./wire";

// What Codex says, as the words of an agent.

/** A line shows this many characters of a call and of its result. The session has all of it. */
const SHOWN = 2000;

/** What the run knows of the program. */
export type Hearing = {
  /** The folder of the thread. A line names a file from there. */
  readonly work: string;
  /** Its last text. It can be the answer of the turn, so it waits here for what comes next. */
  held?: string | undefined;
  /** Tasks that it has not read yet. Its answer is not the last one before it did. */
  readonly unread: Map<string, string>;
  /** How long its context is. */
  context: number;
  /** What it thinks, as far as it says it. */
  thought: string;
  /** When the account has room again, as its provider said it. */
  readonly resets: () => number;
};

const askShape = z.object({
  tool: z.literal("ask"),
  arguments: z.object({ question: z.string(), choices: z.optional(z.array(z.string())) }),
});

/** The steps that a person wants to see. */
const stepShapes = [
  z.object({
    type: z.literal("commandExecution"),
    command: z.string(),
    aggregatedOutput: z.nullish(z.string()),
    exitCode: z.nullish(z.number()),
    status: z.string(),
  }),
  z.object({
    type: z.literal("fileChange"),
    changes: z.array(
      z.object({
        path: z.string(),
        kind: z.object({ type: z.enum(["add", "delete", "update"]) }),
        diff: z.string(),
      }),
    ),
    status: z.string(),
  }),
  z.object({ type: z.literal("webSearch"), query: z.string() }),
  z.object({ type: z.literal("imageView"), path: z.string() }),
] as const;

const itemShape = z.discriminatedUnion("type", [
  z.object({ type: z.literal("userMessage"), clientId: z.nullish(z.string()) }),
  z.object({
    type: z.literal("agentMessage"),
    text: z.string(),
    /** Codex has a question tool of its own too. */
    questions: z.nullish(
      z.array(z.object({ title: z.string(), options: z.nullish(z.array(z.string())) })),
    ),
  }),
  ...stepShapes,
  z.object({ type: z.literal("contextCompaction") }),
]);

const beginShape = z.object({
  item: z.discriminatedUnion("type", [...stepShapes, z.object({ type: z.literal("reasoning") })]),
});

type Item = z.infer<typeof itemShape>;

/** A step that a person wants to see. */
type Step = Exclude<Item, { type: "userMessage" | "agentMessage" | "contextCompaction" }>;

/** A new part of a thought has no words. */
const pieceShape = z.object({ delta: z.optional(z.string()) });

const turnShape = z.object({
  turn: z.object({
    id: z.string(),
    status: z.string(),
    error: z.nullish(z.object({ message: z.string() })),
  }),
});

type Turn = z.infer<typeof turnShape>["turn"];

const usageShape = z.object({
  tokenUsage: z.object({ last: z.object({ totalTokens: z.number() }) }),
});

const release = operation({
  label: "codex.release",
  input: z.object({ hearing: z.custom<Hearing>() }),
  run: (_, { input: { hearing } }): Said[] => {
    const { held } = hearing;
    hearing.held = undefined;
    return held ? [{ kind: "text", text: held }] : [];
  },
});

/** The command that it wrote: Codex puts a shell around it. */
const bareCommand = operation({
  label: "codex.bareCommand",
  input: z.object({ command: z.string() }),
  run: (_, { input: { command } }) => {
    const [, inside] = /^\S*sh -l?c (.*)$/s.exec(command) ?? [];
    if (inside === undefined) return command;
    if (/^'.*'$/s.test(inside)) return inside.slice(1, -1).replaceAll(`'\\''`, "'");
    if (/^".*"$/s.test(inside)) return inside.slice(1, -1).replaceAll(/\\(["\\$`])/g, "$1");
    return inside;
  },
});

const names = { add: "Write", update: "Edit", delete: "Delete" } as const;

/** What a step of its own did. */
const stepOf = operation({
  label: "codex.stepOf",
  input: z.object({ item: z.custom<Step>() }),
  depends: { bareCommand },
  run: ({ bareCommand }, { input: { item } }) => {
    switch (item.type) {
      case "commandExecution": {
        const input = bareCommand.run({ input: { command: item.command } });
        const failed = item.status !== "completed" || Boolean(item.exitCode);
        return [{ name: "Bash", input, end: item.aggregatedOutput ?? "", failed }];
      }
      case "fileChange": {
        const failed = item.status !== "completed";
        return item.changes.map(({ path, kind, diff }) => ({
          name: names[kind.type],
          input: path,
          end: diff,
          failed,
        }));
      }
      case "webSearch":
        return [{ name: "WebSearch", input: item.query, end: "", failed: false }];
      case "imageView":
        return [{ name: "Read", input: item.path, end: "", failed: false }];
    }
  },
});

/** A step, as the lines of the thread show it. */
const hearStep = operation({
  label: "codex.hearStep",
  input: z.object({ item: z.custom<Step>(), hearing: z.custom<Hearing>() }),
  depends: { release, stepOf },
  run: ({ release, stepOf }, { input: { item, hearing } }): Said[] => {
    const here = `${hearing.work}/`;
    const steps = stepOf.run({ input: { item } }).map(({ name, input, end, failed }): Said => {
      const text = end.replaceAll(here, "").trimEnd().slice(0, SHOWN);
      return {
        kind: "did",
        name,
        input: input.replaceAll(here, "").slice(0, SHOWN),
        end: `${failed ? "failed. " : ""}${text}`,
      };
    });
    return [...release.run({ input: { hearing } }), ...steps];
  },
});

/** It asks, with our tool or with its own. It gets the answer in its next start. */
const hearAsk = operation({
  label: "codex.hearAsk",
  input: z.object({
    questions: z.array(z.object({ ask: z.string(), choices: z.array(z.string()) })),
    hearing: z.custom<Hearing>(),
  }),
  depends: { release },
  run: ({ release }, { input: { questions, hearing } }): Said[] => {
    const before = release.run({ input: { hearing } });
    const [first, ...more] = questions;
    if (!first) return before;
    if (!more.length) return [...before, { kind: "ask", ...first }];

    // Several at once: one answer in your own words.
    const ask = questions.map(({ ask, choices }) => [ask, ...choices].join("\n- ")).join("\n\n");
    return [...before, { kind: "ask", ask, choices: [] }];
  },
});

/** It begins a part of its work. */
const hearBegin = operation({
  label: "codex.hearBegin",
  input: z.object({ params: z.unknown(), hearing: z.custom<Hearing>() }),
  depends: { stepOf },
  run: ({ stepOf }, { input: { params, hearing } }): Said[] => {
    const item = beginShape.safeParse(params).data?.item;
    if (!item) return [];
    hearing.thought = "";
    if (item.type === "reasoning") return [{ kind: "now", text: "Thinks" }];

    // Its turn goes on after this, so it can still hear something.
    const size: Said = { kind: "context", size: hearing.context, late: false };
    const [step] = stepOf.run({ input: { item } });
    if (!step) return [size];
    const input = step.input.replaceAll(`${hearing.work}/`, "").slice(0, SHOWN);
    return [{ kind: "now", text: `${step.name} ${input}` }, size];
  },
});

/** Words that come piece by piece: its answer, or what it thinks. */
const hearPiece = operation({
  label: "codex.hearPiece",
  input: z.object({ news: z.custom<News>(), hearing: z.custom<Hearing>() }),
  depends: { lastThought },
  run: ({ lastThought }, { input: { news, hearing } }): Said[] => {
    const { delta = "" } = pieceShape.parse(news.params);
    if (news.method === "item/agentMessage/delta") return [{ kind: "grow", text: delta }];
    hearing.thought += delta || "\n\n";
    return [{ kind: "now", text: lastThought.run({ input: { thought: hearing.thought } }) }];
  },
});

/** It is done with a part of its work. */
const hearItem = operation({
  label: "codex.hearItem",
  input: z.object({ item: z.custom<Item>(), hearing: z.custom<Hearing>() }),
  depends: { release, hearStep, hearAsk },
  run: ({ release, hearStep, hearAsk }, { input: { item, hearing } }): Said[] => {
    switch (item.type) {
      case "userMessage":
        for (const id of item.clientId?.split(" ") ?? []) hearing.unread.delete(id);
        return [];
      case "agentMessage": {
        const before = release.run({ input: { hearing } });
        hearing.held = item.text;
        if (!item.questions?.length) return before;
        const questions = item.questions.map(({ title, options }) => ({
          ask: title,
          choices: options ?? [],
        }));
        return [...before, ...hearAsk.run({ input: { questions, hearing } })];
      }
      case "contextCompaction":
        return [{ kind: "summary", before: hearing.context }];
      case "commandExecution":
      case "fileChange":
      case "webSearch":
      case "imageView":
        return hearStep.run({ input: { item, hearing } });
    }
  },
});

/** Its turn is over: these are its last words, or what broke. */
const hearEnd = operation({
  label: "codex.hearEnd",
  input: z.object({ turn: z.custom<Turn>(), hearing: z.custom<Hearing>() }),
  depends: { release },
  run: ({ release }, { input: { turn, hearing }, clock }): Said[] => {
    if (turn.status !== "completed") {
      const why = turn.error?.message ?? `Codex says: ${turn.status}.`;
      const resets = hearing.resets();
      const again = resets ? Math.max(0, resets - clock.currentTimeMillis()) : undefined;
      return [...release.run({ input: { hearing } }), { kind: "fault", why, again }];
    }
    // A task came in its last moment. It gets a turn of its own.
    if (hearing.unread.size) return release.run({ input: { hearing } });
    return [
      { kind: "context", size: hearing.context, late: true },
      { kind: "end", text: hearing.held ?? "", point: turn.id },
    ];
  },
});

/** One message of the program. */
export const hear = operation({
  label: "codex.hear",
  input: z.object({ news: z.custom<News>(), hearing: z.custom<Hearing>() }),
  depends: { hearBegin, hearPiece, hearItem, hearAsk, hearEnd },
  run: (deps, { input: { news, hearing } }): Said[] => {
    const { hearBegin, hearPiece, hearItem, hearAsk, hearEnd } = deps;
    const { method, params } = news;
    switch (method) {
      case "item/agentMessage/delta":
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/summaryPartAdded":
        return hearPiece.run({ input: { news, hearing } });
      case "item/started":
        return hearBegin.run({ input: { params, hearing } });
      case "item/completed": {
        const { data } = z.object({ item: itemShape }).safeParse(params);
        return data ? hearItem.run({ input: { item: data.item, hearing } }) : [];
      }
      case "item/tool/call": {
        const { question, choices = [] } = askShape.parse(params).arguments;
        const questions = [{ ask: question, choices }];
        return hearAsk.run({ input: { questions, hearing } });
      }
      case "thread/tokenUsage/updated":
        hearing.context = usageShape.parse(params).tokenUsage.last.totalTokens;
        return [];
      case "turn/completed":
        return hearEnd.run({ input: { turn: turnShape.parse(params).turn, hearing } });
      // Its plans, its limits and its own state.
      default:
        return [];
    }
  },
});
