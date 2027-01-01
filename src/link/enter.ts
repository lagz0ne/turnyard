import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join as path } from "node:path";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { joinAnswer, noAnswer, VERSION, VERSION_HEADER } from "./contract";

// How this machine joins a server: it gives the code, and keeps the key that comes back.

const file = tag<string>({ label: "enter.file" });

const wire = tag<typeof fetch>({ label: "enter.wire" });

/** Over HTTPS, or on this machine only: the key goes with each call. */
const urlShape = z.url({ protocol: /^https?$/, abort: true }).check(
  z.refine((text) => {
    const { protocol, hostname } = new URL(text);
    return protocol === "https:" || ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
  }),
);

const keptShape = z.object({ url: z.string(), name: z.string(), key: z.string() });

export type Kept = z.infer<typeof keptShape>;

/** The server of this machine. None: it did not join one. */
const read = operation({
  label: "enter.read",
  depends: { file: file.required },
  run: async ({ file }): Promise<Kept | undefined> => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    return text === undefined ? undefined : keptShape.parse(JSON.parse(text));
  },
});

const keep = operation({
  label: "enter.keep",
  input: keptShape,
  depends: { file: file.required },
  run: async ({ file }, { input, random }) => {
    const half = path(dirname(file), `.${random.uuid()}`);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(half, JSON.stringify(input), { mode: 0o600 });
    await rename(half, file);
  },
});

const join = operation({
  label: "enter.join",
  input: z.object({ url: z.string(), code: z.string() }),
  depends: { wire: wire.required, keep },
  run: async ({ wire, keep }, { input, signal }) => {
    const address = urlShape.safeParse(input.url);
    if (!address.success) {
      return { kind: "no", why: `"${input.url}" is not an address over HTTPS.` } as const;
    }

    const url = address.data.replace(/\/+$/, "");
    const headers = { authorization: `Bearer ${input.code}`, [VERSION_HEADER]: VERSION };
    const answer = await wire(`${url}/link/join`, { method: "POST", headers, signal }).catch(
      () => undefined,
    );
    if (!answer) return { kind: "no", why: `No answer from ${url}.` } as const;

    const body: unknown = await answer.json().catch(() => undefined);
    const got = joinAnswer.safeParse(body);
    if (!got.success) {
      const why = noAnswer.safeParse(body).data?.why ?? `It is no Turnyard: ${url}.`;
      return { kind: "no", why } as const;
    }

    await keep.run({ input: { ...got.data, url } });
    return { kind: "joined", name: got.data.name } as const;
  },
});

export const enter = capsule({
  label: "enter",
  config: { file: file.required, wire: wire.required },
  exports: { join, read },
});
