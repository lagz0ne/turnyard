import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Heard, Job, Said, Talk } from "@/host/agent";
import { recallSlot, screenSlot } from "@/host/tools";
import type { Recall } from "@/presets/shapes";
import type { Line } from "@/thread/shapes";

// An agent with no model: the words of the task are its script. Tests use it, and you can try the
// app with it.
//
//   say Hello; ask Which one? | red | blue; push main; wait 3s; fail; say Bye
//   give say One | @b say Two
//   give #worker say One | !@b say Two     (a role of its preset; "!": immediate)
//   keep lessons The tests need Docker     (a memory, in this bank)
//   screen home [{"new-task": {"place": "top"}}]     (all blocks of this screen)
//   tick 5s       (writes the time, five times in a second)

const pace = tag<number>({ label: "script.pace", default: 0 });

type Act = { readonly verb: string; readonly rest: string };

const verbs = ["say", "ask", "push", "give", "keep", "screen", "wait", "tick", "fail"];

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

/** Keeps one memory. The same step of a thread keeps it once, also after a stop. */
const keep = operation({
  label: "script.keep",
  input: z.object({ rest: z.string(), thread: z.string(), step: z.string() }),
  depends: { recall: recallSlot.optional },
  run: async function* ({ recall }, { input: { rest, thread, step } }): AsyncGenerator<Said> {
    const [bank = "", ...words] = rest.split(" ");
    const ask: Recall = {
      kind: "remember",
      key: step,
      bank,
      text: words.join(" "),
      supersedes: [],
    };
    const got = recall.present ? await recall.value.run({ input: { thread, ask } }) : undefined;
    yield { kind: "did", name: "remember", input: rest, end: got?.good ? "done" : "failed" };
  },
});

/** Gives a screen these blocks, as an agent with the two tools does. */
const draw = operation({
  label: "script.draw",
  input: z.object({ rest: z.string(), thread: z.string() }),
  depends: { screen: screenSlot.optional },
  run: async function* (
    { screen: slot },
    { input: { rest, thread } },
  ): AsyncGenerator<Said, void, Heard> {
    if (!slot.present) return;
    const [screen = "", ...words] = rest.split(" ");
    const now = await slot.value.run({ input: { thread, wish: { kind: "read" } } });
    const version = Number(/^Version (\d+)/.exec(now.kind === "text" ? now.text : "")?.[1] ?? 0);

    const blocks = z.array(z.unknown()).parse(JSON.parse(words.join(" ")));
    const wish = { kind: "change", screen, blocks, version } as const;
    const got = await slot.value.run({ input: { thread, wish } });
    if (got.kind === "call") yield { kind: "want", call: got.call };
    else yield { kind: "text", text: got.text };
  },
});

/** One step of the script, as the host hears it. */
const act = operation({
  label: "script.act",
  input: z.object({
    act: z.custom<Act>(),
    until: z.instanceof(AbortSignal),
    thread: z.string(),
    /** Its place in the thread. */
    step: z.string(),
    /** Who gets its work, when the script does not say it. */
    to: z.string(),
  }),
  depends: { pace, keep, draw },
  run: async function* ({ pace, keep, draw }, { input, clock }): AsyncGenerator<Said, void, Heard> {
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
      case "keep":
        yield* keep.run({ input: { rest, thread: input.thread, step: input.step } });
        break;
      case "screen":
        yield* draw.run({ input: { rest, thread: input.thread } });
        break;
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

/** The steps that the words of tasks ask for. */
const stepsOf = operation({
  label: "script.stepsOf",
  input: z.object({ tasks: z.custom<Heard["words"]>() }),
  depends: { steps },
  run: ({ steps }, { input }) =>
    input.tasks.flatMap((task) => steps.run({ input: { text: task.text } })),
});

/** Says what one step says, and gives the steps of the tasks that came meanwhile. */
const more = operation({
  label: "script.more",
  input: z.object({ talk: z.custom<AsyncGenerator<Said, void, Heard>>() }),
  depends: { stepsOf },
  run: async function* ({ stepsOf }, { input: { talk } }): AsyncGenerator<Said, Act[], Heard> {
    const came: Act[] = [];
    let said = await talk.next();
    while (!said.done) {
      const { words } = yield said.value;
      came.push(...stepsOf.run({ input: { tasks: words } }));

      said = await talk.next({ words: [] });
    }

    return came;
  },
});

/** The whole turn: the steps that are left, then the end. */
const play = operation({
  label: "script.play",
  input: z.custom<Job>(),
  depends: { stepsOf, doneBefore, act, more },
  run: async function* (
    { stepsOf, doneBefore, act, more },
    { input: { thread, lines, until } },
  ): Talk {
    const told = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    const all = stepsOf.run({ input: { tasks: told } });
    const { count, last } = doneBefore.run({ input: { lines } });
    const first = yield { kind: "run", agent: thread.agent, version: "1", model: "none" };
    all.push(...stepsOf.run({ input: { tasks: first.words } }));

    const [to = ""] = Object.keys(thread.role?.delegate ?? {});
    const from = thread.turn?.from;
    for (let at = count; at < all.length; at += 1) {
      const one = all[at];
      if (!one) break;
      const step = `${from}-${at}`;
      const talk = act.run({ input: { act: one, until, thread: thread.id, step, to } });
      all.push(...(yield* more.run({ input: { talk } })));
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
  /** Milliseconds for each word that it says, and where it keeps a memory. */
  config: { pace, recall: recallSlot.optional, screen: screenSlot.optional },
  exports: { work },
});
