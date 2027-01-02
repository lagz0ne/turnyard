import "reflect-metadata";
import {
  AuthorityKeyIdentifierExtension,
  BasicConstraintsExtension,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension,
  type X509Certificate,
  X509CertificateGenerator,
} from "@peculiar/x509";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// Our own certificates. A program in a container talks TLS with our door for an address that has a
// secret, and trusts only this one authority beside the usual ones. Its key is never on a disk.

const KIND = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

const DAY = 24 * 3600 * 1000;
/** A server can run for so long. */
const LONG = 3650 * DAY;
/** TLS for a server. */
const SERVER = "1.3.6.1.5.5.7.3.1";

export type Authority = { readonly keys: CryptoKeyPair; readonly cert: X509Certificate };

const newKeys = operation({
  label: "certs.newKeys",
  run: () => crypto.subtle.generateKey(KIND, true, ["sign", "verify"]),
});

export const newAuthority = operation({
  label: "certs.newAuthority",
  depends: { newKeys },
  run: async ({ newKeys }, { clock }): Promise<Authority> => {
    const keys = await newKeys.run();
    const now = clock.currentTimeMillis();
    const cert = await X509CertificateGenerator.createSelfSigned({
      name: "CN=Turnyard on this machine",
      keys,
      notBefore: new Date(now - DAY),
      notAfter: new Date(now + LONG),
      signingAlgorithm: KIND,
      // Python refuses one without these.
      extensions: [
        new BasicConstraintsExtension(true, 0, true),
        new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
        await SubjectKeyIdentifierExtension.create(keys.publicKey),
      ],
    });
    return { keys, cert };
  },
});

/** The certificate and the key for one host. */
export const certFor = operation({
  label: "certs.certFor",
  input: z.object({ authority: z.custom<Authority>(), host: z.string() }),
  depends: { newKeys },
  run: async ({ newKeys }, { input: { authority, host }, clock }) => {
    const { keys: own, cert: by } = authority;
    const keys = await newKeys.run();

    const now = clock.currentTimeMillis();
    const cert = await X509CertificateGenerator.create({
      subject: "CN=Turnyard",
      issuer: by.subject,
      publicKey: keys.publicKey,
      signingKey: own.privateKey,
      notBefore: new Date(now - DAY),
      notAfter: new Date(now + LONG),
      signingAlgorithm: KIND,
      extensions: [
        new SubjectAlternativeNameExtension([{ type: "dns", value: host }]),
        new ExtendedKeyUsageExtension([SERVER]),
        await AuthorityKeyIdentifierExtension.create(own.publicKey),
      ],
    });

    const raw = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
    const key = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(raw).toString("base64")}\n-----END PRIVATE KEY-----\n`;
    return { key, cert: cert.toString("pem") };
  },
});
