import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Each sign-in is closed on disk with one secret, the seal. So a copy of the database or of one file
// says nothing. AES-256-GCM, with the key of the seal from HKDF, as WebCrypto has them.

const secret = tag<string>({ label: "seal.secret" });

const START = "sealed1 ";

/** The length of what is new in each text. */
const FRESH = 12;

const key = resource({
  label: "seal.key",
  depends: { secret: secret.required },
  factory: async ({ secret }) => {
    const words = new TextEncoder();
    const raw = await crypto.subtle.importKey("raw", words.encode(secret), "HKDF", false, [
      "deriveKey",
    ]);
    const way = {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: words.encode("turnyard seal"),
    };
    return crypto.subtle.deriveKey(way, raw, { name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
  },
});

const textShape = z.object({ name: z.string(), text: z.string() });

const close = operation({
  label: "seal.close",
  input: textShape,
  depends: { key },
  run: async ({ key }, { input: { name, text } }) => {
    const words = new TextEncoder();
    const iv = crypto.getRandomValues(new Uint8Array(FRESH));
    const way = { name: "AES-GCM", iv, additionalData: words.encode(name) };
    const closed = await crypto.subtle.encrypt(way, key, words.encode(text));
    return `${START}${Buffer.concat([iv, new Uint8Array(closed)]).toString("base64url")}`;
  },
});

const open = operation({
  label: "seal.open",
  input: textShape,
  depends: { key },
  run: async ({ key }, { input: { name, text } }) => {
    if (!text.startsWith(START)) return text;

    const all = Uint8Array.from(Buffer.from(text.slice(START.length), "base64url"));
    const additionalData = new TextEncoder().encode(name);
    const way = { name: "AES-GCM", iv: all.subarray(0, FRESH), additionalData };
    const plain = await crypto.subtle.decrypt(way, key, all.subarray(FRESH)).catch(() => undefined);
    if (!plain) {
      throw new Error(
        `"${name}" was closed with another seal. Put the old file "seal" back, or the old TURNYARD_SEAL.`,
      );
    }
    return new TextDecoder().decode(plain);
  },
});

export const seal = capsule({
  label: "seal",
  config: { secret: secret.required },
  exports: { close, open },
});
