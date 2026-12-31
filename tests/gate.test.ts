import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";

import { accounts } from "@/host/accounts";
import { gate } from "@/host/gate";

// The gate by itself, with a provider that does what no real one should do.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const makeProvider = (answer: (request: Request) => Response | Promise<Response>) => {
  const got: { path: string; headers: Headers }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      got.push({ path: new URL(request.url).pathname, headers: request.headers });
      return answer(request);
    },
  });
  closers.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, got, stop: () => server.stop(true) };
};

const begin = async (provider: string) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-gate-"));
  const dir = join(home, "gate");
  const signIns = accounts({ dir: join(home, "accounts") });
  const door = gate({ dir, provider, wire: fetch, token: signIns.read });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), signIns, door],
  }).ready;
  closers.push(() => scope.close());

  const save = (name: string, token: string) => scope.run(signIns.save, { input: { name, token } });
  const open = (account: string) =>
    scope.run(door.open, { input: { grant: { account, hosts: [] } } });
  const call = (pass: string, path = "/v1/messages") =>
    fetch(`http://gate${path}`, {
      unix: join(dir, "gate.sock"),
      method: "POST",
      body: "{}",
      redirect: "manual",
      headers: { authorization: `Bearer ${pass}`, "x-api-key": "mine", "anthropic-beta": "b" },
    });
  return { home, save, open, call };
};

test("an account has a name and a token of a plan", async () => {
  const { home, save } = await begin("http://127.0.0.1:9");
  expect(await save("work", " sk-ant-oat01-a\n")).toEqual({ kind: "saved" });
  expect(await save("../work", "sk-ant-oat01-a")).toEqual({ kind: "bad name" });
  expect(await save("home", "my words")).toEqual({ kind: "bad token" });
  expect(await readdir(join(home, "accounts"))).toEqual(["work"]);
});

test("each pass uses its own account, and ends with its run", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { save, open, call } = await begin(url);
  await save("work", "sk-ant-oat01-work");
  await save("home", "sk-ant-oat01-home");

  const one = await open("work");
  const two = await open("home");
  expect((await call(one.pass)).status).toBe(200);
  expect((await call(two.pass)).status).toBe(200);
  expect(got.map(({ headers }) => headers.get("authorization"))).toEqual([
    "Bearer sk-ant-oat01-work",
    "Bearer sk-ant-oat01-home",
  ]);
  expect(got[0]?.headers.get("x-api-key")).toBeNull();
  expect(got[0]?.headers.get("anthropic-beta")).toBe("b");

  one.end();
  expect((await call(one.pass)).status).toBe(401);
  expect((await call(two.pass)).status).toBe(200);
});

test("the sign-in goes to the provider only", async () => {
  const other = makeProvider(() => Response.json({}));
  const { url, got } = makeProvider(() => Response.redirect(other.url, 307));
  const { save, open, call } = await begin(url);
  await save("work", "sk-ant-oat01-work");
  const { pass } = await open("work");

  expect((await call(pass)).status).toBe(307);
  expect(got).toHaveLength(1);
  for (const path of ["/v1/files", "//evil.test/v1/messages", "/v1/messages/../files"]) {
    expect((await call(pass, path)).status).toBe(403);
  }
  expect(got).toHaveLength(1);
  expect(other.got).toHaveLength(0);
});

test("with no sign-in or no provider the agent gets a clear answer", async () => {
  const { url, stop } = makeProvider(() => Response.json({}));
  const { home, save, open, call } = await begin(url);
  const { pass } = await open("work");
  const none = await call(pass);
  expect(none.status).toBe(502);
  expect(await none.text()).toContain("Run: turnyard login work");

  await save("work", "sk-ant-oat01-work");
  expect((await call(pass)).status).toBe(200);
  await stop();
  const gone = await call(pass);
  expect(gone.status).toBe(502);
  expect(await gone.text()).not.toContain("sk-ant-oat01-work");

  // A sign-in with a broken file is not sent, and not shown.
  await writeFile(join(home, "accounts", "work"), "sk-ant\noat01-work");
  expect(await (await call(pass)).text()).not.toContain("oat01-work");
});
