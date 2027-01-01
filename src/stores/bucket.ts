import { capsule, resource, tag } from "@tinkered/core";
import { S3Client } from "bun";

import type { Objects } from "./slots";

// `objects` in a bucket of S3, or of a store that speaks the same words.

export type Bucket = {
  readonly bucket: string;
  /** None: S3 of Amazon. */
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
};

const at = tag<Bucket>({ label: "bucket.at" });

const objects = resource({
  label: "bucket.objects",
  depends: { at: at.required },
  factory: ({ at }): Objects => {
    const client = new S3Client(at);
    return {
      put: async ({ name, file }) => {
        await client.write(name, Bun.file(file));
      },
      get: async ({ name, file }) => {
        await Bun.write(file, client.file(name));
      },
      list: async (start) => {
        const names: string[] = [];
        let more: string | undefined;
        do {
          const got = await client.list({ prefix: start, continuationToken: more });
          for (const { key } of got.contents ?? []) names.push(key);
          more = got.isTruncated ? got.nextContinuationToken : undefined;
        } while (more !== undefined);
        return names;
      },
      drop: (name) => client.delete(name),
    };
  },
});

export const bucket = capsule({
  label: "bucket",
  config: { at: at.required },
  exports: { objects },
});
