import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line } from "@/thread/shapes";

// What the person must decide about a call of Claude Code, and what they said already.

/** It may use these without a question. It can write only in its own folder. */
const free = ["Read", "Glob", "Grep", "Edit", "Write"];

const YES = "yes";
const ALL = "yes to all";
const choices = [YES, ALL, "no"];

export type Call = { readonly name: string; readonly input: Readonly<Record<string, unknown>> };

export type Asking = { readonly ask: string; readonly choices: string[] };

export type Verdict =
  | { readonly kind: "yes"; readonly input?: Record<string, unknown> }
  | { readonly kind: "no"; readonly why: string }
  | { readonly kind: "ask"; readonly asking: Asking };

const questionsShape = z.object({
  questions: z.array(
    z.looseObject({
      question: z.string(),
      options: z.array(z.looseObject({ label: z.string(), description: z.optional(z.string()) })),
    }),
  ),
});

/** The part of a call that a person wants to see. */
export const shortOf = operation({
  label: "claude.shortOf",
  input: z.custom<Call>(),
  run: (_, { input: { input } }) => {
    const { command, file_path, url, query, pattern } = input;
    const part = [command, file_path, url, query, pattern].find((one) => typeof one === "string");
    return typeof part === "string" ? part : JSON.stringify(input);
  },
});

type Said = { readonly ask: string; readonly value: string; readonly used: boolean };

/** The answers of this turn. One is used when the agent started again after it. */
const saidIn = operation({
  label: "claude.saidIn",
  input: z.object({ lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { lines } }): Said[] => {
    const bodies = lines.map((line) => line.body);
    const starts = bodies.findLastIndex((body) => body.kind === "session");
    return bodies.flatMap((body, at) => {
      if (body.kind !== "answer") return [];
      const asked = bodies.find(
        (one) => one.kind === "question" && one.question.id === body.question,
      );
      if (asked?.kind !== "question" || asked.question.about !== "agent") return [];
      return [{ ask: asked.question.ask, value: body.value, used: at < starts }];
    });
  },
});

/** Its own questions. It can have several, and the person gets them one by one. */
const judgeQuestions = operation({
  label: "claude.judgeQuestions",
  input: z.object({ input: z.custom<Call["input"]>(), said: z.custom<readonly Said[]>() }),
  run: (_, { input: { input, said } }): Extract<Verdict, { kind: "yes" | "ask" }> => {
    const { questions } = questionsShape.parse(input);
    const answers: Record<string, string> = {};
    for (const { question, options } of questions) {
      const notes = options.flatMap(({ label, description }) =>
        description ? [`${label}: ${description}`] : [],
      );
      const ask = [question, ...notes].join("\n");
      const answer = said.findLast((one) => one.ask === ask);
      if (!answer) {
        return { kind: "ask", asking: { ask, choices: options.map((option) => option.label) } };
      }
      answers[question] = answer.value;
    }
    return { kind: "yes", input: { ...input, answers } };
  },
});

/**
 * May it make this call? A "yes" is for one call with the same words, and only until the agent
 * starts again: after a crash nobody knows if the command ran, so the person is asked once more.
 */
export const judge = operation({
  label: "claude.judge",
  input: z.object({ call: z.custom<Call>(), lines: z.custom<readonly Line[]>() }),
  depends: { saidIn, judgeQuestions, shortOf },
  run: ({ saidIn, judgeQuestions, shortOf }, { input: { call, lines } }): Verdict => {
    const { name, input } = call;
    if (free.includes(name)) return { kind: "yes" };

    const said = saidIn.run({ input: { lines } });
    if (name === "AskUserQuestion") return judgeQuestions.run({ input: { input, said } });
    if (said.some((one) => one.value === ALL)) return { kind: "yes" };

    const ask = `May it use ${name}?\n${shortOf.run({ input: call })}`;
    const answer = said.findLast((one) => one.ask === ask && !one.used);
    if (!answer) return { kind: "ask", asking: { ask, choices } };
    if (answer.value === YES) return { kind: "yes" };
    return { kind: "no", why: `The person said: ${answer.value}` };
  },
});
