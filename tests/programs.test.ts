import { createHmac } from "node:crypto";

import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { closeAll, closers } from "./coder";
import { makeHouse, paperIn } from "./house";
import { TOPICS } from "./rights";

// A program such as your CI: what its key allows, and how it hears that a thread needs it.

afterEach(closeAll);

const open = async (options: Parameters<typeof makeHouse>[0] = {}) => {
  const house = await makeHouse(options);
  closers.push(house.close);

  const keyOf = async (name: string, may: string) => {
    const { out } = await house.line(["keys", "--add", name, "--may", may, "--json"]);
    return z.object({ key: z.string() }).parse(JSON.parse(out)).key;
  };
  const as = (key: string, method: string, path: string, body?: object, more = {}) =>
    house.ask(method, path, body && JSON.stringify(body), {
      authorization: `Bearer ${key}`,
      ...more,
    });
  return { ...house, keyOf, as };
};

describe("the key of a program", () => {
  test("sends a task in the name of the program, and not in another one", async () => {
    const { line, keyOf, as } = await open();
    const key = await keyOf("ci", "send");

    const sent = await as(key, "POST", "/threads/a/tasks", {
      text: "say Hello",
      by: "ann",
    });
    expect(sent.status).toBe(200);
    await expect.poll(async () => (await line(["read", "a"])).out).toContain("- done");
    const { out } = await line(["read", "a", "--json"]);
    expect(out).toContain('"by":"ci"');
    expect(out).not.toContain('"by":"ann"');
  });

  test("does only what it may", async () => {
    const { keyOf, as } = await open({ rule: "ask" });
    const sends = await keyOf("ci", "send");
    const reads = await keyOf("board", "read");
    await as(sends, "POST", "/threads/a/tasks", { text: "push main" });
    const asked = z.object({ thread: z.object({ question: z.object({ id: z.string() }) }) });
    const question = async () => asked.parse(await (await as(reads, "GET", "/threads/a")).json());
    await expect.poll(question).toBeDefined();

    const say = { question: (await question()).thread.question.id, value: "yes" };
    const no = await as(sends, "POST", "/threads/a/answers", say);
    expect(no.status).toBe(403);
    expect(await no.json()).toEqual({ why: 'The key "ci" may not do this. It may: send.' });
    expect((await as(reads, "POST", "/threads/a/answers", say)).status).toBe(403);
    expect((await as(sends, "GET", "/threads")).status).toBe(403);
    expect((await as(reads, "POST", "/threads/b/tasks", { text: "say No" })).status).toBe(403);
    expect((await as(reads, "POST", "/files?thread=a&name=a.txt")).status).toBe(401);
    expect((await as(sends, "POST", "/files?thread=a&name=a.txt")).status).toBe(200);
    // No right of a program is enough for these.
    const all = await keyOf("all", "send,read,answer");
    for (const path of ["/keys", "/phones"]) {
      expect((await as(all, "GET", path)).status).toBe(403);
    }
    expect((await as(all, "POST", "/threads/a/answers", say)).status).toBe(200);
  });

  test("ends when you take it back, and when its name gets a new one", async () => {
    const { line, keyOf, as } = await open();
    expect((await line(["keys"])).out).toBe("No program has a key.\n");
    const old = await keyOf("ci", "read");
    const key = await keyOf("ci", "read,send");
    expect((await as(old, "GET", "/threads")).status).toBe(401);
    expect((await as(key, "GET", "/threads")).status).toBe(200);
    expect((await line(["keys"])).out).toMatch(/^ci .* may read, send\n$/);
    expect(JSON.parse((await line(["keys", "--json"])).out)).toMatchObject([{ name: "ci" }]);

    expect((await line(["keys", "--remove", "ci"])).out).toBe("The key of ci ended.\n");
    expect((await as(key, "GET", "/threads")).status).toBe(401);
    expect((await line(["keys", "--remove", "ci"])).note).toContain('There is no key "ci"');
  });

  test("creates a record and writes a line, but does not change its state", async () => {
    const { line, keyOf, as } = await open({ preset: TOPICS });
    const key = await keyOf("ci", "send,read");
    const at = "/projects/home/entities";
    const made = await as(key, "POST", at, { entity: "topic", title: "Build 7 failed" });
    expect(await made.json()).toEqual({ record: "topic/1" });

    const close = { transition: "close", saw: "open" };
    expect((await as(key, "POST", `${at}/topic/1/transitions`, close)).status).toBe(403);
    // The server writes the name of the key, not the one in the words.
    const said = { text: "See the log.", by: "ann" };
    expect((await as(key, "POST", `${at}/topic/1/comments`, said)).status).toBe(200);
    expect((await as(key, "GET", `${at}/topic/1`)).status).toBe(200);
    expect((await line(["entity", "home", "topic/1"])).out).toContain("2  ci\n    See the log.");
  });

  test("creates one record with the same key, and two programs can have the same one", async () => {
    const { keyOf, as } = await open({ preset: TOPICS });
    const keys = [await keyOf("ci", "send"), await keyOf("bot", "send")];
    const once = { "idempotency-key": "build-7" };
    const made = [];

    for (const key of [...keys, ...keys]) {
      const words = { entity: "topic", title: "Build 7 failed" };
      made.push(await (await as(key, "POST", "/projects/home/entities", words, once)).json());
    }

    expect(made.map(({ record }) => record)).toEqual(["topic/1", "topic/2", "topic/1", "topic/2"]);
  });

  test("needs a name and a right", async () => {
    const { line } = await open();
    expect((await line(["keys", "--add", "ci"])).note).toContain("--may send,read");
    expect((await line(["keys", "--add", "my ci", "--may", "send"])).note).toContain("no spaces");
    expect((await line(["keys", "--add", "ci", "--may", "all"])).note).toContain('"answer"');

    const { out } = await line(["keys", "--add", "ci", "--may", "send"]);
    expect(out).toMatch(/^turnyard_\S{43}\nThe key of ci\./);
  });
});

type Call = { readonly id: string; readonly signed: boolean; readonly body: unknown };

/** A program that hears. It checks each call as the receivers of Standard Webhooks do. */
const makeReceiver = (secret: () => string) => {
  const calls: Call[] = [];
  const answers: Response[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const text = await request.text();

      const id = request.headers.get("webhook-id") ?? "";
      const words = `${id}.${request.headers.get("webhook-timestamp")}.${text}`;
      const key = Buffer.from(secret().slice("whsec_".length), "base64");
      const right = `v1,${createHmac("sha256", key).update(words).digest("base64")}`;
      const signed = request.headers.get("webhook-signature") === right;
      calls.push({ id, signed, body: JSON.parse(text) });
      return answers.shift() ?? new Response();
    },
  });
  closers.push(() => server.stop(true));
  return { calls, answers, url: server.url.origin };
};

const makeFollowed = async () => {
  const known = { secret: "" };
  const receiver = makeReceiver(() => known.secret);
  const clock = makeTestClock({ now: Date.now() });
  const house = await open({ webhooks: [receiver.url], clock });

  const follow = async (...more: string[]) => {
    const { out } = await house.line([
      ...["webhooks", "a", "--add", `${receiver.url}/hook`, "--json"],
      ...more,
    ]);
    const got = z.object({ id: z.string(), secret: z.string() }).parse(JSON.parse(out));
    known.secret = got.secret;
    return got.id;
  };
  return {
    ...receiver,
    ...house,
    place: receiver.url,
    follow,
    pass: (ms: number) => clock.setTime(clock.currentTimeMillis() + ms),
  };
};

describe("a webhook", () => {
  test("tells a program each question and each end, signed and in order", async () => {
    const { calls, line, follow } = await makeFollowed();
    await line(["send", "a", "say Before", "--wait"]);
    await follow();
    await line(["send", "a", "ask Which? | blue | red; say Fine"]);
    await expect.poll(() => calls).toHaveLength(1);
    await line(["answer", "a", "blue", "--wait"]);
    await expect.poll(() => calls).toHaveLength(2);

    expect(calls.every(({ signed }) => signed)).toBe(true);
    expect(new Set(calls.map(({ id }) => id)).size).toBe(2);
    expect(calls.map(({ body }) => body)).toMatchObject([
      { type: "thread.question", data: { thread: "a", ask: "Which?", choices: ["blue", "red"] } },
      { type: "task.end", data: { thread: "a", end: "done" } },
    ]);
  });

  test("ends with its thread", async () => {
    const { line, home, pass, follow } = await makeFollowed();
    await line(["send", "a", "say Hi", "--wait"]);
    const id = await follow();

    const kept = () => paperIn(home, "webhooks");
    expect(await kept()).toContain(id);

    await line(["delete", "a", "--yes"]);
    await expect
      .poll(async () => {
        pass(60_000);
        return kept();
      })
      .not.toContain(id);
  });

  test("can want only the end, and also of what came before it", async () => {
    const { calls, line, follow } = await makeFollowed();
    await line(["send", "a", "say One", "--wait"]);
    await follow("--want", "end", "--after", "0");
    await expect.poll(() => calls).toHaveLength(1);

    await line(["send", "a", "ask Which? | blue | red", "--wait"]);
    await line(["answer", "a", "blue", "--wait"]);
    await expect.poll(() => calls).toHaveLength(2);
    expect(calls.map(({ body }) => body)).toMatchObject([
      { type: "task.end" },
      { type: "task.end" },
    ]);
  });

  test("comes again after a fault, with the same id, and the next one waits", async () => {
    const { calls, answers, line, follow, pass } = await makeFollowed();
    await line(["send", "a", "say Before", "--wait"]);
    await follow("--want", "end");
    answers.push(new Response(null, { status: 503 }));
    await line(["send", "a", "say One", "--wait"]);
    await expect.poll(() => calls).toHaveLength(1);
    await line(["send", "a", "say Two", "--wait"]);
    await expect.poll(async () => (await line(["webhooks", "a"])).out).toContain("1 calls failed");
    expect(calls).toHaveLength(1);

    pass(6000);
    await expect.poll(() => calls).toHaveLength(3);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2]?.id).not.toBe(calls[0]?.id);
    await expect
      .poll(async () => (await line(["webhooks", "a"])).out)
      .toMatch(/^\S+ {2}http\S+ {2}end\n$/);
  });

  test("waits as long as a busy program says, and is off after three days", async () => {
    const { calls, answers, line, follow, pass } = await makeFollowed();
    await line(["send", "a", "say Before", "--wait"]);
    await follow("--want", "end");
    const busy = { status: 429, headers: { "retry-after": "60" } };
    answers.push(new Response(null, busy));
    await line(["send", "a", "say One", "--wait"]);
    const state = async () => (await line(["webhooks", "a"])).out;
    await expect.poll(state).toContain("1 calls failed");
    pass(30_000);
    await line(["list"]);
    expect(calls).toHaveLength(1);

    for (let times = 2; times <= 10; times += 1) {
      answers.push(new Response(null, { status: 302, headers: { location: "/other" } }));
      pass(27 * 60 * 60_000);
      await expect.poll(() => calls).toHaveLength(times);
      const next = times < 10 ? `${times} calls failed` : "so it is off";
      await expect.poll(state).toContain(next);
    }
  });

  test("ends when the program is gone, or when you remove it", async () => {
    const { calls, answers, line, follow } = await makeFollowed();
    await line(["send", "a", "say Before", "--wait"]);
    await follow();
    answers.push(new Response(null, { status: 410 }));
    await line(["send", "a", "say One", "--wait"]);
    await expect
      .poll(async () => (await line(["webhooks", "a"])).out)
      .toBe("No address hears about it.\n");

    const id = await follow();
    expect(JSON.parse((await line(["webhooks", "a", "--json"])).out)).toMatchObject([{ id }]);
    expect((await line(["webhooks", "a", "--json"])).out).not.toContain("whsec_");
    expect((await line(["webhooks", "a", "--remove", id])).out).toContain("hears nothing");
    expect((await line(["webhooks", "a", "--remove", id])).note).toContain("There is no webhook");
    await line(["send", "a", "say Two", "--wait"]);
    expect(calls).toHaveLength(1);
  });

  test("calls only the addresses that you named", async () => {
    const { line, keyOf, as, place } = await makeFollowed();
    await line(["send", "a", "say One", "--wait"]);
    const to = (...more: string[]) => line(["webhooks", "a", "--add", ...more]);
    expect((await to("http://127.0.0.1:1/x")).note).toContain('in "webhooks" of turnyard.json');
    expect((await to("no address")).note).toContain('in "webhooks" of turnyard.json');
    expect((await to(place, "--want", "all")).code).toBe(1);
    expect((await line(["webhooks", "b", "--add", place])).note).toContain('There is no "b".');

    const key = await keyOf("ci", "read");
    const body = { url: place, want: ["end"] };
    for (let i = 0; i < 10; i += 1) {
      expect((await as(key, "POST", "/threads/a/webhooks", body)).status).toBe(200);
    }
    expect(await (await as(key, "POST", "/threads/a/webhooks", body)).json()).toEqual({
      why: "A thread has at most 10 webhooks.",
    });
  });
});
