import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Heard, Job, Said, Talk } from "@/host/agent";
import type { Line } from "@/thread/shapes";

// An agent with no model: the words of the task are its script. Tests use it, and you can try the
// app with it.
//
//   say Hello; ask Which one? | red | blue; push main; wait 3s; fail; say Bye
//   give say One | @b say Two
//   give #worker say One | !@b say Two     (a role of its preset; "!": immediate)
//   tick 5s       (writes the time, five times in a second)

const pace = tag<number>({ label: "script.pace", default: 0 });

type Act = { readonly verb: string; readonly rest: string };

const verbs = ["say", "ask", "push", "give", "wait", "tick", "fail"];

/** The steps of a script. Words that are no script get one plain answer. */
const steps = operation({
  label: "script.steps",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }): Act[] => {
    const parts = text.split(/[;\n]/).map((part) => part.trim());
    const acts = parts
      .filter((part) => part)
      .map((part) => {
        const [verb = "", ...rest] = part.split(" ");
        return { verb: verb.toLowerCase(), rest: rest.join(" ") };
      });
    return acts.some(({ verb }) => verbs.includes(verb))
      ? acts.filter(({ verb }) => verbs.includes(verb))
      : [{ verb: "say", rest: `You said: ${text}` }];
  },
});

/** How far an earlier run came: the lines of this turn say it. */
const doneBefore = operation({
  label: "script.doneBefore",
  input: z.object({ lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { lines } }) => {
    const bodies = lines.map((line) => line.body);
    const asked = bodies
      .filter((body) => body.kind === "question")
      .map((body) => body.question)
      .filter((question) => question.about === "agent");
    const answers = bodies
      .filter((body) => body.kind === "answer")
      .filter((body) => asked.some((question) => question.id === body.question));

    const over = bodies.filter(
      (body) => body.kind === "text" || body.kind === "did" || body.kind === "outcome",
    );
    return { count: over.length + asked.length, last: answers.at(-1)?.value };
  },
});

/** One step of the script, as the host hears it. */
const act = operation({
  label: "script.act",
  input: z.object({
    act: z.custom<Act>(),
    until: z.instanceof(AbortSignal),
    /** Who gets its work, when the script does not say it. */
    to: z.string(),
  }),
  depends: { pace },
  run: async function* ({ pace }, { input, clock }): AsyncGenerator<Said, void, Heard> {
    const { verb, rest } = input.act;
    switch (verb) {
      case "say":
        if (pace > 0) {
          for (const word of rest.split(/(?<= )/)) {
            yield { kind: "grow", text: word };
            await clock.sleep(pace, input.until);
          }
        }
        yield { kind: "text", text: rest };
        break;
      case "ask": {
        const [ask = "", ...choices] = rest.split("|").map((part) => part.trim());
        yield { kind: "ask", ask, choices };
        break;
      }
      case "push":
        yield { kind: "want", call: { name: "push", input: rest } };
        break;
      case "give": {
        const tasks = rest.split("|").map((part) => {
          const words = /^(?:#(\S+) )?(?:(!)?@(\S+) )?(.*)$/.exec(part.trim()) ?? [];
          const [, role = input.to, now, thread, text = ""] = words;
          return { text, role, thread, delivery: now ? "immediate" : "queued" } as const;
        });
        const share = { tasks, back: "all" } as const;
        yield { kind: "want", call: { name: "delegate", input: `${tasks.length} tasks`, share } };
        break;
      }
      case "wait":
        yield { kind: "now", text: `wait ${rest}` };
        await clock.sleep(Number.parseFloat(rest) * 1000, input.until);
        yield { kind: "did", name: "wait", input: rest, end: "done" };
        break;
      case "tick": {
        const end = clock.currentTimeMillis() + Number.parseFloat(rest) * 1000;
        const times: string[] = [];
        for (let now = end; (now = clock.currentTimeMillis()) < end;) {
          times.push(`${now} `);
          yield { kind: "grow", text: `${now} ` };
          await clock.sleep(200, input.until);
        }
        yield { kind: "text", text: times.join("") };
        break;
      }
      default:
        yield { kind: "fault", why: rest || "The script says: fail." };
    }
  },
});

/** The whole turn: the steps that are left, then the end. */
const play = operation({
  label: "script.play",
  input: z.custom<Job>(),
  depends: { steps, doneBefore, act },
  run: async function* ({ steps, doneBefore, act }, { input: { thread, lines, until } }): Talk {
    const all = lines
      .map((line) => line.body)
      .filter((body) => body.kind === "task")
      .flatMap(({ task }) => steps.run({ input: { text: task.text } }));
    const { count, last } = doneBefore.run({ input: { lines } });
    const first = yield { kind: "run", agent: thread.agent, version: "1", model: "none" };
    const more = first.words.flatMap((task) => steps.run({ input: { text: task.text } }));
    all.push(...more);

    const [to = ""] = Object.keys(thread.role?.delegate ?? {});
    for (let at = count; at < all.length; at += 1) {
      const one = all[at];
      if (!one) break;
      const talk = act.run({ input: { act: one, until, to } });
      let step = await talk.next();
      while (!step.done) {
        const { words } = yield step.value;
        all.push(...words.flatMap((task) => steps.run({ input: { text: task.text } })));
        step = await talk.next({ words: [] });
      }
    }
    yield { kind: "end", text: last === undefined ? "Done." : `Done, with "${last}".` };
  },
});

const work = operation({
  label: "script.work",
  input: z.custom<Job>(),
  depends: { play },
  run: ({ play }, { input }) => (input.thread.agent === "script" ? play.run({ input }) : undefined),
});

export const script = capsule({
  label: "script",
  /** Milliseconds for each word that it says. */
  config: { pace },
  exports: { work },
});
