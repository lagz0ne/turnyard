import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startNats, startPostgres } from "./stands";

// The program file with Postgres and NATS: `bun tests/shared.ts dist/turnyard`. It starts with the file
// of its folder, goes over to Postgres, and dies in the middle of its work.

const [file = ""] = process.argv.slice(2);
const program = join(process.cwd(), file);
const home = await mkdtemp(join(tmpdir(), "turnyard-shared-"));

const must = (is: boolean, what: string) => {
  if (!is) throw new Error(`Postgres and NATS do not work: ${what}.`);
};

const base = { ...process.env, TURNYARD_PORT: "4751", TURNYARD_AGENT: "script" };

const post = startNats();
const stand = await startPostgres();
const both = { TURNYARD_POSTGRES: await stand.fresh(), TURNYARD_NATS: post.url };

const call = async (args: string[], more: Record<string, string> = {}) => {
  const one = Bun.spawn([program, ...args], {
    env: { ...base, TURNYARD_HOME: home, ...more },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, note] = await Promise.all([
    new Response(one.stdout).text(),
    new Response(one.stderr).text(),
  ]);
  process.stdout.write(out + note);
  return { out, note, code: await one.exited };
};

const serve = async (more: Record<string, string> = {}) => {
  const server = Bun.spawn([program, "serve"], {
    env: { ...base, TURNYARD_HOME: home, ...more },
    stdout: "pipe",
    stderr: "inherit",
  });
  await server.stdout.getReader().read();
  return {
    stop: async (how: "SIGTERM" | "SIGKILL" = "SIGTERM") => {
      server.kill(how);
      await server.exited;
    },
  };
};

const rows = async (thread: string) =>
  (await call(["read", thread])).out.split("\n").map((row) => row.trim());

try {
  const old = await serve();
  must((await call(["send", "a", "--wait", "say one"])).code === 0, "a task with no Postgres");
  await call(["send", "b", "ask Which one? | blue | red; say Fine"]);
  must((await call(["copy"], both)).code !== 0, "no copy while the server runs");
  await old.stop();

  must((await call(["copy"])).code === 2, "a copy needs an address");
  must((await call(["copy"], both)).code === 0, "the copy");
  must((await call(["copy"], both)).code === 1, "a second copy changes nothing");

  const first = await serve(both);
  must((await rows("a")).includes("one"), "the old words are there");
  must((await call(["answer", "b", "blue", "--wait"])).out.includes("Fine"), "the old question");

  const other = await mkdtemp(join(tmpdir(), "turnyard-shared-other-"));
  const second = await call(["serve"], { ...both, TURNYARD_HOME: other, TURNYARD_PORT: "4752" });
  must(
    second.code !== 0 && second.note.includes("with another folder"),
    "one folder for one store",
  );

  await call(["send", "a", "say two; wait 2s; say three"]);
  await Bun.sleep(1000);
  await first.stop("SIGKILL");

  const third = await serve(both);
  const last = await call(["send", "a", "--wait", "say four"]);
  must(last.code === 0 && last.out.includes("four"), "it goes on after a hard stop");
  const all = await rows("a");
  for (const word of ["one", "two", "three", "four"]) {
    must(all.filter((row) => row === word).length === 1, `"${word}" is there once`);
  }
  await third.stop();
  must((await readdir(home)).includes("turnyard.db"), "the old file stays");
} finally {
  post.end();
  await stand.end();
}
