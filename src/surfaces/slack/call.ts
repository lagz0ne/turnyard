import { operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { readKept } from "./kept";

// Calls to Slack as our app.

/** The API of Slack. */
export const api = tag<string>({ label: "slack.api" });
/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "slack.wire" });

/** `no`: Slack does not do it, and asking again does not help. */
export type Got =
  | { readonly kind: "ok"; readonly body: unknown }
  | { readonly kind: "no"; readonly why: string };

/** With these, Slack can do it later. */
const LATER = ["ratelimited", "rate_limited", "internal_error", "fatal_error", "request_timeout"];

const saidShape = z.looseObject({ ok: z.boolean(), error: z.optional(z.string()) });

const fieldsShape = z.record(z.string(), z.optional(z.union([z.string(), z.number()])));

/** One call. It throws when it can work later. */
export const callWith = operation({
  label: "slack.callWith",
  input: z.object({ token: z.string(), method: z.string(), fields: fieldsShape }),
  depends: { wire: wire.required, api: api.required },
  run: async ({ wire, api }, { input: { token, method, fields }, signal }): Promise<Got> => {
    // Each method takes a form. Only some of them take JSON.
    const body = new URLSearchParams();
    for (const [name, value] of Object.entries(fields)) {
      if (value !== undefined) body.set(name, String(value));
    }
    const got = await wire(`${api}/${method}`, {
      method: "POST",
      signal,
      headers: { authorization: `Bearer ${token}`, "user-agent": "turnyard" },
      body,
    });
    if (!got.ok) {
      await got.body?.cancel();
      throw new Error(`Slack answers ${got.status}.`);
    }

    const said = saidShape.parse(await got.json());
    if (said.ok) return { kind: "ok", body: said };
    const why = said.error ?? "no reason";
    if (LATER.includes(why)) throw new Error(`Slack says ${why}.`);
    return { kind: "no", why };
  },
});

export const call = operation({
  label: "slack.call",
  input: z.object({ method: z.string(), fields: fieldsShape }),
  depends: { readKept, callWith },
  run: async ({ readKept, callWith }, { input, signal }): Promise<Got> => {
    const { app } = await readKept.run();
    if (!app) return { kind: "no", why: "not connected" };
    return callWith.run({ input: { ...input, token: app.token }, signal });
  },
});

const messageShape = z.object({
  ts: z.string(),
  text: z.optional(z.string()),
  user: z.optional(z.string()),
  bot_id: z.optional(z.string()),
  metadata: z.optional(
    z.object({ event_payload: z.optional(z.looseObject({ mark: z.unknown() })) }),
  ),
});

export type Message = z.infer<typeof messageShape>;

const pageShape = z.object({
  messages: z.array(messageShape),
  response_metadata: z.optional(z.object({ next_cursor: z.optional(z.string()) })),
});

/** The messages of one thread after this one, the oldest first. Slack gives the first one each time. */
export const messagesAfter = operation({
  label: "slack.messagesAfter",
  input: z.object({ channel: z.string(), root: z.string(), after: z.string() }),
  depends: { call },
  run: async ({ call }, { input: { channel, root, after }, signal, log }) => {
    const all: Message[] = [];
    let cursor: string | undefined;
    do {
      const fields = {
        channel,
        ts: root,
        oldest: after,
        limit: 200,
        include_all_metadata: "true",
        cursor,
      };
      const got = await call.run({ input: { method: "conversations.replies", fields }, signal });
      if (got.kind === "no") {
        log.warn("slack: cannot read a thread", { why: got.why });
        return all;
      }

      const page = pageShape.parse(got.body);
      all.push(...page.messages);
      cursor = page.response_metadata?.next_cursor || undefined;
    } while (cursor !== undefined);
    return all.filter(({ ts }) => Number(ts) > Number(after));
  },
});

/** The names that we know, by account. */
const names = resource({ label: "slack.names", factory: () => new Map<string, string>() });

const userShape = z.object({
  user: z.object({ name: z.string(), real_name: z.optional(z.string()) }),
});

export const nameOf = operation({
  label: "slack.nameOf",
  input: z.object({ user: z.string() }),
  depends: { names, call },
  run: async ({ names, call }, { input: { user }, signal }) => {
    const had = names.get(user);
    if (had !== undefined) return had;

    const got = await call.run({ input: { method: "users.info", fields: { user } }, signal });
    if (got.kind === "no") return "Somebody";

    const { name, real_name } = userShape.parse(got.body).user;
    names.set(user, real_name || name);
    return real_name || name;
  },
});

/** One message, with a button for each choice. */
export const noteShape = z.object({
  text: z.string(),
  buttons: z.optional(z.array(z.object({ label: z.string(), value: z.string() }))),
});

/** Slack takes no longer words on a button. */
const LABEL = 75;
/** And no more words in what rings on a phone. */
const SHORT = 300;

/** The words as Markdown, as the agent wrote them. */
const blocksOf = operation({
  label: "slack.blocksOf",
  input: noteShape,
  run: (_, { input: { text, buttons = [] } }) => {
    const blocks: unknown[] = [{ type: "markdown", text }];
    if (buttons.length) {
      const elements = buttons.map(({ label, value }, i) => ({
        type: "button",
        action_id: `answer-${i}`,
        text: { type: "plain_text", text: label.slice(0, LABEL) },
        value,
      }));
      blocks.push({ type: "actions", elements });
    }
    // Slack reads these three signs as its own marks.
    const plain = text.slice(0, SHORT).replaceAll(/[&<>]/g, " ");
    return { text: plain, blocks: JSON.stringify(blocks) };
  },
});

/** Writes a message once. After a stop, or with no answer, it looks for its mark first. */
export const post = operation({
  label: "slack.post",
  input: z.object({
    channel: z.string(),
    root: z.string(),
    /** The same mark is the same message. */
    mark: z.string(),
    /** It was not written before this time. */
    since: z.number(),
    ...noteShape.shape,
  }),
  depends: { call, messagesAfter, blocksOf },
  run: async ({ call, messagesAfter, blocksOf }, { input, signal }) => {
    const { channel, root, mark, since, text, buttons } = input;
    const after = String(Math.max(Number(root), since / 1000));
    const all = await messagesAfter.run({ input: { channel, root, after }, signal });
    const had = all.find((one) => one.bot_id && one.metadata?.event_payload?.mark === mark);
    if (had) return had.ts;

    const metadata = JSON.stringify({ event_type: "turnyard", event_payload: { mark } });
    const fields = {
      channel,
      thread_ts: root,
      metadata,
      unfurl_links: "false",
      ...blocksOf.run({ input: { text, buttons } }),
    };
    const got = await call.run({ input: { method: "chat.postMessage", fields }, signal });
    return got.kind === "ok" ? z.object({ ts: z.string() }).parse(got.body).ts : undefined;
  },
});

/** The message stays, with other words and with no buttons. */
export const rewrite = operation({
  label: "slack.rewrite",
  input: z.object({ channel: z.string(), ts: z.string(), text: z.string() }),
  depends: { call, blocksOf },
  run: async ({ call, blocksOf }, { input: { channel, ts, text }, signal }) => {
    const fields = { channel, ts, ...blocksOf.run({ input: { text } }) };
    await call.run({ input: { method: "chat.update", fields }, signal });
  },
});
