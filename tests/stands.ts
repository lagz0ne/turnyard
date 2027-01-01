import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SQL } from "bun";

// The real Postgres and the real NATS, in containers of their own, for as long as the tests of a file run.

const docker = (...args: string[]) => execFileSync("docker", args).toString().trim();

/** Starts it, and gives its address on this machine. */
const start = (port: number, ...args: string[]) => {
  const label = ["--label", "turnyard-stand"];
  const id = docker(
    "run",
    "--detach",
    "--rm",
    ...label,
    "--publish",
    `127.0.0.1::${port}`,
    ...args,
  );
  const [address = ""] = docker("port", id, String(port)).split("\n");
  return { id, address, end: () => void docker("rm", "--force", id) };
};

const until = async (works: () => Promise<unknown>) => {
  for (let tries = 0; ; tries += 1) {
    try {
      return await works();
    } catch (error) {
      if (tries > 300) throw error;
      await Bun.sleep(100);
    }
  }
};

export const startPostgres = async () => {
  const memory = ["--tmpfs", "/var/lib/postgresql"];
  const box = start(
    5432,
    ...memory,
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "postgres:18-alpine",
  );
  const url = (name: string) => `postgres://postgres@${box.address}/${name}`;
  const db = new SQL({ url: url("postgres"), max: 1 });
  // It starts two times: the first one only makes its files, and listens on no port.
  await until(() => db`SELECT 1`);

  /** Runs a tool of Postgres for one database. Its backup is one file in the box. */
  const tool = async (at: string, ...args: string[]) => {
    const name = new URL(at).pathname.slice(1);
    const command = ["docker", "exec", box.id, ...args, "--username=postgres", `--dbname=${name}`];
    const ran = Bun.spawn(command, { stderr: "pipe" });
    if (await ran.exited) throw new Error(await new Response(ran.stderr).text());
  };

  let n = 0;
  return {
    id: box.id,
    /** Makes a backup, as the README says. */
    dump: (at: string) => tool(at, "pg_dump", "--format=custom", "--file=/tmp/turnyard.dump"),
    /** Brings it back, into an empty database. */
    bring: (at: string) => tool(at, "pg_restore", "--exit-on-error", "/tmp/turnyard.dump"),
    /** An empty database. */
    fresh: async () => {
      n += 1;
      await db.unsafe(`CREATE DATABASE yard${n}`);
      return url(`yard${n}`);
    },
    end: async () => {
      await db.close({ timeout: 0 });
      // The server goes on after a statement that Postgres refused, so a test can pass with one.
      const { stderr } = Bun.spawnSync(["docker", "logs", box.id]);
      box.end();
      const refused = /ERROR: .*\n.*STATEMENT: [^]{0,300}/.exec(stderr.toString());
      if (refused) throw new Error(`Postgres refused this: ${refused[0]}`);
    },
  };
};

export const startNats = (...flags: string[]) => {
  const box = start(4222, "nats:2-alpine", ...flags);
  return { ...box, url: `nats://${box.address}` };
};

/** A store that speaks the words of S3, with one empty bucket for each call of `fresh`. */
export const startBuckets = async () => {
  const s3 = { accessKeyId: "yard", secretAccessKey: "only for a test" };
  const dir = await mkdtemp(join(tmpdir(), "turnyard-buckets-"));
  const box = start(
    7070,
    "--volume",
    `${dir}:/data`,
    "--tmpfs",
    "/meta",
    "--env",
    `ROOT_ACCESS_KEY=${s3.accessKeyId}`,
    "--env",
    `ROOT_SECRET_KEY=${s3.secretAccessKey}`,
    "versity/versitygw:v1.12.0",
    "posix",
    "--sidecar",
    "/meta",
    "/data",
  );
  const endpoint = `http://${box.address}`;
  await until(() => fetch(endpoint));

  let n = 0;
  return {
    fresh: async () => {
      n += 1;
      const at = { ...s3, endpoint, region: "us-east-1" };
      // Each folder is a bucket.
      await mkdir(join(dir, `yard${n}`));
      return { ...at, bucket: `yard${n}` };
    },
    end: box.end,
  };
};

/** A way to an address that a test can cut, as a broken network does. */
export const makeWire = (address: string) => {
  const [hostname = "", port = ""] = address.split(":");
  let whole = true;
  const ends = new Set<Socket>();

  const server = createServer((near) => {
    if (!whole) {
      near.destroy();
      return;
    }

    const far = createConnection(Number(port), hostname);
    for (const [from, to] of [
      [near, far],
      [far, near],
    ] as const) {
      ends.add(from);
      from.on("error", () => undefined);
      from.on("close", () => {
        ends.delete(from);
        to.destroy();
      });
      from.pipe(to);
    }
  });

  const { promise, resolve } = Promise.withResolvers<string>();
  server.listen(0, "127.0.0.1", () => {
    const at = server.address();
    resolve(typeof at === "object" && at ? `127.0.0.1:${at.port}` : "");
  });

  const cut = () => {
    whole = false;
    for (const end of ends) end.destroy();
  };
  return {
    address: promise,
    cut,
    mend: () => {
      whole = true;
    },
    end: () => {
      cut();
      server.close();
    },
  };
};
