import { tag, type Operation } from "@tinkered/core";

import type { Call, Line, Payer, Task, Thread, Tokens, Work } from "@/thread/shapes";

// What an agent is for the host. An adapter turns a real agent into this.

/** What an agent says, one after the other. */
export type Said =
  /** What really runs. From here on it hears words. Nothing comes back for what it says before. */
  | ({
      readonly kind: "run";
      readonly agent: string;
      readonly version: string;
      readonly model: string;
    } & Payer)
  /** Its own session, before it does anything. The thread keeps it for the next run. */
  | {
      readonly kind: "session";
      readonly session: string;
      /** Which words of ours a new session starts with. */
      readonly prompt?: string | undefined;
    }
  /** Text that still grows. The whole of it comes as `text` later. */
  | { readonly kind: "grow"; readonly text: string }
  /** What it does now: a call that did not end, or what it thinks. Nobody keeps it. */
  | { readonly kind: "now"; readonly text: string }
  | { readonly kind: "text"; readonly text: string }
  /** A tool call that it made itself. */
  | {
      readonly kind: "did";
      readonly name: string;
      readonly input: string;
      readonly end: string;
      /** The subagent that made it. */
      readonly by?: string | undefined;
    }
  /** A subagent or a background command starts or ends. */
  | ({ readonly kind: "work" } & Work)
  /** All tokens of this run. */
  | ({ readonly kind: "used" } & Tokens)
  /** It made its context short. */
  | {
      readonly kind: "summary";
      readonly before: number;
      readonly after?: number | undefined;
    }
  /** So many tokens are in its session now. `late`: it can hear nothing any more before its last word. */
  | { readonly kind: "context"; readonly size: number; readonly late: boolean }
  /** It wants a call to the outside, and waits for the outcome. */
  | { readonly kind: "want"; readonly call: Call }
  // After one of these it does not work any more.
  | { readonly kind: "ask"; readonly ask: string; readonly choices: string[] }
  /** `asks`: another try would give the same, so a person is asked at once. */
  | {
      readonly kind: "fault";
      readonly why: string;
      readonly again?: number;
      readonly asks?: boolean;
    }
  /** `point` is the place in its session where a branch can start. */
  | { readonly kind: "end"; readonly text: string; readonly point?: string | undefined };

/** What it hears back before it goes on. */
export type Heard = {
  /** Tasks for the turn that runs. */
  readonly words: readonly Task[];
  /** What its last call to the outside gave. */
  readonly outcome?: { readonly end: string; readonly text: string };
};

/** The skills that the folder of a thread has, as its role gets them. */
export type Skills = {
  /** Only these. None: each one. */
  readonly names?: readonly string[] | undefined;
  /** The files of the other ones, in the folder. */
  readonly off: readonly string[];
};

export type Job = {
  readonly thread: Thread;
  /** All lines of this turn. An agent that starts again reads here what it did. */
  readonly lines: readonly Line[];
  /** The memory of its project, and a note of what the thread had before. For an agent that starts with no session
   * to go on from. */
  readonly past: () => Promise<string>;
  /** What its preset says to it. */
  readonly instructions: string;
  /** Before its session opens: which skills it is told about. */
  readonly skills: () => Promise<Skills>;
  /** When it ends, the agent stops at once. */
  readonly until: AbortSignal;
};

export type Talk = AsyncGenerator<Said, void, Heard>;

/** An agent. It answers nothing for a thread that wants another one. */
export const agentSlot = tag<Operation.Handle<Talk | undefined, Job>>({ label: "host.agents" });
