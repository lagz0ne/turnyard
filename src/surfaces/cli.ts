import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";

import { capsule, operation, tag } from "@tinkered/core";
import { renderUnicodeCompact } from "uqr";
import { z } from "zod/mini";

import { alarmShape } from "@/alarms/shape";
import { type Entry, headShape, makeShape, shownShape as recordView } from "@/entities/shapes";
import { sumsShape } from "@/numbers/shape";
import { upTo } from "@/numbers/sums";
import { ARCHIVE, memoryShown, planShape } from "@/presets/shapes";
import { recordShape } from "@/records/shape";
import { listedShape } from "@/secrets/shapes";
import { rowShape } from "@/stores/slots";
import { factShape } from "@/thread/crew";
import {
  type Body,
  copyShape,
  type Line,
  lineShape,
  type Thread,
  threadShape,
} from "@/thread/shapes";
import { awaits } from "@/thread/view";
import type { Why } from "@/thread/why";

import { lineText, plain } from "./line-text";
import { paste } from "./paste";

// The command line. It only calls the API, so it can do what each other surface can do.

const help = `turnyard: a queue of tasks in each thread, done by coding agents

  turnyard serve                       start the server, with a host in it
  turnyard app [<thread>]              all threads in this terminal, as on the page
  turnyard setup [codex]               get Claude Code and the image of the containers, or Codex
  turnyard login <account>             keep an API key or the token of a plan on this machine
  turnyard send <thread> <words>       put a task in a thread
      --wait       stay until it is done, or until it needs you
      --immediate  for the agent that works now, not for the end of the list
      --at <time>  start it at this time, such as 02:00
      --id <id>    the same id twice is one task
      --project <name>  --role <name>  --agent <name>  --on <machine>  also for a new thread
      --file <path>  the agent can read this file; you can give more than one
      --check <command>  the task is done only when this passes; it must fail now
      --anyway     also when there is a key in the words, which the agent then reads
  turnyard take <from> <to> [<words>]  bring the work of one thread into another
      --wait
  turnyard branch <thread> <new> <words>
                                       a new thread that knows this one, and has its files
      --role <name>  as for each new thread
      --after <task>  up to the end of this task: its id, or 1 for the first one
      --wait
  turnyard answer <thread> <answer>    answer the open question; a number picks a choice
      --wait
  turnyard list [--project <name>]     all threads: which one needs you?
  turnyard why <thread>                why does it wait?
  turnyard numbers [--days 7]          how well did it go today, or in these days?
  turnyard records [--days 7]          who said yes, used a key, or changed a rule? (UTC)
  turnyard hosts [--look]              what works on each machine, and what is missing?
      --look       look now, not at the last look
      --add <name>     a code for a new machine    --remove <name>  forget one
  turnyard join <address> <code>       this machine works for that server
  turnyard host                        start this machine, when it joined a server
  turnyard gate                        only the gate: it has your API keys, for all machines
  turnyard phone <name>                a link that signs in a phone or a computer, once
  turnyard phones [--forget <id>]      who is signed in to the page?
  turnyard keys                        which programs have a key, and what may they do?
      --add <name> --may send,read     a key for one; "answer" says yes for you
      --remove <name>                  its key ends
  turnyard webhooks <thread>           which addresses hear about it?
      --add <url> [--want question,end]  call this one when it asks, or when a task is over
      --after <n>                      also about what came after line n
      --remove <id>
  turnyard read <thread> [--after <n>] all lines after line n
      --follow     and then each new line
  turnyard preset                      which presets are there, and with which roles?
  turnyard preset show <name>          its text; "mission@2" is its second version
  turnyard preset save <file>          the text of this file is its next version
  turnyard project                     which preset does each project follow?
  turnyard project <name>              what did agents keep there, and what did you write for them?
      --instructions <file>  each thread that starts from now on reads this text first
      --forget <id>          the words of this memory go, for good
  turnyard project <name> --preset <name>
                                       select it, once: with none, nothing starts there
      --plan       another one is a migration: what does it do?
      --migrate    do it: the threads of the project end, and new ones follow the new preset
      --move <place>=<place>,...  where memories go that have no place there, or "archive"
  turnyard entity <project>            its records: which one needs you, and what can you create?
  turnyard entity <project> topic/3    one of them, with all its lines
  turnyard entity <project> topic/3 <words>
                                       write a line; "@reviewer" in it starts that role
      --transition <name>  change its state, such as close; then the words are optional
  turnyard entity <project> topic <title> [<words>]
                                       create one; the words are its first line
      --transition <name>  when more than one creates it    --id <id>  twice is one
  turnyard screens                     the file of your screens, for the page and the terminal
      --save <file>  this file is the next version
      --undo         take the last change back
      --first        our own screens again
  turnyard secrets                     which passwords and keys can agents use, and for what?
  turnyard secret <NAME> --host <name> --project <name>
                                       keep one: it asks for the text, or reads it from a pipe
      --keep         the text stays, and only the addresses or projects change
      --close        take each yes for it back
      --remove       it goes, for good
  turnyard pause                       no new work starts; what works now goes to its end
      --on <machine>  --account <account>  only the new work there, or with this account
  turnyard resume                      new work starts again, with the same flags
  turnyard stop <thread>               end the turn; the list waits
      --all        also the threads that it started
  turnyard go <thread>                 go on with the list
  turnyard use <thread> <account>      this account pays, from the next run on
  turnyard use <thread> --on <machine> this machine works on it, from the next run on
  turnyard edit <thread> <task> <words>
  turnyard move <thread> <task> [--before <task>]
  turnyard drop <thread> <task>
  turnyard delete <thread> --yes       all of it goes, for good: its words, files and saves

  --json prints the answer of the server as it is.
  Exit codes: 0 done, 1 a fault, 2 wrong words, 10 it needs you.
`;

type Out = { write(text: string): unknown };

/** How it calls the server. Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "cli.wire" });
const url = tag<string>({ label: "cli.url" });
const key = tag<string>({ label: "cli.key" });
const stdout = tag<Out>({ label: "cli.stdout" });
/** For what is not the answer, such as text that still grows. */
const stderr = tag<Out>({ label: "cli.stderr" });
/** Someone looks at it: then it can show text that grows, and tell the terminal its state. */
const terminal = tag<boolean>({ label: "cli.terminal", default: false });
const by = tag<string>({ label: "cli.by", default: "you" });

const stdin = tag<NodeJS.ReadableStream & { readonly isTTY?: boolean }>({ label: "cli.stdin" });

const NEEDS_YOU = 10;

/** The server said no, or it is not there. */
class Refused extends Error {}

const print = operation({
  label: "cli.print",
  input: z.object({ text: z.string() }),
  depends: { plain, stdout: stdout.required },
  run: ({ plain, stdout }, { input }) => {
    stdout.write(`${plain.run({ input })}\n`);
  },
});

const HINT = `
  turnyard secret <NAME> --host <name> --project <name>   keeps it for agents, unseen
  --anyway                                                sends it as it is`;

const call = operation({
  label: "cli.call",
  input: z.object({
    method: z.optional(z.string()),
    path: z.string(),
    body: z.optional(z.record(z.string(), z.unknown())),
    bytes: z.optional(z.instanceof(Uint8Array<ArrayBuffer>)),
    headers: z.optional(z.record(z.string(), z.string())),
  }),
  depends: { wire: wire.required, url: url.required, key: key.required },
  run: async ({ wire, url, key }, { input, signal }) => {
    const { method = "GET", path, body, bytes, headers } = input;
    const got = await wire(new URL(path, url), {
      method,
      headers: { ...headers, authorization: `Bearer ${key}` },
      body: body ? JSON.stringify(body) : bytes,
      signal,
    });
    if (got.ok) return got;

    const said = z
      .object({ why: z.string(), isKey: z.optional(z.boolean()) })
      .safeParse(await got.json().catch(() => null));
    if (!said.success) throw new Refused(`The server answered ${got.status}.`);
    throw new Refused(`${said.data.why}${said.data.isKey ? HINT : ""}`);
  },
});

/** The state for terminals that know "OSC 7501", such as Rex. Others ignore it. */
const status = operation({
  label: "cli.status",
  input: z.object({ state: z.enum(["working", "blocked", "done", "error"]), text: z.string() }),
  depends: { note: stderr.required, terminal },
  run: ({ note, terminal }, { input: { state, text } }) => {
    if (!terminal) return;
    const kind = state === "blocked" ? ":kind=question" : "";
    const words = Buffer.from(text.slice(0, 200)).toString("base64");
    note.write(`\u001b]7501;state=${state}${kind}:app=turnyard:msg=${words}\u001b\\`);
  },
});

const threadIn = z.object({ thread: threadShape });

const linesShape = z.object({ lines: z.array(lineShape) });

const pathOf = operation({
  label: "cli.pathOf",
  input: z.object({ parts: z.array(z.string()) }),
  run: (_, { input: { parts } }) => `/${parts.map((part) => encodeURIComponent(part)).join("/")}`,
});

/** The events of a stream, one after the other. */
const eventsOf = operation({
  label: "cli.eventsOf",
  input: z.object({ got: z.instanceof(Response) }),
  run: async function* (_, { input: { got } }) {
    const text = new TextDecoder();
    let rest = "";
    for await (const bytes of got.body ?? []) {
      rest += text.decode(bytes, { stream: true });
      const frames = rest.split("\n\n");
      rest = frames.pop() ?? "";
      for (const frame of frames) {
        const data = frame.split("\n").find((line) => line.startsWith("data: "));
        if (data) yield { grow: frame.startsWith("event: grow"), data: JSON.parse(data.slice(6)) };
      }
    }
  },
});

type Seen = { readonly line: Line } | { readonly grow: string };

/** Each line of a thread as it comes. When the link breaks, it goes on after the last line. */
const watch = operation({
  label: "cli.watch",
  input: z.object({ thread: z.string(), after: z.number() }),
  depends: { call, eventsOf },
  run: async function* ({ call, eventsOf }, { input, clock, signal }): AsyncGenerator<Seen> {
    let { after } = input;
    const path = `/threads/${encodeURIComponent(input.thread)}/lines`;
    const headers = { accept: "text/event-stream" };
    let broken = 0;
    while (!signal.aborted) {
      try {
        const got = await call.run({ input: { path: `${path}?after=${after}`, headers } });
        broken = 0;
        for await (const { grow, data } of eventsOf.run({ input: { got } })) {
          if (grow) {
            yield { grow: z.string().parse(data) };
            continue;
          }
          const line = lineShape.parse(data);
          after = line.n;
          yield { line };
        }
      } catch (error) {
        broken += 1;
        if (error instanceof Refused || broken > 60) throw error;
      }
      await clock.sleep(1000, signal);
    }
  },
});

/** It is the task, or one with results for it: that name starts with the name of the task. */
const isPart = operation({
  label: "cli.isPart",
  input: z.object({ task: z.string(), one: z.string() }),
  run: (_, { input: { task, one } }) => one === task || one.startsWith(`${task} `),
});

/** What a line means for someone who waits for one task. */
const meaning = operation({
  label: "cli.meaning",
  input: z.object({
    body: z.custom<Body>(),
    /** None: they only look. */
    task: z.optional(z.string()),
    started: z.boolean(),
  }),
  depends: { isPart },
  run: ({ isPart }, { input: { body, task, started } }): number | undefined => {
    if (task === undefined) return undefined;
    if (body.kind === "question") return NEEDS_YOU;
    if (body.kind !== "close") return undefined;
    if (!started && !isPart.run({ input: { task, one: body.task } })) return undefined;
    return body.end === "done" ? 0 : 1;
  },
});

/** Prints lines, and text that grows until its line comes. */
const printer = operation({
  label: "cli.printer",
  input: z.object({ thread: z.string() }),
  depends: { lineText, plain, print, note: stderr.required, terminal },
  run: ({ lineText, plain, print, note, terminal }, { input: { thread } }) => {
    let grew = false;
    return (seen: Seen) => {
      if ("line" in seen) {
        // The whole text comes in place of the text that grew.
        if (grew) note.write("\r\u001b[K");
        grew = false;
        print.run({ input: { text: lineText.run({ input: { thread, body: seen.line.body } }) } });
      } else if (terminal) {
        note.write(plain.run({ input: { text: seen.grow } }));
        grew = true;
      }
    };
  },
});

/** False: the task is done, but results of other threads are still to come, or came after `n`. */
const isOver = operation({
  label: "cli.isOver",
  input: z.object({ thread: z.string(), task: z.string(), code: z.number(), n: z.number() }),
  depends: { call, pathOf, awaits, isPart },
  run: async (deps, { input: { thread, task, code, n } }) => {
    const { call, pathOf, awaits, isPart } = deps;
    if (code !== 0) return true;

    const path = pathOf.run({ input: { parts: ["threads", thread] } });
    const got = await call.run({ input: { path } });
    const state = threadIn.parse(await got.json()).thread;
    if (awaits.run({ input: { thread: state } })) return false;

    const more = await call.run({ input: { path: `${path}/lines?after=${n}` } });
    const { lines } = linesShape.parse(await more.json());
    const began = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    return ![...state.waiting, ...began].some(({ id }) => isPart.run({ input: { task, one: id } }));
  },
});

/** How the command ends after this line. None: it waits for the next one. */
const endCode = operation({
  label: "cli.endCode",
  input: z.object({
    thread: z.string(),
    task: z.optional(z.string()),
    line: lineShape,
    started: z.boolean(),
  }),
  depends: { meaning, isOver },
  run: async ({ meaning, isOver }, { input: { thread, task, line, started } }) => {
    const code = meaning.run({ input: { body: line.body, task, started } });
    if (code === undefined || task === undefined) return undefined;

    const over = await isOver.run({ input: { thread, task, code, n: line.n } });
    return over ? code : undefined;
  },
});

/** Prints each line until the task is done, or until it needs a person. */
const waitFor = operation({
  label: "cli.waitFor",
  input: z.object({ thread: z.string(), after: z.number(), task: z.optional(z.string()) }),
  depends: { watch, printer, endCode, status },
  run: async (deps, { input: { thread, after, task } }): Promise<number> => {
    const { watch, printer, endCode, status } = deps;

    const prints = printer.run({ input: { thread } });
    let started = false;
    status.run({ input: { state: "working", text: thread } });

    for await (const seen of watch.run({ input: { thread, after } })) {
      prints(seen);
      if ("grow" in seen) continue;

      const { body } = seen.line;
      started ||= body.kind === "task" && body.task.id === task;
      const code = await endCode.run({ input: { thread, task, line: seen.line, started } });
      if (code === undefined) continue;

      const over = code === 0 ? "done" : "error";
      status.run({ input: { state: code === NEEDS_YOU ? "blocked" : over, text: thread } });
      return code;
    }
    return 0;
  },
});

/** The next time that a clock shows this, or a whole date. */
const timeOf = operation({
  label: "cli.timeOf",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text }, clock }): number => {
    const now = clock.currentTimeMillis();

    const [, hour, minute] = /^(\d{1,2}):(\d{2})$/.exec(text) ?? [];
    if (hour === undefined) {
      const time = Date.parse(text);
      if (Number.isNaN(time)) throw new Refused(`"${text}" is not a time, such as 02:00.`);
      return time;
    }

    const next = new Date(now);
    next.setHours(Number(hour), Number(minute), 0, 0);
    if (next.getTime() <= now) next.setDate(next.getDate() + 1);
    return next.getTime();
  },
});

const flagShape = z.union([z.string(), z.boolean(), z.array(z.string())]);

type Words = {
  readonly args: readonly string[];
  readonly flags: Readonly<Record<string, string | boolean | string[] | undefined>>;
};

const words = z.custom<Words>();

/** Changes a thread, and answers its new state. */
const changes = operation({
  label: "cli.changes",
  input: z.object({
    method: z.string(),
    parts: z.array(z.string()),
    body: z.optional(z.record(z.string(), z.unknown())),
    headers: z.optional(z.record(z.string(), z.string())),
    json: z.boolean(),
  }),
  depends: { call, pathOf, print },
  run: async ({ call, pathOf, print }, { input: { parts, json, ...rest } }): Promise<Thread> => {
    const got = await call.run({ input: { ...rest, path: pathOf.run({ input: { parts } }) } });
    const all: unknown = await got.json();
    if (json) print.run({ input: { text: JSON.stringify(all) } });
    return threadIn.parse(all).thread;
  },
});

const flag = z.optional(z.string());

const sendFlags = z.object({
  id: flag,
  at: flag,
  project: flag,
  agent: flag,
  on: flag,
  role: flag,
  check: flag,
  file: z._default(z.array(z.string()), []),
});

/** Waits for a task that is in the thread now. */
const waitSent = operation({
  label: "cli.waitSent",
  input: z.object({ thread: threadShape, task: z.string() }),
  depends: { waitFor },
  run: ({ waitFor }, { input: { thread, task } }) => {
    const { id, question, waiting, last } = thread;
    const isNew = waiting.some((each) => each.id === task);
    // Its lines can be there already: a question that is open, or a task that is not new.
    const before = question ? Number(question.id.slice(1)) - 1 : last;
    return waitFor.run({ input: { thread: id, after: isNew ? before : 0, task } });
  },
});

/** Puts a task in a thread. Then it says so, or waits for it. */
const sendTask = operation({
  label: "cli.sendTask",
  input: z.object({
    thread: z.string(),
    body: z.record(z.string(), z.unknown()),
    flags: z.custom<Words["flags"]>(),
  }),
  depends: { changes, waitSent, by, print },
  run: async (deps, { input: { thread, body, flags }, random }) => {
    const { changes, waitSent, by, print } = deps;
    const { id = random.uuid() } = sendFlags.parse(flags);

    const state = await changes.run({
      input: {
        method: "POST",
        parts: ["threads", thread, "tasks"],
        body: { ...body, by, anyway: flags.anyway },
        headers: { "idempotency-key": id },
        json: Boolean(flags.json),
      },
    });
    if (flags.wait) return waitSent.run({ input: { thread: state, task: id } });
    if (!flags.json) print.run({ input: { text: `Sent to ${thread}. The task is ${id}.` } });
    return 0;
  },
});

/** Brings a file to the server. The task names it then. */
const addFile = operation({
  label: "cli.addFile",
  input: z.object({ thread: z.string(), project: z.optional(z.string()), path: z.string() }),
  depends: { call },
  run: async ({ call }, { input: { thread, project, path } }) => {
    const body = await readFile(path).catch(() => undefined);
    if (!body) throw new Refused(`There is no file "${path}".`);

    const about = new URLSearchParams({
      thread,
      name: basename(path),
      ...(project && { project }),
    });
    const got = await call.run({
      input: { method: "POST", path: `/files?${about}`, bytes: new Uint8Array(body) },
    });
    return copyShape.parse(await got.json());
  },
});

const send = operation({
  label: "cli.send",
  input: words,
  depends: { sendTask, timeOf, addFile },
  run: async ({ sendTask, timeOf, addFile }, { input: { args, flags } }) => {
    const [thread = "", ...text] = args;
    const { at, project, agent, on, role, check, file } = sendFlags.parse(flags);

    const delivery = flags.immediate ? "immediate" : "queued";
    const notBefore = at === undefined ? undefined : timeOf.run({ input: { text: at } });
    const files = [];
    for (const path of file) {
      files.push(await addFile.run({ input: { thread, project, path } }));
    }
    const said = {
      text: text.join(" "),
      delivery,
      notBefore,
      files: files.length ? files : undefined,
    };
    const body = { ...said, project, agent, on, role, check };
    return sendTask.run({ input: { thread, body, flags } });
  },
});

const take = operation({
  label: "cli.take",
  input: words,
  depends: { sendTask },
  run: ({ sendTask }, { input: { args, flags } }) => {
    const [from = "", thread = "", ...text] = args;
    const { role } = sendFlags.parse(flags);

    const body = { take: from, text: text.join(" ") || undefined, role };
    return sendTask.run({ input: { thread, body, flags } });
  },
});

/** The id of a task that is done. A number counts them from the first one. */
const doneTask = operation({
  label: "cli.doneTask",
  input: z.object({ thread: z.string(), task: z.string() }),
  depends: { call, pathOf },
  run: async ({ call, pathOf }, { input: { thread, task } }) => {
    if (!/^\d{1,6}$/.test(task)) return task;

    const path = pathOf.run({ input: { parts: ["threads", thread, "lines"] } });
    let left = Number(task);
    let after = 0;
    for (;;) {
      const got = await call.run({ input: { path: `${path}?after=${after}` } });
      const { lines } = linesShape.parse(await got.json());
      if (!lines.length) throw new Refused(`${thread} has no done task ${task}.`);

      for (const { n, body } of lines) {
        after = n;
        if (body.kind === "close" && body.end === "done" && (left -= 1) === 0) return body.task;
      }
    }
  },
});

const branch = operation({
  label: "cli.branch",
  input: words,
  depends: { sendTask, doneTask },
  run: async ({ sendTask, doneTask }, { input: { args, flags } }) => {
    const [from = "", thread = "", ...text] = args;
    const task = z.optional(z.string()).parse(flags.after);
    const after =
      task === undefined ? undefined : await doneTask.run({ input: { thread: from, task } });

    const { role } = sendFlags.parse(flags);
    const body = { branch: { thread: from, after }, text: text.join(" "), role };
    return sendTask.run({ input: { thread, body, flags } });
  },
});

const answer = operation({
  label: "cli.answer",
  input: words,
  depends: { call, pathOf, changes, waitFor, by, print },
  run: async (deps, { input: { args, flags } }) => {
    const { call, pathOf, changes, waitFor, by, print } = deps;
    const [thread = "", ...text] = args;
    const got = await call.run({
      input: { path: pathOf.run({ input: { parts: ["threads", thread] } }) },
    });
    const { question, turn, last } = threadIn.parse(await got.json()).thread;
    if (!question) throw new Refused(`${thread} has no open question.`);

    await changes.run({
      input: {
        method: "POST",
        parts: ["threads", thread, "answers"],
        body: { question: question.id, value: text.join(" "), by, anyway: flags.anyway },
        json: Boolean(flags.json),
      },
    });
    if (flags.wait) return waitFor.run({ input: { thread, after: last, task: turn?.task.id } });
    if (!flags.json) print.run({ input: { text: `Answered: ${question.ask}` } });
    return 0;
  },
});

const listShape = z.object({ threads: z.array(rowShape), alarms: z.array(alarmShape) });

const list = operation({
  label: "cli.list",
  input: words,
  depends: { call, print },
  run: async ({ call, print }, { input: { flags } }) => {
    const project = z.optional(z.string()).parse(flags.project);
    const query = project === undefined ? "" : `?project=${encodeURIComponent(project)}`;
    const got = await call.run({ input: { path: `/threads${query}` } });
    const { threads, alarms } = listShape.parse(await got.json());
    if (flags.json) {
      print.run({ input: { text: JSON.stringify({ threads, alarms }) } });
      return 0;
    }

    for (const { title, text, threads } of alarms) {
      const about = threads.length ? ` (${threads.join(", ")})` : "";
      print.run({ input: { text: `! ${title}. ${text}${about}` } });
    }

    const width = Math.max(0, ...threads.map((row) => row.id.length));
    for (const { id, state, title } of threads) {
      print.run({ input: { text: `${state.padEnd(9)}  ${id.padEnd(width)}  ${title}` } });
    }
    if (!threads.length) print.run({ input: { text: "No threads yet." } });
    return 0;
  },
});

/** The reason in words. */
/** What stops a thread on one machine, and who has its places. */
const showPlaces = operation({
  label: "cli.showPlaces",
  input: z.object({
    host: z.object({
      name: z.string(),
      most: z.number(),
      has: z.readonly(z.array(z.object({ id: z.string(), title: z.string() }))),
      state: z.enum(["ready", "off", "old", "cannot", "out", "paused", "unpaid"]),
      account: z.optional(z.string()),
    }),
  }),
  run: (_, { input: { host } }) => {
    const { name, most, has, state, account } = host;
    if (state === "paused") {
      return [`  ${name}: you paused it.`, `    turnyard resume --on ${name}`];
    }

    if (state === "unpaid") {
      return [
        `  ${name}: you paused the account "${account}".`,
        `    turnyard resume --account ${account}`,
      ];
    }
    if (state === "off") return [`  ${name}: it is off. Nobody heard it for some minutes.`];
    if (state === "old") return [`  ${name}: its Turnyard is too old. Update it there.`];
    if (state === "cannot") return [`  ${name}: it has no account for this agent.`];
    if (state === "out") return [`  ${name}: it has the files, and the project does not name it.`];
    return [
      `  ${name}: ${has.length} of ${most} places taken`,
      ...has.map(({ id, title }) => `    ${id}  ${title}`),
    ];
  },
});

const explain = operation({
  label: "cli.explain",
  input: z.object({ thread: z.string(), why: z.custom<Why>() }),
  depends: { showPlaces },
  run: ({ showPlaces }, { input: { thread, why } }): string[] => {
    const { reason, now } = why;
    const inSeconds = (at: number) => `${Math.max(0, Math.ceil((at - now) / 1000))} seconds`;
    switch (reason.kind) {
      case "nothing":
        return ["Nothing waits. Send it a task."];
      case "you":
        return [`It waits for you: ${reason.ask}`, `  turnyard answer ${thread} <answer>`];
      case "runs":
        return [`It works now, on ${reason.host}.`];
      case "children":
        return [`It waits for its threads: ${reason.threads.join(", ")}`];
      case "stopped":
        return ["Someone stopped it.", `  turnyard go ${thread}`];
      case "paused":
        return ["You paused all new work.", "  turnyard resume"];
      case "call":
        return [`It waits for "${reason.call}", ${inSeconds(reason.until)} at most.`];
      case "until":
        return reason.tries
          ? [`Try ${reason.tries} failed. The next one is in ${inSeconds(reason.until)}.`]
          : [`It waits until ${new Date(reason.until).toLocaleTimeString()}.`];
      case "place":
        return [
          "It waits for a free place.",
          ...reason.hosts.flatMap((host) => showPlaces.run({ input: { host } })),
        ];
    }
  },
});

const why = operation({
  label: "cli.why",
  input: words,
  depends: { call, pathOf, explain, print },
  run: async ({ call, pathOf, explain, print }, { input: { args, flags } }) => {
    const [thread = ""] = args;
    const path = pathOf.run({ input: { parts: ["threads", thread, "why"] } });
    const got: Why = await (await call.run({ input: { path } })).json();
    if (flags.json) {
      print.run({ input: { text: JSON.stringify(got) } });
      return 0;
    }

    const { lease, host, trace } = got.run ?? {};
    const last = got.run ? [`  last run: ${lease} on ${host}, trace ${trace}`] : [];
    const text = [...explain.run({ input: { thread, why: got } }), ...last].join("\n");
    print.run({ input: { text } });
    return 0;
  },
});

const hostShape = z.object({
  name: z.string(),
  most: z.number(),
  has: z.array(z.object({ id: z.string(), title: z.string() })),
  off: z.boolean(),
  old: z._default(z.boolean(), false),
  paused: z._default(z.boolean(), false),
  heard: z.optional(z.number()),
  looked: z.optional(z.number()),
  facts: z.optional(z.array(factShape)),
});

const hostsShape = z.object({ now: z.number(), hosts: z.array(hostShape) });

/** One host, for a person. */
const showHost = operation({
  label: "cli.showHost",
  input: z.object({ now: z.number(), host: hostShape }),
  run: (_, { input: { now, host } }) => {
    const { name, most, has, off, old, paused, looked, facts = [] } = host;
    const out = old ? "its Turnyard is too old. Update it there" : "it is off";

    const width = Math.max(0, ...facts.map((fact) => fact.name.length));
    const age = Math.round((now - (looked ?? now)) / 1000);
    const ago = age < 120 ? `${age} seconds` : `${Math.round(age / 60)} minutes`;
    return [
      `${name}: ${off ? out : `${has.length} of ${most} places taken`}`,
      ...(paused ? [`  You paused it. It takes no new work: turnyard resume --on ${name}`] : []),
      ...has.map(({ id, title }) => `    ${id}  ${title}`),
      looked === undefined ? "  It did not look yet." : `  ${ago} ago:`,
      ...facts.map((fact) => {
        const state = fact.ok ? "ok     " : "missing";
        return `  ${state}  ${fact.name.padEnd(width)}  ${fact.text}`;
      }),
    ].join("\n");
  },
});

/** Something ends at the server: a machine, a phone, a key or a webhook. */
const remove = operation({
  label: "cli.remove",
  input: z.object({ parts: z.array(z.string()), text: z.string(), json: z.boolean() }),
  depends: { call, pathOf, print },
  run: async ({ call, pathOf, print }, { input: { parts, text, json } }) => {
    await call.run({ input: { method: "DELETE", path: pathOf.run({ input: { parts } }) } });
    if (!json) print.run({ input: { text } });
    return 0;
  },
});

/** What you type on the new machine. */
const addHost = operation({
  label: "cli.addHost",
  input: z.object({ name: z.string(), json: z.boolean() }),
  depends: { call, print },
  run: async ({ call, print }, { input: { name, json } }) => {
    const got = await call.run({ input: { method: "POST", path: "/hosts", body: { name } } });
    const sent = z
      .object({ url: z.string(), code: z.string(), until: z.number() })
      .parse(await got.json());

    const until = new Date(sent.until).toLocaleTimeString();
    const text = [
      `On ${name}, run:`,
      `  turnyard join ${sent.url} ${sent.code}`,
      "  turnyard host",
      `The code works once, until ${until}.`,
      `Then name "${name}" in the "machines" of a project, in turnyard.json.`,
    ].join("\n");
    print.run({ input: { text: json ? JSON.stringify(sent) : text } });
    return 0;
  },
});

const hosts = operation({
  label: "cli.hosts",
  input: words,
  depends: { call, remove, addHost, showHost, print },
  run: async ({ call, remove, addHost, showHost, print }, { input: { flags } }) => {
    if (typeof flags.add === "string") {
      return addHost.run({ input: { name: flags.add, json: Boolean(flags.json) } });
    }
    if (typeof flags.remove === "string") {
      const text = `${flags.remove} can not work here any more.`;
      return remove.run({
        input: { parts: ["hosts", flags.remove], text, json: Boolean(flags.json) },
      });
    }

    const press = { method: "POST", path: "/hosts/look" };
    const got = await call.run({ input: flags.look ? press : { path: "/hosts" } });
    const { now, hosts } = hostsShape.parse(await got.json());

    const text = hosts.map((host) => showHost.run({ input: { now, host } })).join("\n");
    print.run({ input: { text: flags.json ? JSON.stringify({ now, hosts }) : text } });
    return 0;
  },
});

/** A link for one phone. A terminal shows it as a picture too, for the camera. */
const phone = operation({
  label: "cli.phone",
  input: words,
  depends: { call, print, terminal },
  run: async ({ call, print, terminal }, { input: { args, flags } }) => {
    const body = { name: args.join(" ") };
    const got = await call.run({ input: { method: "POST", path: "/phones", body } });
    const sent = z.object({ link: z.string(), until: z.number() }).parse(await got.json());

    const picture = terminal ? `${renderUnicodeCompact(sent.link)}\n` : "";
    const until = new Date(sent.until).toLocaleTimeString();
    const text = `${picture}${sent.link}\nIt works once, until ${until}.`;
    print.run({ input: { text: flags.json ? JSON.stringify(sent) : text } });
    return 0;
  },
});

const phonesShape = z.object({
  phones: z.array(z.object({ id: z.string(), name: z.string(), at: z.number() })),
});

const phones = operation({
  label: "cli.phones",
  input: words,
  depends: { call, remove, print },
  run: async ({ call, remove, print }, { input: { flags } }) => {
    if (typeof flags.forget === "string") {
      const text = "It must sign in again.";
      return remove.run({
        input: { parts: ["phones", flags.forget], text, json: Boolean(flags.json) },
      });
    }

    const got = await call.run({ input: { path: "/phones" } });
    const { phones } = phonesShape.parse(await got.json());
    const rows = phones.map(
      ({ id, name, at }) => `${id}  ${new Date(at).toLocaleDateString()}  ${name}`,
    );
    const text = rows.join("\n") || "Nobody is signed in. Run: turnyard phone <name>";
    print.run({ input: { text: flags.json ? JSON.stringify(phones) : text } });
    return 0;
  },
});

const keysShape = z.object({
  keys: z.array(z.object({ name: z.string(), may: z.array(z.string()), at: z.number() })),
});

/** A key for a program. */
const addKey = operation({
  label: "cli.addKey",
  input: words,
  depends: { call, print },
  run: async ({ call, print }, { input: { flags } }) => {
    if (typeof flags.may !== "string") throw new Refused("Say what it may do: --may send,read");
    const body = { name: flags.add, may: flags.may.split(",") };
    const got = await call.run({ input: { method: "POST", path: "/keys", body } });
    const sent = z.object({ name: z.string(), key: z.string() }).parse(await got.json());

    const text = `${sent.key}\nThe key of ${sent.name}. You see it only now.`;
    print.run({ input: { text: flags.json ? JSON.stringify(sent) : text } });
    return 0;
  },
});

const keys = operation({
  label: "cli.keys",
  input: words,
  depends: { call, remove, addKey, print },
  run: async ({ call, remove, addKey, print }, { input }) => {
    const { flags } = input;
    if (flags.add !== undefined) return addKey.run({ input });
    if (typeof flags.remove === "string") {
      const text = `The key of ${flags.remove} ended.`;
      return remove.run({
        input: { parts: ["keys", flags.remove], text, json: Boolean(flags.json) },
      });
    }

    const got = await call.run({ input: { path: "/keys" } });
    const { keys } = keysShape.parse(await got.json());
    const rows = keys.map(
      ({ name, may, at }) => `${name}  ${new Date(at).toLocaleDateString()}  may ${may.join(", ")}`,
    );
    const text = rows.join("\n") || "No program has a key.";
    print.run({ input: { text: flags.json ? JSON.stringify(keys) : text } });
    return 0;
  },
});

const afterOf = operation({
  label: "cli.afterOf",
  input: words,
  run: (_, { input: { flags } }) => {
    const after = Number(flags.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new Refused("--after needs a number.");
    return after;
  },
});

const webhooksShape = z.object({
  webhooks: z.array(
    z.object({
      id: z.string(),
      url: z.string(),
      want: z.array(z.string()),
      told: z.number(),
      failed: z.optional(z.object({ times: z.number(), next: z.number() })),
      off: z.optional(z.boolean()),
    }),
  ),
});

type Webhook = z.infer<typeof webhooksShape>["webhooks"][number];

const showWebhook = operation({
  label: "cli.showWebhook",
  input: z.custom<Webhook>(),
  run: (_, { input: { id, url, want, failed, off } }) => {
    const again = failed ? new Date(failed.next).toLocaleTimeString() : "";
    const state = off ? "it did not answer for three days, so it is off" : `again at ${again}`;
    const row = `${id}  ${url}  ${want.join(", ")}`;
    return failed ? `${row}\n    ${failed.times} calls failed: ${state}` : row;
  },
});

const addWebhook = operation({
  label: "cli.addWebhook",
  input: words,
  depends: { call, pathOf, afterOf, print },
  run: async ({ call, pathOf, afterOf, print }, { input }) => {
    const { args, flags } = input;
    const path = pathOf.run({ input: { parts: ["threads", args[0] ?? "", "webhooks"] } });
    const body = {
      url: flags.add,
      want: String(flags.want ?? "question,end").split(","),
      after: flags.after === undefined ? undefined : afterOf.run({ input }),
    };
    const got = await call.run({ input: { method: "POST", path, body } });
    const sent = z.object({ id: z.string(), secret: z.string() }).parse(await got.json());

    const text = `${sent.secret}\nIts secret: with it, the program checks that a call is from here. You see it only now.`;
    print.run({ input: { text: flags.json ? JSON.stringify(sent) : text } });
    return 0;
  },
});

const webhooks = operation({
  label: "cli.webhooks",
  input: words,
  depends: { call, pathOf, remove, addWebhook, showWebhook, print },
  run: async ({ call, pathOf, remove, addWebhook, showWebhook, print }, { input }) => {
    const { args, flags } = input;
    if (flags.add !== undefined) return addWebhook.run({ input });

    const parts = ["threads", args[0] ?? "", "webhooks"];
    if (typeof flags.remove === "string") {
      const text = "It hears nothing any more.";
      return remove.run({
        input: { parts: [...parts, flags.remove], text, json: Boolean(flags.json) },
      });
    }

    const got = await call.run({ input: { path: pathOf.run({ input: { parts } }) } });
    const { webhooks } = webhooksShape.parse(await got.json());
    const rows = webhooks.map((input) => showWebhook.run({ input }));
    const text = rows.join("\n") || "No address hears about it.";
    print.run({ input: { text: flags.json ? JSON.stringify(webhooks) : text } });
    return 0;
  },
});

const read = operation({
  label: "cli.read",
  input: words,
  depends: { call, pathOf, afterOf, waitFor, lineText, print },
  run: async (deps, { input }) => {
    const { call, pathOf, afterOf, waitFor, lineText, print } = deps;
    const [thread = ""] = input.args;
    const path = pathOf.run({ input: { parts: ["threads", thread, "lines"] } });
    let after = afterOf.run({ input });
    if (input.flags.follow) return waitFor.run({ input: { thread, after } });

    for (;;) {
      const got = await call.run({ input: { path: `${path}?after=${after}` } });
      const { lines } = linesShape.parse(await got.json());
      if (!lines.length) return 0;

      for (const line of lines) {
        const text = lineText.run({ input: { thread, body: line.body } });
        print.run({ input: { text: input.flags.json ? JSON.stringify(line) : text } });
        after = line.n;
      }
    }
  },
});

/** The short commands: one call, and one line about it. */
const simple = operation({
  label: "cli.simple",
  input: z.object({
    words,
    method: z.string(),
    parts: z.array(z.string()),
    body: z.optional(z.record(z.string(), z.unknown())),
    done: z.string(),
  }),
  depends: { changes, print },
  run: async ({ changes, print }, { input: { words, done, ...call } }) => {
    const json = Boolean(words.flags.json);
    await changes.run({ input: { ...call, json } });
    if (!json) print.run({ input: { text: done } });
    return 0;
  },
});

const stop = operation({
  label: "cli.stop",
  input: words,
  depends: { simple },
  run: ({ simple }, { input: words }) => {
    const [thread = ""] = words.args;
    const { all = false } = words.flags;
    const parts = ["threads", thread, "stop"];
    const done = `Stopped ${thread}${all ? ", and the threads that it started" : ""}.`;
    return simple.run({ input: { words, method: "POST", parts, body: { all }, done } });
  },
});

const go = operation({
  label: "cli.go",
  input: words,
  depends: { simple },
  run: ({ simple }, { input: words }) => {
    const [thread = ""] = words.args;
    const parts = ["threads", thread, "go"];
    return simple.run({ input: { words, method: "POST", parts, done: `${thread} goes on.` } });
  },
});

const pausesShape = z.object({
  paused: z.array(z.object({ kind: z.string(), name: z.string() })),
});

/** You pause new work, or it goes on. It shows what is paused then. */
const turnPause = operation({
  label: "cli.turnPause",
  input: z.object({ words, on: z.boolean() }),
  depends: { call, print },
  run: async ({ call, print }, { input: { words, on } }) => {
    const { on: machine, account, json } = words.flags;
    const named = [
      ...(machine === undefined ? [] : [{ kind: "machine", name: machine }]),
      ...(account === undefined ? [] : [{ kind: "account", name: account }]),
    ];
    let body: unknown;
    for (const what of named.length ? named : [{ kind: "all" }]) {
      const got = await call.run({
        input: { method: on ? "POST" : "DELETE", path: "/pauses", body: what },
      });
      body = await got.json();
    }
    if (json) {
      print.run({ input: { text: JSON.stringify(body) } });
      return 0;
    }

    const all = pausesShape.parse(body).paused.map(({ kind, name }) => `${kind} ${name}`.trim());
    const rest = all.length ? `Paused: ${all.join(", ")}.` : "Nothing is paused.";
    print.run({ input: { text: rest } });
    return 0;
  },
});

const pause = operation({
  label: "cli.pause",
  input: words,
  depends: { turnPause },
  run: ({ turnPause }, { input }) => turnPause.run({ input: { words: input, on: true } }),
});

const resume = operation({
  label: "cli.resume",
  input: words,
  depends: { turnPause },
  run: ({ turnPause }, { input }) => turnPause.run({ input: { words: input, on: false } }),
});

const shownShape = z.object({
  presets: z.array(
    z.object({
      name: z.string(),
      version: z.number(),
      /** None: its work starts with a record. */
      start: z.optional(z.string()),
      roles: z.array(z.string()),
    }),
  ),
});

/** Each preset on one line. */
const listPresets = operation({
  label: "cli.listPresets",
  input: words,
  depends: { call, print },
  run: async ({ call, print }, { input: { flags } }) => {
    const got = await call.run({ input: { path: "/presets" } });
    const { presets } = shownShape.parse(await got.json());
    const lines = presets.map(
      ({ name, version, roles }) => `${name}@${version}  ${roles.join(", ")}`,
    );
    print.run({ input: { text: flags.json ? JSON.stringify({ presets }) : lines.join("\n") } });
    return 0;
  },
});

const pinnedShape = z.object({ preset: z.string(), version: z.number() });

const showPreset = operation({
  label: "cli.showPreset",
  input: words,
  depends: { call, pathOf, print },
  run: async ({ call, pathOf, print }, { input: { args, flags } }) => {
    const path = pathOf.run({ input: { parts: ["presets", args[1] ?? ""] } });
    const got = z
      .extend(pinnedShape, { text: z.string() })
      .parse(await (await call.run({ input: { path } })).json());
    print.run({ input: { text: flags.json ? JSON.stringify(got) : got.text.trimEnd() } });
    return 0;
  },
});

const savePreset = operation({
  label: "cli.savePreset",
  input: words,
  depends: { call, by, print },
  run: async ({ call, by, print }, { input: { args, flags } }) => {
    const [, path = ""] = args;
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) throw new Refused(`There is no file "${path}".`);

    const sent = { method: "POST", path: "/presets", body: { text, by } };
    const got = z
      .extend(pinnedShape, { isNew: z.boolean() })
      .parse(await (await call.run({ input: sent })).json());
    const { preset, version, isNew } = got;
    const said = isNew ? "Saved" : "It is there already";
    const line = `${said}: ${preset}@${version}. A project that follows another version keeps it.`;
    print.run({ input: { text: flags.json ? JSON.stringify(got) : line } });
    return 0;
  },
});

const presetVerbs = z.enum(["list", "show", "save"]);

/** How agents work and what they may do. */
const preset = operation({
  label: "cli.preset",
  input: words,
  depends: {
    note: stderr.required,
    list: listPresets,
    show: showPreset,
    save: savePreset,
  },
  run: async ({ note, ...of }, { input }): Promise<number> => {
    const verb = presetVerbs.safeParse(input.args[0] ?? "list");
    if (!verb.success) {
      note.write(help);
      return 2;
    }
    return of[verb.data].run({ input });
  },
});

const followingShape = z.object({
  projects: z.array(z.extend(z.partial(pinnedShape), { project: z.string() })),
});

/** What each project follows. */
const listProjects = operation({
  label: "cli.listProjects",
  input: words,
  depends: { call, print },
  run: async ({ call, print }, { input: { flags } }) => {
    const got = await call.run({ input: { path: "/projects" } });
    const { projects } = followingShape.parse(await got.json());
    const lines = projects.map(({ project, preset, version }) =>
      preset === undefined
        ? `${project}  no preset yet, so nothing starts there`
        : `${project}  ${preset}@${version}`,
    );
    print.run({ input: { text: flags.json ? JSON.stringify({ projects }) : lines.join("\n") } });
    return 0;
  },
});

const selectPreset = operation({
  label: "cli.selectPreset",
  input: z.object({ words, preset: z.string() }),
  depends: { call, pathOf, by, print },
  run: async ({ call, pathOf, by, print }, { input: { words, preset } }) => {
    const [name = ""] = words.args;
    const path = pathOf.run({ input: { parts: ["projects", name, "preset"] } });
    const sent = { method: "POST", path, body: { preset, by } };
    const got = pinnedShape.parse(await (await call.run({ input: sent })).json());

    const line = `${name} follows ${got.preset}@${got.version}.`;
    print.run({ input: { text: words.flags.json ? JSON.stringify(got) : line } });
    return 0;
  },
});

/** Where the memories go, in words. */
const memoryText = operation({
  label: "cli.memoryText",
  input: planShape,
  run: (_, { input: { memory, places, look } }) => {
    const lines = memory.map(({ from, count, to }) => {
      if (to === undefined) return `  ${from}  ${count}  needs a place`;
      return `  ${from}  ${count}  ${to === from ? "stays" : `goes to ${to}`}`;
    });
    const isHomeless = memory.some(({ to }) => to === undefined);
    return [
      ...(lines.length ? ["Memories:", ...lines] : []),
      ...(isHomeless ? [`Places: ${[...places, ARCHIVE].join(", ")}`] : []),
      ...(look.length ? ["These name a role that is gone. They stay:"] : []),
      ...look.map(({ id, text }) => `  ${id}  ${text.split("\n")[0]}`),
    ];
  },
});

/** The command that does what the plan says. Or the one that gives each memory a place first. */
const nextCommand = operation({
  label: "cli.nextCommand",
  input: planShape,
  run: (_, { input: { project, to: preset, memory } }) => {
    const moves = memory
      .filter(({ from, to }) => to !== from)
      .map(({ from, to = "<place>" }) => `${from}=${to}`);
    const isHomeless = memory.some(({ to }) => to === undefined);
    const move = moves.length ? ` --move ${moves.join(",")}` : "";
    return isHomeless
      ? `Give each memory a place: turnyard project ${project} --preset ${preset}${move} --plan`
      : `To do it: turnyard project ${project} --preset ${preset}${move} --migrate`;
  },
});

/** A plan in words. */
const planText = operation({
  label: "cli.planText",
  input: z.object({ plan: planShape, isDone: z.boolean() }),
  depends: { memoryText, nextCommand },
  run: ({ memoryText, nextCommand }, { input: { plan, isDone } }): string => {
    const { project, from, to, ends, open, records } = plan;
    if (open.length || records.length) {
      const all = [
        ...open.map(({ id, title, state }) => `  ${id}  ${state}  ${title}`),
        ...records.map(({ key, title, state }) => `  ${key}  ${state}  ${title}`),
      ];
      return [`${project}: from ${from} to ${to}. These must be over first:`, ...all].join("\n");
    }

    const threads = ends === 1 ? "1 thread" : `${ends} threads`;
    if (isDone) return `${project} moved from ${from} to ${to}. ${threads} ended.`;
    return [
      `${project}: from ${from} to ${to}. ${threads} will end. You can read them, and branch them to go on.`,
      ...memoryText.run({ input: plan }),
      nextCommand.run({ input: plan }),
    ].join("\n");
  },
});

/** Shows the plan of a migration, and does it when you say so. */
const migrateProject = operation({
  label: "cli.migrateProject",
  input: z.object({ words, preset: z.string() }),
  depends: { call, pathOf, by, planText, print },
  run: async (deps, { input: { words, preset } }) => {
    const { call, pathOf, by, planText, print } = deps;
    const path = pathOf.run({ input: { parts: ["projects", words.args[0] ?? "", "migration"] } });
    const { move = "" } = z.object({ move: flag }).parse(words.flags);
    const ask = new URLSearchParams({ preset });
    for (const one of move.split(",").filter(Boolean)) ask.append("move", one);
    const asks = { path: `${path}?${ask}` };
    let plan = planShape.parse(await (await call.run({ input: asks })).json());

    const isDone = words.flags.migrate === true;
    if (isDone) {
      // The plan says each place, also those that you named.
      const moves = Object.fromEntries(
        plan.memory.flatMap(({ from, to }) => (to === undefined ? [] : [[from, to]])),
      );
      const body = { preset: plan.to, from: plan.from, moves, by };
      const sent = { method: "POST", path, body };
      plan = planShape.parse(await (await call.run({ input: sent })).json());
    }

    const said = planText.run({ input: { plan, isDone } });
    print.run({ input: { text: words.flags.json ? JSON.stringify(plan) : said } });
    return 0;
  },
});

const memoriesShape = z.object({ memories: z.array(memoryShown) });

const instructionsShape = z.object({ version: z.number(), text: z.string() });

/** What agents keep for a project, and what you wrote for them. */
const showProject = operation({
  label: "cli.showProject",
  input: words,
  depends: { call, pathOf, print },
  run: async ({ call, pathOf, print }, { input: { args, flags } }) => {
    const [project = ""] = args;
    const read = async (what: string) => {
      const path = pathOf.run({ input: { parts: ["projects", project, what] } });
      return (await call.run({ input: { path } })).json();
    };
    const instructions = instructionsShape.parse(await read("instructions"));
    const { memories } = memoriesShape.parse(await read("memory"));

    const { version, text } = instructions;
    const kept = memories.map(
      ({ id, place, state, text, thread }) =>
        `  ${id}  ${place}  ${state}  from ${thread}\n      ${text.replaceAll("\n", "\n      ")}`,
    );
    const lines = [
      text ? `Instructions, version ${version}:` : "You wrote no instructions yet.",
      ...(text ? [`  ${text.trimEnd().replaceAll("\n", "\n  ")}`] : []),
      kept.length ? "Memories:" : "Agents kept nothing yet.",
      ...kept,
    ];
    const all = JSON.stringify({ project, instructions, memories });
    print.run({ input: { text: flags.json ? all : lines.join("\n") } });
    return 0;
  },
});

/** You write the instructions of a project new. */
const instructAgents = operation({
  label: "cli.instructAgents",
  input: z.object({ words, file: z.string() }),
  depends: { call, pathOf, by, print },
  run: async ({ call, pathOf, by, print }, { input: { words, file } }) => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) throw new Refused(`There is no file "${file}".`);

    const [project = ""] = words.args;
    const path = pathOf.run({ input: { parts: ["projects", project, "instructions"] } });
    const sent = { method: "PUT", path, body: { text, by } };
    const got = z
      .object({ version: z.number(), isNew: z.boolean() })
      .parse(await (await call.run({ input: sent })).json());

    const said = got.isNew ? "Saved" : "It is there already";
    const line = `${said}: version ${got.version}. Each thread of ${project} that starts from now on reads it.`;
    print.run({ input: { text: words.flags.json ? JSON.stringify(got) : line } });
    return 0;
  },
});

/** The words of a memory go. */
const forgetMemory = operation({
  label: "cli.forgetMemory",
  input: z.object({ words, id: z.string() }),
  depends: { call, pathOf, by, print },
  run: async ({ call, pathOf, by, print }, { input: { words, id } }) => {
    const [project = ""] = words.args;
    const path = pathOf.run({ input: { parts: ["projects", project, "memory", id] } });
    const asks = { method: "DELETE", path: `${path}?${new URLSearchParams({ by })}` };
    await call.run({ input: asks });

    const line = `The words of memory ${id} are gone.`;
    print.run({ input: { text: words.flags.json ? "{}" : line } });
    return 0;
  },
});

const projectFlags = z.object({ preset: flag, instructions: flag, forget: flag });

/** What you do with one project. */
const oneProject = operation({
  label: "cli.oneProject",
  input: words,
  depends: {
    show: showProject,
    instruct: instructAgents,
    forget: forgetMemory,
    select: selectPreset,
    migrate: migrateProject,
  },
  run: ({ show, instruct, forget, select, migrate }, { input }): Promise<number> => {
    const { preset, instructions, forget: id } = projectFlags.parse(input.flags);
    const isMove = [input.flags.plan, input.flags.migrate].includes(true);

    if (instructions !== undefined) {
      return instruct.run({ input: { words: input, file: instructions } });
    }
    if (id !== undefined) return forget.run({ input: { words: input, id } });
    if (preset === undefined) return show.run({ input });
    if (isMove) return migrate.run({ input: { words: input, preset } });
    return select.run({ input: { words: input, preset } });
  },
});

const project = operation({
  label: "cli.project",
  input: words,
  depends: { note: stderr.required, list: listProjects, one: oneProject },
  run: async ({ note, list, one }, { input }): Promise<number> => {
    if (input.args.length) return one.run({ input });
    const isMore = Object.values(projectFlags.parse(input.flags)).some(Boolean);
    if (!isMore) return list.run({ input });

    note.write(help);
    return 2;
  },
});

const entityFlags = z.object({ transition: flag, id: flag });

const entitiesShape = z.object({ records: z.array(headShape), makes: z.array(makeShape) });

/** The records of a project. */
const listEntities = operation({
  label: "cli.listEntities",
  input: words,
  depends: { call, pathOf, print },
  run: async ({ call, pathOf, print }, { input: { args, flags } }) => {
    const path = pathOf.run({ input: { parts: ["projects", args[0] ?? "", "entities"] } });
    const all = entitiesShape.parse(await (await call.run({ input: { path } })).json());
    const { records, makes } = all;

    const lines = records.map(({ key, state, title, need, works, waits }) => {
      const now = works.length ? `  (${works.map(({ role }) => role).join(", ")} works on it)` : "";
      const soon = waits.length ? `  (${waits.join(", ")} waits for a place)` : "";
      const head = `${key}  ${state}  ${title}${now}${soon}`;
      return need === undefined ? head : `${head}\n    it needs you: ${need}`;
    });
    const ways = makes.map(({ entity, transition }) => `${entity} (${transition})`);
    const can = ways.length
      ? `You can create: ${ways.join(", ")}.`
      : "The preset of this project has no records.";
    const text = [...lines, can].join("\n");
    print.run({ input: { text: flags.json ? JSON.stringify(all) : text } });
    return 0;
  },
});

const writerText = operation({
  label: "cli.writerText",
  input: z.custom<Entry["by"]>(),
  run: (_, { input: by }) => {
    switch (by.kind) {
      case "person":
        return by.name;
      case "agent":
        return `${by.role} (in ${by.thread})`;
      case "turnyard":
        return "Turnyard";
    }
  },
});

const oneEntityShape = z.object({ record: recordView });

/** One record as the server has it. */
const entityAt = operation({
  label: "cli.entityAt",
  input: z.object({ project: z.string(), key: z.string() }),
  depends: { call, pathOf },
  run: async ({ call, pathOf }, { input: { project, key } }) => {
    const path = pathOf.run({
      input: { parts: ["projects", project, "entities", ...key.split("/")] },
    });
    return oneEntityShape.parse(await (await call.run({ input: { path } })).json()).record;
  },
});

/** One record with its lines. */
const readEntity = operation({
  label: "cli.readEntity",
  input: words,
  depends: { entityAt, writerText, print },
  run: async ({ entityAt, writerText, print }, { input: { args, flags } }) => {
    const [project = "", key = ""] = args;
    const record = await entityAt.run({ input: { project, key } });
    const { title, state, entries, need, ways, names } = record;

    const lines = entries.map(({ n, by, transition, to, text }) => {
      const way = transition === undefined ? "" : `  ${transition}: now ${to}`;
      const words = text.trim() ? `\n    ${text.trim().replaceAll("\n", "\n    ")}` : "";
      return `${n}  ${writerText.run({ input: by })}${way}${words}`;
    });
    const all = [
      `${key}  ${state}  ${title}`,
      ...lines,
      ...(need === undefined ? [] : [`It needs you: ${need}`]),
      ...(ways.length
        ? [`You can: ${ways.map(({ name, to }) => `${name} (then ${to})`).join(", ")}.`]
        : []),
      ...(names.length ? [`A line can start: ${names.map((name) => `@${name}`).join(", ")}.`] : []),
    ];
    print.run({ input: { text: flags.json ? JSON.stringify({ record }) : all.join("\n") } });
    return need === undefined ? 0 : NEEDS_YOU;
  },
});

/** Where the words go, and what goes there. */
const entityCall = operation({
  label: "cli.entityCall",
  input: words,
  depends: { entityAt },
  run: async ({ entityAt }, { input: { args, flags } }) => {
    const [project = "", what = "", first = "", ...rest] = args;
    const { transition } = entityFlags.parse(flags);
    if (!what.includes("/")) {
      return { parts: [], body: { entity: what, title: first, text: rest.join(" "), transition } };
    }

    const text = [first, ...rest].join(" ");
    const at = what.split("/");
    if (transition === undefined) return { parts: [...at, "comments"], body: { text } };
    const { state: saw } = await entityAt.run({ input: { project, key: what } });
    return { parts: [...at, "transitions"], body: { text, transition, saw } };
  },
});

/** You create a record, write a line, or change the state. */
const writeEntity = operation({
  label: "cli.writeEntity",
  input: words,
  depends: { call, pathOf, entityCall, print, by },
  run: async ({ call, pathOf, entityCall, print, by }, { input }) => {
    const { args, flags } = input;
    const { parts, body } = await entityCall.run({ input });
    const path = pathOf.run({
      input: { parts: ["projects", args[0] ?? "", "entities", ...parts] },
    });
    const { id } = entityFlags.parse(flags);
    const asks = {
      method: "POST",
      path,
      body: { ...body, by, anyway: flags.anyway },
      headers: id === undefined ? undefined : { "idempotency-key": id },
    };
    const got = z
      .object({ record: z.string() })
      .parse(await (await call.run({ input: asks })).json());

    const text = `Written: ${got.record}.`;
    print.run({ input: { text: flags.json ? JSON.stringify(got) : text } });
    return 0;
  },
});

/** What you do with the records of a project. */
const entity = operation({
  label: "cli.entity",
  input: words,
  depends: { list: listEntities, read: readEntity, write: writeEntity },
  run: ({ list, read, write }, { input }): Promise<number> => {
    const { args, flags } = input;
    if (args.length < 2) return list.run({ input });
    const isRead = args.length === 2 && args[1]?.includes("/") && flags.transition === undefined;
    return (isRead ? read : write).run({ input });
  },
});

const secretsShape = z.object({ secrets: z.array(listedShape) });

/** All secrets, without their texts. */
const allSecrets = operation({
  label: "cli.allSecrets",
  depends: { call },
  run: async ({ call }) =>
    secretsShape.parse(await (await call.run({ input: { path: "/secrets" } })).json()).secrets,
});

const secrets = operation({
  label: "cli.secrets",
  input: words,
  depends: { allSecrets, print },
  run: async ({ allSecrets, print }, { input: { flags } }) => {
    const all = await allSecrets.run();
    const lines = all.map(({ name, hosts, projects, threads }) => {
      const open = threads.length ? `\n    you said yes to ${threads.join(", ")}` : "";
      return `${name}\n    for ${hosts.join(", ")}, in ${projects.join(", ")}${open}`;
    });
    const text = lines.join("\n") || "No secrets yet.";
    print.run({ input: { text: flags.json ? JSON.stringify({ secrets: all }) : text } });
    return 0;
  },
});

const secretFlags = z.object({
  host: z.optional(z.array(z.string())),
  project: z.optional(z.array(z.string())),
});

/** The secret as it is then. What you do not say stays as it is. */
const secretOf = operation({
  label: "cli.secretOf",
  input: z.object({ name: z.string(), flags: z.custom<Words["flags"]>() }),
  depends: { allSecrets },
  run: async ({ allSecrets }, { input: { name, flags } }) => {
    const { host, project } = secretFlags.parse(flags);
    const old = (await allSecrets.run()).find((one) => one.name === name);
    const { hosts = [], projects = [] } = old ?? {};
    return { isNew: !old, hosts: host ?? hosts, projects: project ?? projects };
  },
});

/** You give a secret, or change one. Its text comes from the keyboard or a pipe, never from the command:
 * a shell keeps each command. */
const keepSecret = operation({
  label: "cli.keepSecret",
  input: z.object({ name: z.string(), words }),
  depends: {
    call,
    pathOf,
    secretOf,
    by,
    print,
    read: paste.take,
    note: stderr.required,
    stdin: stdin.required,
  },
  run: async (deps, { input: { name, words }, signal }) => {
    const { call, pathOf, secretOf, by, print, read, note, stdin } = deps;
    const { flags } = words;
    const { isNew, hosts, projects } = await secretOf.run({ input: { name, flags } });
    const asked = { what: `the text of ${name}`, from: stdin, to: note, keyboard: !!stdin.isTTY };
    const text = flags.keep ? undefined : (await read.run({ input: asked, signal })).trim();

    const path = pathOf.run({ input: { parts: ["secrets", name] } });
    await call.run({ input: { method: "PUT", path, body: { text, hosts, projects, by } } });
    if (flags.json) return 0;

    const what = `${name} is ${isNew ? "kept" : "changed"}, for ${hosts.join(", ")}.`;
    print.run({ input: { text: what } });
    return 0;
  },
});

const secret = operation({
  label: "cli.secret",
  input: words,
  depends: { keepSecret, remove },
  run: ({ keepSecret, remove }, { input }): Promise<number> => {
    const [name = ""] = input.args;
    const json = Boolean(input.flags.json);
    if (input.flags.remove) {
      const text = `${name} is gone. At its address it still counts, until you end it there.`;
      return remove.run({ input: { parts: ["secrets", name], text, json } });
    }
    if (input.flags.close) {
      const text = `Each yes for ${name} is over.`;
      return remove.run({ input: { parts: ["secrets", name, "threads"], text, json } });
    }
    return keepSecret.run({ input: { name, words: input } });
  },
});

const screensShape = z.object({ version: z.int(), by: z.string(), text: z.string() });

/** Writes a version, or goes back to one. */
const changeScreens = operation({
  label: "cli.changeScreens",
  input: z.object({
    words,
    sent: z.object({ method: z.string(), path: z.string() }),
    more: z.record(z.string(), z.string()),
  }),
  depends: { call, by, print },
  run: async ({ call, by, print }, { input: { words, sent, more } }) => {
    const got = await call.run({ input: { path: "/screens" } });
    const { version } = screensShape.parse(await got.json());
    const body = { version, by, ...more };
    const now = z
      .object({ version: z.int(), isNew: z.boolean() })
      .parse(await (await call.run({ input: { ...sent, body } })).json());

    const what = now.isNew ? "Your screens have" : "Nothing is different. They have";
    const line = `${what} version ${now.version}.`;
    print.run({ input: { text: words.flags.json ? JSON.stringify(now) : line } });
    return 0;
  },
});

const screensFlags = z.object({
  save: z.optional(z.string()),
  undo: z.optional(z.boolean()),
  first: z.optional(z.boolean()),
});

/** The screens as a file: you read it, save it, or go back. */
const screens = operation({
  label: "cli.screens",
  input: words,
  depends: { call, print, change: changeScreens, note: stderr.required },
  run: async ({ call, print, change, note }, { input }): Promise<number> => {
    const { save: file, undo, first } = screensFlags.parse(input.flags);
    const all = [file, undo, first].filter(Boolean).length;
    if (all > 1) {
      note.write(help);
      return 2;
    }

    if (file !== undefined) {
      const text = await readFile(file, "utf8").catch(() => undefined);
      if (text === undefined) throw new Refused(`There is no file "${file}".`);
      const sent = { method: "PUT", path: "/screens" };
      return change.run({ input: { words: input, sent, more: { text } } });
    }
    if (all) {
      const sent = { method: "POST", path: "/screens/back" };
      const more = { to: undo ? "last" : "first" };
      return change.run({ input: { words: input, sent, more } });
    }

    const got = screensShape.parse(await (await call.run({ input: { path: "/screens" } })).json());
    const head = `# Version ${got.version}, by ${got.by}.\n`;
    print.run({
      input: { text: input.flags.json ? JSON.stringify(got) : `${head}${got.text.trimEnd()}` },
    });
    return 0;
  },
});

const useAccount = operation({
  label: "cli.useAccount",
  input: z.object({ words, account: z.string() }),
  depends: { simple },
  run: ({ simple }, { input: { words, account } }) => {
    const [thread = ""] = words.args;
    const parts = ["threads", thread, "use"];
    const done = `${account} pays for ${thread}, from the next run on.`;
    return simple.run({ input: { words, method: "POST", parts, body: { account }, done } });
  },
});

const useMachine = operation({
  label: "cli.useMachine",
  input: z.object({ words, host: z.string() }),
  depends: { simple },
  run: ({ simple }, { input: { words, host } }) => {
    const [thread = ""] = words.args;
    const parts = ["threads", thread, "on"];
    const done = `${thread} goes to ${host} with its next run. Files that Git ignores stay behind.`;
    return simple.run({ input: { words, method: "POST", parts, body: { host }, done } });
  },
});

/** Another account, another machine, or both. */
const use = operation({
  label: "cli.use",
  input: words,
  depends: { useAccount, useMachine, note: stderr.required },
  run: async ({ useAccount, useMachine, note }, { input: words }) => {
    const { args, flags } = words;
    const { 1: account } = args;
    const host = z.optional(z.string()).parse(flags.on);
    if (account === undefined && host === undefined) {
      note.write(help);
      return 2;
    }

    // The machine first: it must have the account.
    if (host !== undefined) await useMachine.run({ input: { words, host } });
    if (account !== undefined) await useAccount.run({ input: { words, account } });
    return 0;
  },
});

/** One fact on two lines at most: a phone shows it too. */
const showRecord = operation({
  label: "cli.showRecord",
  input: z.object({ record: recordShape }),
  run: (_, { input: { record } }) => {
    const { kind, what, by, thread, last, times } = record;
    const when = new Date(last).toISOString().slice(0, 16).replace("T", " ");
    const who = [by && `by ${by}`, thread && `in ${thread}`, times > 1 && `${times} times`];
    const rest = who.filter(Boolean).join(", ");
    return `${when}  ${kind.padEnd(4)}  ${what}${rest ? `\n${" ".repeat(24)}${rest}` : ""}`;
  },
});

/** Who was allowed what: each yes, each use of a key, and each changed rule. */
const showRecords = operation({
  label: "cli.records",
  input: words,
  depends: { call, print, showRecord },
  run: async ({ call, print, showRecord }, { input: { flags } }) => {
    const days = z.optional(z.string()).parse(flags.days) ?? "1";
    const got = await call.run({ input: { path: `/records?days=${encodeURIComponent(days)}` } });
    const { records } = z.object({ records: z.array(recordShape) }).parse(await got.json());
    if (flags.json) {
      print.run({ input: { text: JSON.stringify({ records }) } });
      return 0;
    }

    const all = records.map((record) => showRecord.run({ input: { record } }));
    print.run({ input: { text: all.join("\n") || "Nothing is written down yet." } });
    return 0;
  },
});

const TIMES = [
  ["start", "to start"],
  ["first", "first word"],
  ["save", "a save"],
  ["take", "a take"],
  ["delay", "text on its way"],
] as const;

const secondsOf = operation({
  label: "cli.secondsOf",
  input: z.object({ ms: z.number() }),
  run: (_, { input: { ms } }) => `${(ms / 1000).toFixed(ms < 995 ? 2 : 1)} s`.padStart(9),
});

/** How long something takes: for half of them, and for almost all. */
const showTimes = operation({
  label: "cli.showTimes",
  input: z.object({ sums: sumsShape }),
  depends: { upTo, secondsOf },
  run: ({ upTo, secondsOf }, { input: { sums } }) => {
    const rows = TIMES.flatMap(([name, shown]) => {
      const sum = sums[name];
      if (!sum) return [];
      const [half, most] = [50, 95].map((of100) =>
        secondsOf.run({ input: { ms: upTo.run({ input: { sum, of100 } }) } }),
      );
      return [`${shown.padEnd(16)}${half}${most}`];
    });
    return rows.length
      ? [`${"".padEnd(16)}${"half".padStart(9)}${"95%".padStart(9)}`, ...rows]
      : [];
  },
});

/** What the models read and wrote. */
const showTokens = operation({
  label: "cli.showTokens",
  input: z.object({ sums: sumsShape }),
  run: (_, { input: { sums } }) => {
    const { read, cached, wrote } = sums;
    if (!read?.all) return [];
    const part = Math.round(((cached?.all ?? 0) * 100) / read.all);
    const short = new Intl.NumberFormat("en", { notation: "compact" });
    return [
      `tokens: ${short.format(read.all)} read, ${part}% from the cache, ${short.format(wrote?.all ?? 0)} written`,
    ];
  },
});

const showRuns = operation({
  label: "cli.showRuns",
  input: z.object({ sums: sumsShape, days: z.string() }),
  run: (_, { input: { sums, days } }) => {
    const { n = 0, all = 0 } = sums.broke ?? {};
    return `${days === "1" ? "Today" : `In ${days} days`}: ${n} runs, ${all} of them broke`;
  },
});

/** Is the whole app well? */
const numbers = operation({
  label: "cli.numbers",
  input: words,
  depends: { call, print, showRuns, showTimes, showTokens },
  run: async (deps, { input: { flags } }) => {
    const { call, print, showRuns, showTimes, showTokens } = deps;
    const days = z.optional(z.string()).parse(flags.days) ?? "1";
    const got = await call.run({ input: { path: `/numbers?days=${encodeURIComponent(days)}` } });
    const { sums } = z.object({ sums: sumsShape }).parse(await got.json());
    if (flags.json) {
      print.run({ input: { text: JSON.stringify({ sums }) } });
      return 0;
    }

    const runs = showRuns.run({ input: { sums, days } });
    const lost = sums.lost ? [`${sums.lost.all} trace records got lost`] : [];
    const times = showTimes.run({ input: { sums } });
    const text = [runs, ...times, ...showTokens.run({ input: { sums } }), ...lost].join("\n");
    print.run({ input: { text } });
    return 0;
  },
});

const edit = operation({
  label: "cli.edit",
  input: words,
  depends: { simple },
  run: ({ simple }, { input: words }) => {
    const [thread = "", task = "", ...text] = words.args;
    const parts = ["threads", thread, "tasks", task];
    const body = { text: text.join(" "), anyway: words.flags.anyway };
    return simple.run({ input: { words, method: "PATCH", parts, body, done: "Changed." } });
  },
});

const move = operation({
  label: "cli.move",
  input: words,
  depends: { simple },
  run: ({ simple }, { input: words }) => {
    const [thread = "", task = ""] = words.args;
    const parts = ["threads", thread, "tasks", task];
    const body = { before: words.flags.before };
    return simple.run({ input: { words, method: "PATCH", parts, body, done: "Moved." } });
  },
});

const drop = operation({
  label: "cli.drop",
  input: words,
  depends: { simple },
  run: ({ simple }, { input: words }) => {
    const [thread = "", task = ""] = words.args;
    const parts = ["threads", thread, "tasks", task];
    return simple.run({ input: { words, method: "DELETE", parts, done: "Dropped." } });
  },
});

/** With no `--yes`, it only says what goes. */
const deleteOne = operation({
  label: "cli.delete",
  input: words,
  depends: { simple, print },
  run: async ({ simple, print }, { input: words }) => {
    const [thread = ""] = words.args;
    if (!words.flags.yes) {
      const text = [
        `All words, files and saves of ${thread} go, for good.`,
        "What it pushed to a repository stays there.",
        `  turnyard delete ${thread} --yes`,
      ].join("\n");
      print.run({ input: { text } });
      return NEEDS_YOU;
    }
    const done = `${thread} is deleted. Its files go in some minutes.`;
    return simple.run({ input: { words, method: "DELETE", parts: ["threads", thread], done } });
  },
});

const text = { type: "string" } as const;
const yes = { type: "boolean" } as const;
const json = yes;
const many = { type: "string", multiple: true } as const;

/** How many words each command needs, and its flags. */
const commands = {
  send: {
    least: 2,
    options: {
      wait: yes,
      immediate: yes,
      at: text,
      id: text,
      project: text,
      agent: text,
      on: text,
      role: text,
      check: text,
      file: many,
      anyway: yes,
      json,
    },
  },
  take: { least: 2, options: { role: text, wait: yes, id: text, anyway: yes, json } },
  branch: {
    least: 3,
    options: { after: text, role: text, wait: yes, id: text, anyway: yes, json },
  },
  answer: { least: 2, options: { wait: yes, anyway: yes, json } },
  list: { least: 0, options: { project: text, json } },
  why: { least: 1, options: { json } },
  numbers: { least: 0, options: { days: text, json } },
  records: { least: 0, options: { days: text, json } },
  hosts: { least: 0, options: { look: yes, add: text, remove: text, json } },
  phone: { least: 1, options: { json } },
  phones: { least: 0, options: { forget: text, json } },
  keys: { least: 0, options: { add: text, may: text, remove: text, json } },
  webhooks: {
    least: 1,
    options: { add: text, want: text, after: text, remove: text, json },
  },
  read: { least: 1, options: { after: text, follow: yes, json } },
  preset: { least: 0, options: { json } },
  project: {
    least: 0,
    options: {
      preset: text,
      plan: yes,
      migrate: yes,
      move: text,
      instructions: text,
      forget: text,
      json,
    },
  },
  entity: { least: 1, options: { transition: text, id: text, anyway: yes, json } },
  secrets: { least: 0, options: { json } },
  secret: {
    least: 1,
    options: { host: many, project: many, keep: yes, close: yes, remove: yes, json },
  },
  screens: { least: 0, options: { save: text, undo: yes, first: yes, json } },
  pause: { least: 0, options: { on: text, account: text, json } },
  resume: { least: 0, options: { on: text, account: text, json } },
  stop: { least: 1, options: { all: yes, json } },
  go: { least: 1, options: { json } },
  use: { least: 1, options: { on: text, json } },
  edit: { least: 3, options: { anyway: yes, json } },
  move: { least: 2, options: { before: text, json } },
  drop: { least: 2, options: { json } },
  delete: { least: 1, options: { yes, json } },
} as const;

const names = z.enum([
  "send",
  "take",
  "branch",
  "answer",
  "list",
  "why",
  "numbers",
  "records",
  "hosts",
  "phone",
  "phones",
  "keys",
  "webhooks",
  "read",
  "preset",
  "project",
  "entity",
  "screens",
  "secrets",
  "secret",
  "pause",
  "resume",
  "stop",
  "go",
  "use",
  "edit",
  "move",
  "drop",
  "delete",
]);

/** The words and flags of a command. None: they are wrong. */
const parsed = operation({
  label: "cli.parsed",
  input: z.object({ argv: z.array(z.string()) }),
  run: (_, { input: { argv } }) => {
    const [first, ...args] = argv;
    const name = names.safeParse(first);
    if (!name.success) return undefined;

    const { least, options } = commands[name.data];
    try {
      const got = parseArgs({ args, options, allowPositionals: true });
      if (got.positionals.length < least) return undefined;
      const flags = z.record(z.string(), flagShape).parse(got.values);
      return { name: name.data, words: { args: got.positionals, flags } };
    } catch {
      // A flag that it does not know.
      return undefined;
    }
  },
});

/** Runs one command, and answers its exit code. */
const command = operation({
  label: "cli.command",
  input: z.object({ argv: z.array(z.string()) }),
  depends: {
    parsed,
    note: stderr.required,
    send,
    take,
    branch,
    answer,
    list,
    why,
    numbers,
    records: showRecords,
    hosts,
    phone,
    phones,
    keys,
    webhooks,
    read,
    preset,
    project,
    entity,
    screens,
    secrets,
    secret,
    pause,
    resume,
    stop,
    go,
    use,
    edit,
    move,
    drop,
    delete: deleteOne,
  },
  run: async ({ parsed, note, ...of }, { input }): Promise<number> => {
    const got = parsed.run({ input });
    if (!got) {
      note.write(help);
      return ["help", "--help"].includes(input.argv[0] ?? "") ? 0 : 2;
    }

    const done = await of[got.name].settle({ input: got.words });
    if (done.status === "success") return done.value;

    const error = done.status === "failed" ? done.error : undefined;
    const why = error instanceof Refused ? error.message : "The server did not answer. Is it on?";
    note.write(`${why}\n`);
    return 1;
  },
});

export const cli = capsule({
  label: "cli",
  config: {
    wire: wire.required,
    url: url.required,
    key: key.required,
    stdout: stdout.required,
    stderr: stderr.required,
    terminal,
    by,
    /** The keyboard, or the program in front of this one. */
    stdin: stdin.required,
  },
  exports: { command },
});
