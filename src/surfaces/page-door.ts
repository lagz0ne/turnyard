import type { Handler } from "@tinkered/bun";
import { capsule, tag, type Capsule } from "@tinkered/core";

// Only the page's own path reaches its socket. Without this, `ws.server` of Tinker 0.63 reads each
// path first, and a path that is not valid, such as `/threads/%`, breaks the request.

const socket = tag<Capsule.Binding<Handler>>({ label: "pageDoor.socket" });

const path = tag<string>({ label: "pageDoor.path" });

export const pageDoor = capsule({
  label: "pageDoor",
  config: { socket: socket.required, path: path.required },
  hooks: {
    async start({ config, next, session }): Promise<Handler> {
      await next();
      const { path, socket } = config;
      const meta = { role: "handler", explain: "The socket of the page" } as const;
      const { fetch: answer, websocket } = session({}, meta).resolve(socket);

      return {
        websocket,
        fetch: (request, scope, bun) =>
          new URL(request.url).pathname === path ? answer(request, scope, bun) : undefined,
      };
    },
  },
});
