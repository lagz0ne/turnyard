import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { packShape, pieceShape, whichShape } from "@/host/pack-store";

import { packAnswer, VERSION, VERSION_HEADER } from "./contract";

// The packed bases, as a machine sees them: they are in the store of the server.

const url = tag<string>({ label: "linkPacks.url" });

const key = tag<string>({ label: "linkPacks.key" });

const wire = tag<typeof fetch>({ label: "linkPacks.wire" });

/** A piece gets this time. */
const SLOW = 2 * 60_000;

const call = operation({
  label: "linkPacks.call",
  input: z.object({
    path: z.array(z.union([z.string(), z.number()])),
    bytes: z.optional(z.custom<Uint8Array<ArrayBuffer>>()),
  }),
  depends: { url: url.required, key: key.required, wire: wire.required },
  run: async ({ url, key, wire }, { input: { path, bytes }, signal }) => {
    const at = path.map(encodeURIComponent).join("/");
    const got = await wire(`${url}/link/base/${at}`, {
      method: bytes ? "PUT" : "GET",
      body: bytes,
      headers: { authorization: `Bearer ${key}`, [VERSION_HEADER]: VERSION },
      signal: AbortSignal.any([signal, AbortSignal.timeout(SLOW)]),
    });
    if (!got.ok) throw new Error(`The server answers ${got.status} for a packed base.`);
    return new Uint8Array(await got.arrayBuffer());
  },
});

const find = operation({
  label: "linkPacks.find",
  input: whichShape,
  depends: { call },
  run: async ({ call }, { input: { project, name } }) => {
    const bytes = await call.run({ input: { path: [project, name] } });
    return packAnswer.parse(JSON.parse(new TextDecoder().decode(bytes))).pack;
  },
});

const read = operation({
  label: "linkPacks.read",
  input: pieceShape,
  depends: { call },
  run: ({ call }, { input: { project, name, id, piece } }): Promise<Uint8Array> =>
    call.run({ input: { path: [project, name, id, piece] } }),
});

const write = operation({
  label: "linkPacks.write",
  input: z.extend(pieceShape, { bytes: z.instanceof(Uint8Array) }),
  depends: { call },
  run: async ({ call }, { input: { project, name, id, piece, bytes } }) => {
    await call.run({
      input: { path: [project, name, id, piece], bytes: new Uint8Array(bytes) },
    });
  },
});

const done = operation({
  label: "linkPacks.done",
  input: z.extend(whichShape, { pack: packShape }),
  depends: { call },
  run: async ({ call }, { input: { project, name, pack } }) => {
    const bytes = new TextEncoder().encode(JSON.stringify(pack));
    await call.run({ input: { path: [project, name, pack.id, "done"], bytes } });
  },
});

export const linkPacks = capsule({
  label: "linkPacks",
  config: { url: url.required, key: key.required, wire: wire.required },
  exports: { find, read, write, done },
});
