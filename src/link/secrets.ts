import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { unpacked } from "@/host/frames";
import { type Asked, requestShape, type Sent } from "@/secrets/shapes";

import { askedAnswer, SENT, VERSION, VERSION_HEADER } from "./contract";

// A request with a secret in it, as a machine sends it: with the stand-in, to the server.

const url = tag<string>({ label: "linkSecrets.url" });

const key = tag<string>({ label: "linkSecrets.key" });

const wire = tag<typeof fetch>({ label: "linkSecrets.wire" });

const send = operation({
  label: "linkSecrets.send",
  input: z.custom<Asked>(),
  depends: { url: url.required, key: key.required, wire: wire.required, unpacked },
  run: async ({ url, key, wire, unpacked }, { input }): Promise<Sent> => {
    const { who, body, until } = input;
    const head = Buffer.from(JSON.stringify(requestShape.parse(input)));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(head.length);
    const got = await wire(`${url}/link/secret/${encodeURIComponent(who.id)}`, {
      method: "POST",
      body: new Uint8Array(Buffer.concat([size, head, body])),
      headers: { authorization: `Bearer ${key}`, [VERSION_HEADER]: VERSION },
      signal: until,
    });
    if (!got.ok || !got.body) {
      throw new Error(`The server answers ${got.status} for a request with a secret.`);
    }

    const answer = await unpacked.run({ input: { body: got.body } });
    if (answer.headers.get(SENT) === "ask") return askedAnswer.parse(await answer.json());
    answer.headers.delete(SENT);
    return { kind: "got", got: answer };
  },
});

export const linkSecrets = capsule({
  label: "linkSecrets",
  config: {
    /** The server, and the key that it gave to this machine. */
    url: url.required,
    key: key.required,
    wire: wire.required,
  },
  exports: { send },
});
