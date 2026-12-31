import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line } from "@/thread/shapes";

// The questions of Claude Code, and what the person answered already.

export type Asking = { readonly ask: string; readonly choices: string[] };

/** All answers are there, or this one is next. */
export type Asked =
  | { readonly kind: "answered"; readonly input: Record<string, unknown> }
  | { readonly kind: "open"; readonly asking: Asking };

const questionsShape = z.looseObject({
  questions: z.array(
    z.looseObject({
      question: z.string(),
      options: z.array(z.looseObject({ label: z.string(), description: z.optional(z.string()) })),
    }),
  ),
});

/** What the person said to this question in this turn. */
const answerTo = operation({
  label: "claude.answerTo",
  input: z.object({ ask: z.string(), lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { ask, lines } }) => {
    const bodies = lines.map((line) => line.body);
    const asked = bodies.findLast(
      (body) =>
        body.kind === "question" && body.question.about === "agent" && body.question.ask === ask,
    );
    if (asked?.kind !== "question") return undefined;
    const answer = bodies.findLast(
      (body) => body.kind === "answer" && body.question === asked.question.id,
    );
    return answer?.kind === "answer" ? answer.value : undefined;
  },
});

/** It can ask several questions at once. The person gets them one by one. */
export const answersFor = operation({
  label: "claude.answersFor",
  input: z.object({ input: z.unknown(), lines: z.custom<readonly Line[]>() }),
  depends: { answerTo },
  run: ({ answerTo }, { input: { input, lines } }): Asked => {
    const call = questionsShape.parse(input);
    const answers: Record<string, string> = {};
    for (const { question, options } of call.questions) {
      const notes = options.flatMap(({ label, description }) =>
        description ? [`${label}: ${description}`] : [],
      );
      const ask = [question, ...notes].join("\n");
      const answer = answerTo.run({ input: { ask, lines } });
      if (answer === undefined) {
        const choices = options.map((option) => option.label);
        return { kind: "open", asking: { ask, choices } };
      }
      answers[question] = answer;
    }
    return { kind: "answered", input: { ...call, answers } };
  },
});
