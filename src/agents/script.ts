import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { RecordAsk } from "@/entities/shapes";
import type { Heard, Job, Said, Talk } from "@/host/agent";
import { entitySlot, HANDOFF, recallSlot, screenSlot } from "@/host/tools";
import type { Told } from "@/host/wishes";
import type { Recall } from "@/presets/shapes";
import type { Call, Line, Task, Thread } from "@/thread/shapes";

import { OURS } from "./words";

// An agent with no model: the words of the task are its script. Tests use it, and you can try the
// app with it.
//
//   say Hello; ask Which one? | red | blue; push main; wait 3s; fail; say Bye
//   give say One | @b say Two
//   give #worker say One | !@b say Two     (a role of its preset; "!": immediate)
//   keep lessons The tests need Docker     (a memory, in this bank)
//   screen home [{"new-task": {"place": "top"}}]     (all blocks of this screen)
//   tick 5s       (writes the time, five times in a second)
//   create topic Its title     (a record; then `comment topic/1 Words`. In words, "\\n" starts a line)
//   transition topic/1 close open Words     (the state that it knows is "open")
//   context 5000  (its session has so many tokens now)
//   handoff Words (when its session is full, the steps after this run in a fresh one)

const pace = tag<number>({ label: "script.pace", default: 0 });

/** How it says that its task goes on in a fresh session. */
const wishSlot = tag<Operation.Handle<Promise<Told>, { thread: string; call: Call }>>({
  label: "script.wish",
});

type Act = { readonly verb: string; readonly rest: string };

const verbs = [
  ...["say", "ask", "push", "give", "keep", "screen", "wait", "tick", "fail"],
  ...["context", "handoff", "create", "transition", "comment"],
];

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

/** Makes a record, or changes one. */
const write = operation({
  label: "script.write",
  input: z.object({ act: z.custom<Act>(), thread: z.string(), step: z.string() }),
  depends: { entity: entitySlot.optional },
  run: async function* ({ entity }, { input: { act, thread, step } }): AsyncGenerator<Said> {
    const { verb, rest } = act;
    const [record = "", ...words] = rest.replaceAll("\\n", "\n").split(" ");
    const [transition = "", saw = "", ...why] = words;
    const askOf = (): RecordAsk => {
      const text = words.join(" ");
      if (verb === "create") return { kind: "create", id: step, entity: record, title: text, text };
      if (verb === "comment") return { kind: "comment", id: step, record, text };
      return { kind: "transition", id: step, record, transition, saw, text: why.join(" ") };
    };

    const input = { thread, ask: askOf() };
    const got = entity.present ? await entity.value.run({ input }) : undefined;
    yield { kind: "did", name: verb, input: rest, end: got?.good ? "done" : "failed" };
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

/** Ends this session, and its task goes on. The last words are the line that says: this step is done. */
const handOff = operation({
  label: "script.handOff",
  input: z.object({ rest: z.string(), thread: z.string() }),
  depends: { wish: wishSlot.optional },
  run: async function* ({ wish }, { input: { rest, thread } }): AsyncGenerator<Said> {
    const call = { name: HANDOFF, input: rest, handoff: rest };
    const told = wish.present ? await wish.value.run({ input: { thread, call } }) : undefined;
    if (told?.end === "done") yield { kind: "end", text: "My session is full." };
    else yield { kind: "text", text: told?.text ?? "Nobody hears that." };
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
  depends: { pace, keep, write, draw, handOff },
  run: async function* (deps, { input, clock }): AsyncGenerator<Said, void, Heard> {
    const { pace, keep, draw, handOff } = deps;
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
      case "create":
      case "transition":
      case "comment":
        yield* deps.write.run({
          input: { act: input.act, thread: input.thread, step: input.step },
        });
        break;
      case "screen":
        yield* draw.run({ input: { rest, thread: input.thread } });
        break;
      case "context":
        yield { kind: "context", size: Number.parseInt(rest, 10), late: false };
        yield { kind: "did", name: "context", input: rest, end: "done" };
        break;
      case "handoff":
        yield* handOff.run({ input: { rest, thread: input.thread } });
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

/** The steps that the words of tasks ask for. Our own words to an agent ask for none. */
const stepsOf = operation({
  label: "script.stepsOf",
  input: z.object({ tasks: z.custom<Heard["words"]>() }),
  depends: { steps },
  run: ({ steps }, { input }) =>
    input.tasks
      .filter((task) => !task.id.startsWith(OURS))
      .flatMap((task) => steps.run({ input: { text: task.text } })),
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

/** How long its session is at the start, when its preset has a limit. Each of its programs is a fresh one,
 * and four characters are about one token. */
const sizeNow = operation({
  label: "script.sizeNow",
  input: z.object({
    thread: z.custom<Thread>(),
    told: z.custom<readonly Task[]>(),
    past: z.custom<Job["past"]>(),
  }),
  run: async function* (_, { input: { thread, told, past } }): AsyncGenerator<Said> {
    if (typeof thread.role?.maxContext !== "number") return;
    const words = [await past(), ...told.map(({ text }) => text)].join("");
    yield { kind: "context", size: Math.ceil(words.length / 4), late: false };
  },
});

/** The whole turn: the steps that are left, then the end. */
const play = operation({
  label: "script.play",
  input: z.custom<Job>(),
  depends: { stepsOf, doneBefore, sizeNow, act, more },
  run: async function* (
    { stepsOf, doneBefore, sizeNow, act, more },
    { input: { thread, lines, until, past } },
  ): Talk {
    const told = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    const all = stepsOf.run({ input: { tasks: told } });
    const { count, last } = doneBefore.run({ input: { lines } });
    const first = yield { kind: "run", agent: thread.agent, version: "1", model: "none" };
    all.push(...stepsOf.run({ input: { tasks: first.words } }));

    const before = sizeNow.run({ input: { thread, told, past } });
    all.push(...(yield* more.run({ input: { talk: before } })));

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
  config: {
    pace,
    recall: recallSlot.optional,
    entity: entitySlot.optional,
    screen: screenSlot.optional,
    wish: wishSlot.optional,
  },
  exports: { work },
});
