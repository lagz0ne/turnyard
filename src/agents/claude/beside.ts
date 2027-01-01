import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Said } from "@/host/agent";
import type { Line, Work } from "@/thread/shapes";

import type { Hearing } from "./hear";

// Work beside the agent: its subagents, and commands in the background. The program runs them. A
// turn is over when they are done too.

/** The program says each message a little before the next one. After this it is not coming. */
const SOON = 5000;

type Told = Extract<SDKMessage, { type: "system" }>;
type Started = Extract<Told, { subtype: "task_started" }>;
type Ended = Extract<Told, { subtype: "task_notification" }>;

/** What a person reads about the work that a call started. */
const nameOf = operation({
  label: "claude.nameOf",
  input: z.object({ message: z.custom<Started>(), hearing: z.custom<Hearing>() }),
  run: (_, { input: { message, hearing } }) => {
    const { name = "Agent", input = {} } = hearing.calls.get(message.tool_use_id ?? "") ?? {};
    const { command } = input;
    return { name, what: typeof command === "string" ? command : message.description };
  },
});

const hearStarted = operation({
  label: "claude.hearStarted",
  input: z.object({ message: z.custom<Started>(), hearing: z.custom<Hearing>() }),
  depends: { nameOf },
  run: ({ nameOf }, { input: { message, hearing } }): Said[] => {
    const { task_id, run_id: id = task_id, tool_use_id } = message;
    // The agent waits for this command: it is a step like the others.
    if (!message.subagent_type && !message.is_backgrounded) return [];

    const { name, what } = nameOf.run({ input: { message, hearing } });
    const work: Work = { id, name, what, state: "started" };
    hearing.works.set(id, work);
    if (tool_use_id) hearing.beside.add(tool_use_id);
    return [{ kind: "work", ...work }];
  },
});

const states = { completed: "done", failed: "failed", stopped: "stopped" } as const;

const hearEnded = operation({
  label: "claude.hearEnded",
  input: z.object({ message: z.custom<Ended>(), hearing: z.custom<Hearing>() }),
  run: (_, { input: { message, hearing } }): Said[] => {
    const { task_id, run_id: id = task_id, status, usage } = message;
    const work = hearing.works.get(id);
    // It ended with an earlier program, and the thread knows that.
    if (!work) return [];

    hearing.works.delete(id);
    return [{ kind: "work", ...work, state: states[status], tokens: usage?.total_tokens }];
  },
});

/** Work that ends now, because the program does. */
export const stopWorks = operation({
  label: "claude.stopWorks",
  input: z.object({ hearing: z.custom<Hearing>() }),
  run: (_, { input: { hearing } }): Said[] => {
    const works = [...hearing.works.values()];
    hearing.works.clear();
    return works.map((work) => ({ kind: "work", ...work, state: "stopped" }));
  },
});

/** Work of a program that broke: nothing said how it ended. */
export const lostWorks = operation({
  label: "claude.lostWorks",
  input: z.object({ lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { lines } }): Said[] => {
    const works = lines.map((line) => line.body).filter((body) => body.kind === "work");
    const ended = new Set(works.filter((work) => work.state !== "started").map((work) => work.id));
    return works
      .filter((work) => !ended.has(work.id))
      .map((work) => ({ ...work, state: "stopped" }));
  },
});

/** The program works, or it waits. It is over when it waits and nothing runs beside it. */
const hearState = operation({
  label: "claude.hearState",
  input: z.object({ idle: z.boolean(), hearing: z.custom<Hearing>() }),
  run: (_, { input: { idle, hearing } }): Said[] => {
    const { end, held } = hearing;
    if (!idle) hearing.end = undefined;
    if (!idle || !end) return [];
    if (!hearing.live) return [end];

    // A person reads its words now, and not after the work beside it.
    hearing.held = undefined;
    return held ? [{ kind: "text", text: held }] : [];
  },
});

/** What the program says about the work beside it, and about itself. */
export const hearBeside = operation({
  label: "claude.hearBeside",
  input: z.object({ message: z.custom<Told>(), hearing: z.custom<Hearing>() }),
  depends: { hearStarted, hearEnded, hearState },
  run: (deps, { input: { message, hearing }, clock }): Said[] => {
    if (message.subtype === "task_started") {
      return deps.hearStarted.run({ input: { message, hearing } });
    }
    if (message.subtype === "task_notification") {
      return deps.hearEnded.run({ input: { message, hearing } });
    }
    if (message.subtype === "session_state_changed") {
      return deps.hearState.run({ input: { idle: message.state === "idle", hearing } });
    }
    if (message.subtype !== "background_tasks_changed") return [];

    hearing.live = message.tasks.some((task) => !task.ambient);
    if (!hearing.live) hearing.limit = clock.currentTimeMillis() + SOON;
    return [];
  },
});
