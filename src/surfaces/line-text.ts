import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { flat } from "@/parts";
import { type Body, taskShape, type Tokens } from "@/thread/shapes";

// What a line of a thread says as plain text. The command line and the terminal app both show this.

/**
 * Words of an agent can hold control characters, with which a terminal would clear the screen or fill the
 * clipboard. Only the end of a line and a tab stay.
 */
export const plain = operation({
  label: "lineText.plain",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => text.replaceAll(/(?![\n\t])\p{Cc}/gu, ""),
});

/** What a run read and wrote. New text costs the most, and text from the cache very little. */
const tokensOf = operation({
  label: "lineText.tokensOf",
  input: z.object({ tokens: z.custom<Tokens>() }),
  run: (_, { input: { tokens } }) => {
    const { fresh, written, cached, out, size } = tokens;
    return `tokens: ${fresh + written} new, ${cached} from the cache, ${out} written, context ${size}`;
  },
});

/** A session that goes on has no words of ours to name: it keeps its old ones. */
const startOf = operation({
  label: "lineText.startOf",
  input: z.object({ prompt: z.optional(z.string()) }),
  run: (_, { input: { prompt } }) =>
    prompt === undefined ? "  (starts)" : `  (starts, with our words ${prompt})`,
});

/** What runs, and who pays. */
const runOf = operation({
  label: "lineText.runOf",
  input: z.object({ body: z.custom<Extract<Body, { kind: "run" }>>() }),
  run: (_, { input: { body } }) => {
    const { agent, version, model, host, account, instead } = body;
    const pays = account === undefined ? "" : `, ${account} pays`;
    const runs = `  (${agent} ${version}, ${model}, on ${host}${pays})`;
    if (!instead) return runs;

    const why = { ended: "does not take calls any more", full: "is full" }[instead.why];
    return `! The account "${instead.account}" ${why}. Now "${account}" pays.\n${runs}`;
  },
});

/** A task of a person, or one that brings results. */
const taskOf = operation({
  label: "lineText.taskOf",
  input: z.object({ task: taskShape }),
  run: (_, { input: { task } }) => {
    if (task.results) return `> The results of ${task.results.join(", ")}`;
    const who = task.other ? `(the agent of ${task.by}) ` : "";
    return `> ${who}${task.text}${task.check ? `\n  done when this passes: ${task.check.run}` : ""}`;
  },
});

const movedOf = operation({
  label: "lineText.movedOf",
  input: z.object({ body: z.custom<Extract<Body, { kind: "moved" }>>() }),
  run: (_, { input: { body } }) => {
    const more = body.lost ? ". The work after it is only on the old machine" : "";
    return `  (from ${body.from} to ${body.to}, with its last save${more})`;
  },
});

/** The check of a task. Before the work, it is good that it fails. */
export const checkedOf = operation({
  label: "lineText.checkedOf",
  input: z.object({ body: z.custom<Extract<Body, { kind: "checked" }>>() }),
  run: (_, { input: { body } }) => {
    const { when, passed, run, text } = body;
    const good = passed === (when === "after");
    const says = `${good ? "  " : "! "}The check ${passed ? "passes" : "fails"} ${when} the work: ${run}`;
    return good || !text ? says : `${says}\n${text}`;
  },
});

/** The end of a task. A block of code starts on a line of its own. */
const closed = operation({
  label: "lineText.closed",
  input: z.object({ end: z.string(), text: z.string() }),
  depends: { flat },
  run: ({ flat }, { input }) => {
    const text = flat.run({ input: { text: input.text } });
    return `- ${input.end}.${text.startsWith("```") ? "\n" : " "}${text}`.trimEnd();
  },
});

/** One line of a thread, for a person. */
export const lineText = operation({
  label: "lineText",
  input: z.object({ thread: z.string(), body: z.custom<Body>() }),
  depends: { taskOf, tokensOf, startOf, runOf, movedOf, checkedOf, closed, flat },
  run: (deps, { input: { thread, body } }): string => {
    const { taskOf, tokensOf, startOf, runOf, movedOf, checkedOf, closed, flat } = deps;
    switch (body.kind) {
      case "task":
        return taskOf.run({ input: { task: body.task } });
      case "run":
        return runOf.run({ input: { body } });
      case "session":
        return startOf.run({ input: { prompt: body.prompt } });
      case "text":
        return flat.run({ input: { text: body.text } });
      case "did":
        return `  ${body.by ? `[${body.by}] ` : ""}${body.name} ${body.input}: ${body.end}`;
      case "work":
        return `  ${body.name} ${body.what} ${body.state === "started" ? "..." : body.state}`;
      case "used":
        return `  (${tokensOf.run({ input: { tokens: body } })})`;
      case "summary":
        return "  (its context got too long: it goes on with a summary)";
      case "full":
        return `  (its session is full: ${body.size} tokens, and its preset permits ${body.most})`;
      case "handoff":
        return `  (goes on in a fresh session. Next: ${flat.run({ input: { text: body.next } })})`;
      case "lacks":
        return `  (its folder has no skill ${body.skills.map((name) => `"${name}"`).join(", ")})`;
      case "saved":
        return `  (saved ${body.commit.slice(0, 8)}${body.left.length ? `, without ${body.left.join(", ")}` : ""})`;
      case "unsaved":
        return `  (not saved, so another thread cannot take it: ${body.why})`;
      case "joined":
        return body.both.length
          ? `  Both threads changed: ${body.both.join(", ")}`
          : `  From ${body.from}: ${body.files.join(", ") || "nothing new"}`;
      case "takes":
        return `  Takes the files of ${body.from}`;
      case "changed":
        return `! Its role may not change files, and it changed ${body.files.join(", ")} (try ${body.tries})`;
      case "checked":
        return checkedOf.run({ input: { body } });
      case "moved":
        return movedOf.run({ input: { body } });
      case "shared":
        return body.threads
          .map(
            ({ id, agent, role, text }) =>
              `+ ${id} (${role ? `${role}, ${agent}` : agent}) ${text}`,
          )
          .join("\n");
      case "back":
        return `  ${body.thread}: ${body.end.how}`;
      case "wanted":
        return `  ${body.name} ${body.input} ...`;
      case "outcome":
        return `  ${body.end}. ${body.text}`.trimEnd();
      case "question": {
        const { ask, choices } = body.question;
        const picks = choices.map((choice, i) => `  ${i + 1}  ${choice}`);
        const how = `  turnyard answer ${thread} ${choices.length ? "1" : "<words>"}`;
        return [`? ${ask}`, ...picks, how].join("\n");
      }
      case "answer":
        return `= ${body.value} (${body.by})`;
      case "fault":
        return `! ${body.why} (try ${body.tries})`;
      case "close":
        return closed.run({ input: body });
    }
  },
});
