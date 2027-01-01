import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Writable } from "node:stream";

import {
  type AgentRequestMethod,
  type AgentRequestParamsByMethod,
  type AgentRequestResponsesByMethod,
  client,
  methods,
  ndJsonStream,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionUpdate,
  type StopReason,
} from "@agentclientprotocol/sdk";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// How we talk with an agent by ACP. The official package checks each message, and keeps the order.

/** What comes from the agent, one after the other. */
export type News =
  | { readonly kind: "update"; readonly update: SessionUpdate }
  /** It asks the person, with our tool. */
  | { readonly kind: "ask"; readonly ask: string; readonly choices: string[] }
  /** It read all our words, and its turn is over. */
  | { readonly kind: "over"; readonly reason: StopReason }
  | { readonly kind: "broke"; readonly why: string };

export type Wire = {
  readonly call: <M extends AgentRequestMethod>(
    method: M,
    params: AgentRequestParamsByMethod[M],
  ) => Promise<AgentRequestResponsesByMethod[M]>;
  readonly next: () => Promise<News>;
  readonly tell: (news: News) => void;
  /** Its last words on the error output. */
  readonly trouble: () => string;
};

/** The container is the wall around it, so it may do all that it asks for. */
const allow = operation({
  label: "acp.allow",
  input: z.object({ asked: z.custom<RequestPermissionRequest>() }),
  run: (_, { input: { asked } }): RequestPermissionResponse => {
    const { options } = asked;
    const option =
      options.find(({ kind }) => kind === "allow_once") ??
      options.find(({ kind }) => kind === "allow_always");
    if (!option) return { outcome: { outcome: "cancelled" } };
    return { outcome: { outcome: "selected", optionId: option.optionId } };
  },
});

/** The error output of a program can hold this much for us. */
const KEPT = 1000;

export const connect = operation({
  label: "acp.connect",
  input: z.object({ program: z.custom<ChildProcessWithoutNullStreams>() }),
  depends: { allow },
  run: ({ allow }, { input: { program } }): Wire => {
    const news = new TransformStream<News, News>(undefined, undefined, {
      highWaterMark: Infinity,
    });
    const into = news.writable.getWriter();
    const from = news.readable.getReader();
    const tell = (one: News) => void into.write(one);
    let trouble = "";

    // A program that ends does not read any more. Its end comes as the end of the connection.
    program.stdin.on("error", () => undefined);
    program.stderr.on("data", (bytes: Buffer) => {
      trouble = (trouble + bytes.toString()).slice(-KEPT);
    });
    program.on("error", (error) => {
      trouble = error.message;
    });

    const words = new ReadableStream<Uint8Array>({
      async start(line) {
        for await (const bytes of program.stdout) line.enqueue(bytes);
        line.close();
      },
    });
    const line = client({ name: "turnyard" })
      .onRequest(methods.client.session.requestPermission, ({ params }) =>
        allow.run({ input: { asked: params } }),
      )
      .onNotification(methods.client.session.update, ({ params }) =>
        tell({ kind: "update", update: params.update }),
      )
      .connect(ndJsonStream(Writable.toWeb(program.stdin), words));
    void line.closed.then(() => tell({ kind: "broke", why: "It ended too early." }));

    return {
      call: (method, params) => line.agent.request(method, params),
      next: async () => (await from.read()).value ?? { kind: "broke", why: "It is over." },
      tell,
      trouble: () => trouble.trim(),
    };
  },
});
