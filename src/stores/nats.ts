import { AsyncLocalStorage } from "node:async_hooks";

import { connect, type NatsConnection, type Subscription } from "@nats-io/transport-node";
import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Live } from "./slots";

// `live` between servers, over NATS. Each server hears its own words at once, and sends them to the
// others. So one server works also when NATS is away.
//
// NATS keeps nothing. After a gap, each one who listens gets a ring, and looks again.

/** `nats://host:4222`, or `tls://`. It can have a name and a password, or a token, in front. */
const url = tag<string>({ label: "nats.url" });

/** A word of another server belongs to no work of this one: not to the run that made the line, and not
 * to the one that listened first. */
const outside = AsyncLocalStorage.snapshot();

type Topic = { readonly hears: Set<(word: string) => void>; sub?: Subscription };

type Line = { on?: NatsConnection; up: boolean };

const topics = resource({ label: "nats.topics", factory: () => new Map<string, Topic>() });

const line = resource({ label: "nats.line", factory: (): Line => ({ up: false }) });

/** A topic can hold any character, and a subject cannot. */
const subjectOf = operation({
  label: "nats.subjectOf",
  input: z.object({ topic: z.string() }),
  run: (_, { input: { topic } }) => `turnyard.${Buffer.from(topic).toString("base64url")}`,
});

/** Hears the other servers about one topic. */
const listen = operation({
  label: "nats.listen",
  input: z.object({ topic: z.string() }),
  depends: { topics, line, subjectOf },
  run: ({ topics, line, subjectOf }, { input }) => {
    const topic = topics.get(input.topic);
    if (!topic || topic.sub || !line.on) return;

    topic.sub = line.on.subscribe(subjectOf.run({ input }), {
      callback: (error, message) => {
        if (error) return;
        const word = message.string();
        for (const hear of topic.hears) outside(hear, word);
      },
    });
  },
});

const live = resource({
  label: "nats.live",
  depends: { topics, line, listen, subjectOf },
  factory: ({ topics, line, listen, subjectOf }): Live => ({
    say: async (topic, word) => {
      for (const hear of topics.get(topic)?.hears ?? []) hear(word);
      // While it is away, words would pile up. Nobody needs them later.
      if (line.up) line.on?.publish(subjectOf.run({ input: { topic } }), word);
    },
    hear: (name, hear) => {
      const topic: Topic = topics.get(name) ?? { hears: new Set() };
      topics.set(name, topic);
      topic.hears.add(hear);
      listen.run({ input: { topic: name } });
      return () => {
        topic.hears.delete(hear);
        if (topic.hears.size || topics.get(name) !== topic) return;
        topics.delete(name);
        topic.sub?.unsubscribe();
      };
    },
  }),
});

/** The way in to NATS, from its address. */
const signInOf = operation({
  label: "nats.signInOf",
  depends: { url: url.required },
  run: ({ url }) => {
    const { protocol, host, username, password } = new URL(url);
    const [user, pass] = [username, password].map(decodeURIComponent);
    const who = pass ? { user, pass } : { token: user };
    return { servers: host, ...(user ? who : {}), ...(protocol === "tls:" ? { tls: {} } : {}) };
  },
});

/** Each one who listens looks again: a word can be lost. */
const ring = operation({
  label: "nats.ring",
  depends: { topics, listen },
  run: ({ topics, listen }) => {
    for (const [topic, { hears }] of topics) {
      listen.run({ input: { topic } });
      for (const hear of hears) outside(hear, "");
    }
  },
});

/** Keeps the line to NATS for as long as the server runs. */
const keep = operation({
  label: "nats.keep",
  input: z.object({ until: z.instanceof(AbortSignal) }),
  depends: { line, signInOf, ring },
  run: async ({ line, signInOf, ring }, { input: { until }, log }) => {
    const gone = Promise.withResolvers<undefined>();
    until.addEventListener("abort", () => gone.resolve(undefined), { once: true });
    // When the server ends before it got a line, this ends too, and nobody waits for it.
    const asked = connect({
      ...signInOf.run(),
      name: "turnyard",
      // Its own words are heard already.
      noEcho: true,
      waitOnFirstConnect: () => !until.aborted,
      maxReconnectAttempts: -1,
      reconnectTimeWait: 1000,
      pingInterval: 10_000,
    });
    const on = await Promise.race([asked, gone.promise]);
    if (!on) return void asked.then((late) => late.close()).catch(() => undefined);

    line.on = on;
    line.up = true;
    ring.run();
    void gone.promise.then(() => on.close());
    for await (const { type } of on.status()) {
      if (type === "disconnect") {
        line.up = false;
        log.warn("nats: the line is down");
      }
      if (type === "reconnect") {
        line.up = true;
        log.info("nats: the line is up again");
        ring.run();
      }
    }
  },
});

export const nats = capsule({
  label: "nats",
  config: { url: url.required },
  exports: { live },
  hooks: {
    async start({ settle, next, closing, log, defer }) {
      const words = { role: "worker", explain: "Keeps the line to the other servers" } as const;
      const keeping = settle(keep, { input: { until: closing } }, words).then((got) => {
        if (got.status !== "success") log.error("nats: no line to the other servers");
      });
      defer(() => keeping);
      return next();
    },
  },
});
