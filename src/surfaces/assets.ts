import type { Handler } from "@tinkered/bun";
import { capsule, tag } from "@tinkered/core";

// Files with a fixed address, which a browser asks for by itself. They hold nothing of yours, so
// they need no sign-in.

type Asset = { readonly type: string; readonly body: string | Blob };

const files = tag<Readonly<Record<string, Asset>>>({ label: "assets.files" });

export const assets = capsule({
  label: "assets",
  config: { files: files.required },
  hooks: {
    async start({ config, next }): Promise<Handler> {
      await next();
      const all = new Map(Object.entries(config.files));
      return {
        fetch: async (request) => {
          const file = all.get(new URL(request.url).pathname);
          return (
            file &&
            new Response(file.body, {
              headers: { "content-type": file.type, "cache-control": "no-cache" },
            })
          );
        },
      };
    },
  },
});
