import { createHash } from "node:crypto";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { placeOfCopy } from "@/host/copies";
import type { Body, Line, Task, Thread } from "@/thread/shapes";
import { wayShape } from "@/ways";
import { texts } from "@/ways/texts";

// Our words to an agent, the same for each one: where it works, and what it missed.

/** The text of the way in which it works. In these words it stays, also when its session gets a summary. */
const wayOf = operation({
  label: "words.wayOf",
  input: z.custom<Pick<Thread, "way">>(),
  run: (_, { input: { way } }) => {
    const known = wayShape.safeParse(way);
    if (!known.success) return "";
    return `\n\nIn this thread you work in the way "${known.data}". This is its text:\n\n${texts[known.data].text}`;
  },
});

/** What it must know about this place. */
export const about = operation({
  label: "words.about",
  input: z.object({
    hosts: z.custom<readonly string[]>(),
    remote: z.boolean(),
    /** Its tool for a question. */
    ask: z.string(),
    /** What happens to work that it starts and does not wait for. */
    beside: z.string(),
    thread: z.custom<Pick<Thread, "outside" | "way">>(),
  }),
  depends: { wayOf },
  run: (
    { wayOf },
    { input: { hosts, remote, ask, beside, thread } },
  ) => `You work on the tasks of a queue. The person is often away, and each question can wait for hours.
Ask with ${ask}, and only when the answer changes your work.
You work in a container. ${
    remote
      ? "`git fetch` and `git push` work. A push goes to the person first, who can say no: push only when the task asks for it."
      : "Your folder has no remote repository, so you cannot push."
  }
${beside}
With the tool "send" of "turnyard" you can give large parts of a task to new threads that work at the same time${
    thread.outside
      ? "."
      : ', or a task to a thread that is there already. "list" and "read" show you the threads of this project, and "take" gets you their files. "later" gives you a task in this thread at a later time, so do not wait or sleep for long.'
  }
Your words are Markdown, and the person reads them on a phone. They see tables, and a code change in a block with the name \`diff\`. They see a picture of your folder with \`![what it shows](chart.png)\`, and can open a file with \`[name](out/report.pdf)\`.
You can also draw a part that the person uses, as a block with its name and JSON in it. What they pick or write is your next task, so you do not wait for it:
\`\`\`choice
{"ask": "Which one next?", "of": ["Search", "Login"]}
\`\`\`
\`\`\`form
{"ask": "The new shop", "fields": [{"name": "Name"}, {"name": "Size", "of": ["S", "M"]}, {"name": "Note", "maybe": true}]}
\`\`\`
The network reaches only these addresses: ${hosts.join(", ") || "none"}.${wayOf.run({ input: thread })}`,
});

/** A short name for these words: a run shows which ones it had. */
export const nameOfWords = operation({
  label: "words.nameOfWords",
  input: z.object({ words: z.string() }),
  run: (_, { input: { words } }) => createHash("sha256").update(words).digest("hex").slice(0, 8),
});

/** For a session that starts with no memory of its thread. */
export const memoryOf = operation({
  label: "words.memoryOf",
  input: z.object({ past: z.string() }),
  run: (
    _,
    { input: { past } },
  ) => `(You worked in this thread before, but your session is lost. This is what the thread kept, with the oldest first. Your folder has the files as they are now.

${past}

The task comes now.)

`,
});

/** The task brought the files of another thread in, or could not. */
const fromJoin = operation({
  label: "words.fromJoin",
  input: z.object({ task: z.custom<Task>(), lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { task, lines } }) => {
    const { from } = task;
    const joined = lines.map((line) => line.body).find((body) => body.kind === "joined");
    if (!from || joined?.kind !== "joined") return undefined;

    const { files, both } = joined;
    return both.length
      ? `

(The work of the thread "${from.thread}" is the commit ${from.save}. It is not in your folder yet, because both of you changed: ${both.join(", ")}. Bring all its changes in: see \`git diff HEAD...${from.save}\` and \`git show ${from.save}:<file>\`. Keep what both wanted.)`
      : `

(The work of the thread "${from.thread}" is in your folder now: ${files.join(", ") || "nothing new"}.)`;
  },
});

/** What it must know about a task that has to do with another thread. */
const fromOther = operation({
  label: "words.fromOther",
  input: z.object({ task: z.custom<Task>(), lines: z.custom<readonly Line[]>() }),
  depends: { fromJoin },
  run: ({ fromJoin }, { input: { task, lines } }) => {
    if (task.other && task.notBefore !== undefined) {
      return `

(You wrote this task yourself, for this time. What the person said since then counts more.)`;
    }
    if (task.other) {
      return `

(This task comes from the agent of the thread "${task.by}", and not from the person. What the person said in this thread counts more.)`;
    }

    return fromJoin.run({ input: { task, lines } });
  },
});

/** The files that the person added. */
const givenOf = operation({
  label: "words.givenOf",
  input: z.object({ task: z.custom<Task>() }),
  depends: { placeOfCopy },
  run: ({ placeOfCopy }, { input: { task } }) => {
    if (!task.files?.length) return undefined;
    const all = task.files.map((copy) => `\`/given/${placeOfCopy.run({ input: { copy } })}\``);
    return `

(The person added ${all.join(", ")}. You can read these, and not change them.)`;
  },
});

/** What it must know about a task, beside its words. */
export const noteOf = operation({
  label: "words.noteOf",
  input: z.object({ task: z.custom<Task>(), lines: z.custom<readonly Line[]>() }),
  depends: { fromOther, givenOf },
  run: ({ fromOther, givenOf }, { input: { task, lines } }) => {
    const note = [fromOther.run({ input: { task, lines } }), givenOf.run({ input: { task } })].join(
      "",
    );
    if (!task.check) return note || undefined;
    return `${note}

(This task has a check, and it fails now: \`${task.check.run}\`. When you end your turn, we run it in your folder. The task is done only when it passes. Do the work, and do not change what the check looks at only to make it pass.)`;
  },
});

const ends = {
  done: "It is done.",
  failed: "It failed.",
  refused: "The person said no.",
  skipped: "It did not happen.",
};

/** Its check still fails after its last words. */
const checkNews = operation({
  label: "words.checkNews",
  input: z.object({ since: z.custom<readonly Body[]>() }),
  run: (_, { input: { since } }) => {
    const last = since.findLast((body) => body.kind === "checked");
    if (last?.kind !== "checked" || last.when === "before") return undefined;
    return `You said that you are done, and the check of this task fails: \`${last.run}\`. It wrote:\n\n${last.text || "(nothing)"}\n\n`;
  },
});

/** What came of a call that ended the run before this one. */
const callNews = operation({
  label: "words.callNews",
  input: z.object({
    bodies: z.custom<readonly Body[]>(),
    since: z.custom<readonly Body[]>(),
  }),
  run: (_, { input: { bodies, since } }) => {
    const at = since.findLastIndex((body) => body.kind === "outcome");
    const outcome = since[at];
    if (outcome?.kind !== "outcome") return undefined;
    // It must hear this also when nobody had to say yes: else it could start them twice.
    if (since[at - 1]?.kind === "shared") return `About your threads: ${outcome.text}`;

    const asked = bodies.findLast((body) => body.kind === "question")?.question;
    if (!asked || !("call" in asked)) return undefined;

    const { name, input } = asked.call;
    return `About your "${name} ${input}": ${ends[outcome.end]} ${outcome.text}`.trim();
  },
});

/** What happened after its last words, and it does not know. */
export const newsOf = operation({
  label: "words.newsOf",
  input: z.object({ lines: z.custom<readonly Line[]>() }),
  depends: { checkNews, callNews },
  run: ({ checkNews, callNews }, { input: { lines } }) => {
    const bodies = lines.map((line) => line.body);
    const since = bodies.slice(bodies.findLastIndex((body) => body.kind === "run") + 1);
    return checkNews.run({ input: { since } }) ?? callNews.run({ input: { bodies, since } });
  },
});
