import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// What we keep about GitHub: the one account that gets in, and our two small apps there.

export const file = tag<string>({ label: "github.file" });
/** The only GitHub account that gets in. */
export const person = tag<string>({ label: "github.person" });
/** The API of GitHub. */
export const api = tag<string>({ label: "github.api" });
/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "github.wire" });

export const accountShape = z.object({ id: z.number(), login: z.string() });

const keptShape = z.object({
  person: accountShape,
  /** For the sign-in. It can read nothing. */
  app: z.optional(z.object({ client: z.string(), secret: z.string() })),
  /** For tasks from issues. `page` is its place at GitHub. */
  tasks: z.optional(z.object({ id: z.number(), key: z.string(), page: z.string() })),
});

export type Kept = z.infer<typeof keptShape>;

export const ask = operation({
  label: "github.ask",
  input: z.object({
    to: z.string(),
    method: z.optional(z.string()),
    body: z.optional(z.record(z.string(), z.string())),
    token: z.optional(z.string()),
  }),
  depends: { wire: wire.required },
  run: async ({ wire }, { input: { to, method, body, token }, signal }): Promise<unknown> => {
    const got = await wire(to, {
      method,
      signal,
      headers: {
        accept: "application/json",
        "user-agent": "turnyard",
        ...(body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (got.ok) return got.json();

    await got.body?.cancel();
    throw new Error(`GitHub answers ${got.status}.`);
  },
});

export const write = operation({
  label: "github.write",
  input: keptShape,
  depends: { file: file.required },
  run: async ({ file }, { input, random }) => {
    const half = join(dirname(file), `.${random.uuid()}`);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(half, JSON.stringify(input), { mode: 0o600 });
    await rename(half, file);
  },
});

/** What the file says, when it is for this person. Another name in the settings starts new. */
export const have = operation({
  label: "github.have",
  depends: { file: file.required, person: person.required },
  run: async ({ file, person }) => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    const kept = text === undefined ? undefined : keptShape.parse(JSON.parse(text));
    return kept?.person.login.toLowerCase() === person.toLowerCase() ? kept : undefined;
  },
});

/** The account that may come in, and our apps. */
export const read = operation({
  label: "github.read",
  depends: { have, person: person.required, api: api.required, ask, write },
  run: async ({ have, person, api, ask, write }, { signal }): Promise<Kept> => {
    const kept = await have.run();
    if (kept) return kept;

    const to = `${api}/users/${encodeURIComponent(person)}`;
    const input = { person: accountShape.parse(await ask.run({ input: { to }, signal })) };
    await write.run({ input });
    return input;
  },
});
