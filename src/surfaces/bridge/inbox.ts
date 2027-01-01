import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Changed } from "@/thread/change";
import type { Said } from "@/thread/said";

import { type App, call, comment, commentsSince, type Comment } from "./hub";
import { type Issue, keepIssue, keepRepo, readKept } from "./kept";
import { orderOf, taskText, wrongWith } from "./words";

// From GitHub to a thread: a comment of yours becomes a task, an answer or a stop. GitHub gives a
// comment again after a stop of ours, so its number is the number of the task.

type Op<T, I> = Operation.Handle<T, I>;

export const sendSlot = tag<
  Op<
    Promise<Changed>,
    {
      thread: string;
      id: string;
      by: string;
      text?: string | undefined;
      project?: string;
      outside?: boolean | undefined;
    }
  >
>({ label: "bridge.send" });

export const tellSlot = tag<Op<Promise<Changed>, { thread: string; said: Said }>>({
  label: "bridge.tell",
});

/** GitHub can show a comment a little later than the next one. */
const SLOW = 2 * 60_000;
/** One page of GitHub. */
const PAGE = 100;

/** Where a comment stands. */
const placeShape = z.object({
  project: z.string(),
  repo: z.string(),
  comment: z.custom<Comment>(),
});

const issueOf = operation({
  label: "bridge.issueOf",
  input: placeShape,
  depends: { readKept },
  run: async ({ readKept }, { input: { project, repo, comment } }) => {
    const number = Number(comment.issue_url.split("/").at(-1));
    const thread = `${project}-issue-${number}`;
    const had = (await readKept.run()).issues[thread];
    const issue: Issue = had ?? { repo, number, told: 0, read: 0 };
    return { thread, issue };
  },
});

const infoShape = z.object({
  title: z.string(),
  html_url: z.string(),
  body: z.nullable(z.string()),
  user: z.nullable(z.object({ login: z.string() })),
  comments: z.number(),
});

/** Your words, with all that the agent does not know of the issue. */
const wordsFor = operation({
  label: "bridge.wordsFor",
  input: z.object({ issue: z.custom<Issue>(), before: z.number(), words: z.string() }),
  depends: { call, taskText },
  run: async ({ call, taskText }, { input: { issue, before, words }, signal }) => {
    const { repo, number, read } = issue;
    const path = `/issues/${number}`;
    const got = await call.run({ input: { repo, path }, signal });
    if (got.kind === "no") return words;

    const info = infoShape.parse(got.body);
    const last = Math.max(1, Math.ceil(info.comments / PAGE));
    const some = await call.run({
      input: { repo, path: `${path}/comments?per_page=${PAGE}&page=${last}` },
      signal,
    });
    const shape = z.array(
      z.object({
        id: z.number(),
        body: z.string(),
        user: z.nullable(z.object({ login: z.string() })),
        performed_via_github_app: z.optional(z.nullable(z.unknown())),
      }),
    );
    const said = (some.kind === "ok" ? shape.parse(some.body) : [])
      .filter((one) => one.id > read && one.id < before && !one.performed_via_github_app)
      .map(({ body, user }) => ({ by: user?.login ?? "Somebody", text: body }));
    const first = read ? [] : [{ by: info.user?.login ?? "Somebody", text: info.body ?? "" }];
    return taskText.run({
      input: {
        words,
        url: info.html_url,
        title: info.title,
        said: [...first, ...said].filter(({ text }) => text.trim()),
      },
    });
  },
});

type Order = { readonly name: string; readonly words: string };

const orderShape = z.object({
  ...placeShape.shape,
  thread: z.string(),
  issue: z.custom<Issue>(),
  words: z.string(),
});

/** A new task. The eyes on your comment say that the thread has it. */
const start = operation({
  label: "bridge.start",
  input: orderShape,
  depends: { send: sendSlot.required, wordsFor, keepIssue, call },
  run: async ({ send, wordsFor, keepIssue, call }, { input, signal }) => {
    const { project, repo, comment, thread, issue, words } = input;
    const { id, user } = comment;
    const text = words && (await wordsFor.run({ input: { issue, before: id, words }, signal }));
    const by = user?.login ?? "";
    const got = await send.run({
      input: { thread, id: `github-${id}`, by, text, project, outside: true },
    });
    if (got.kind === "no") return got.why;

    await keepIssue.run({ input: { thread, issue: { ...issue, read: id } } });
    const path = `/issues/comments/${id}/reactions`;
    await call.run({ input: { repo, path, method: "POST", body: { content: "eyes" } }, signal });
    return undefined;
  },
});

/** An answer counts for the question that stood there when you wrote it. */
const answer = operation({
  label: "bridge.answer",
  input: orderShape,
  depends: { tell: tellSlot.required },
  run: async ({ tell }, { input: { comment, thread, issue, words } }) => {
    const { asked } = issue;
    if (!asked || asked.comment > comment.id) return "No question waits here.";
    if (!words) return "An answer needs words.";

    const by = comment.user?.login ?? "";
    const said = { kind: "answer", question: asked.question, value: words, by } as const;
    const got = await tell.run({ input: { thread, said } });
    return got.kind === "no" ? got.why : undefined;
  },
});

const stop = operation({
  label: "bridge.stop",
  input: orderShape,
  depends: { tell: tellSlot.required },
  run: async ({ tell }, { input: { thread } }) => {
    const got = await tell.run({ input: { thread, said: { kind: "stop" } } });
    return got.kind === "no" ? got.why : undefined;
  },
});

/** Does what you want. It answers why not. */
const obey = operation({
  label: "bridge.obey",
  input: z.object({ ...placeShape.shape, order: z.custom<Order>() }),
  depends: { wrongWith, issueOf, start, answer, stop },
  run: async ({ wrongWith, issueOf, ...orders }, { input: { order, ...place }, signal }) => {
    const wrong = wrongWith.run({ input: { comment: place.comment } });
    if (wrong) return wrong;

    const input = { ...place, ...(await issueOf.run({ input: place })), words: order.words };
    if (order.name === "turnyard") return orders.start.run({ input, signal });
    return orders[order.name === "stop" ? "stop" : "answer"].run({ input, signal });
  },
});

/** One comment. Only yours count, and only the ones that start with an order. */
const take = operation({
  label: "bridge.take",
  input: z.object({ ...placeShape.shape, app: z.custom<App>() }),
  depends: { orderOf, obey, comment },
  run: async ({ orderOf, obey, comment: say }, { input: { app, ...place }, signal }) => {
    const { repo, comment } = place;
    const order = orderOf.run({ input: { body: comment.body } });
    if (!order || comment.user?.id !== app.person.id) return;

    const text = await obey.run({ input: { ...place, order }, signal });
    if (!text) return;

    const number = Number(comment.issue_url.split("/").at(-1));
    const since = Date.parse(comment.updated_at);
    await say.run({
      input: { repo, number, mark: `reply ${comment.id}`, text, since },
      signal,
    });
  },
});

/** All new comments of one repository. The first time, it starts from now. */
export const pull = operation({
  label: "bridge.pull",
  input: z.object({ project: z.string(), repo: z.string(), app: z.custom<App>() }),
  depends: { readKept, commentsSince, take, keepRepo },
  run: async (deps, { input: { project, repo, app }, clock, signal }) => {
    const { readKept, commentsSince, take, keepRepo } = deps;
    const now = new Date(clock.currentTimeMillis()).toISOString();
    const kept = (await readKept.run()).repos[repo];
    const had = kept ?? { since: now, seen: [] };
    const from = new Date(Date.parse(had.since) - SLOW).toISOString();

    const input = { repo, path: "/issues", since: from };
    const all = await commentsSince.run({ input, signal });
    if (!all) return;

    for (const comment of all.filter(({ id }) => !had.seen.includes(id))) {
      await take.run({ input: { project, repo, comment, app }, signal });
    }
    const since = all.at(-1)?.updated_at ?? had.since;
    const near = Date.parse(since) - SLOW;
    const seen = all.filter((one) => Date.parse(one.updated_at) >= near).map(({ id }) => id);
    const state = { since, seen };
    if (JSON.stringify(state) !== JSON.stringify(kept)) {
      await keepRepo.run({ input: { repo, state } });
    }
  },
});
