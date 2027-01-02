// A service that wants a key. It shows in its answer what it got, as a careless one does.

export const HOST = "api.shop.test";
export const REAL = "real/key+with=signs-4711";

export const makeShop = () => {
  const got: { url: string; method: string; headers: Headers; body: string }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const { headers, method } = request;
      const { pathname, search } = new URL(request.url);
      const body = await request.text();
      got.push({ url: pathname + search, method, headers, body });
      if (pathname === "/pieces") {
        const half = Math.floor(REAL.length / 2);
        const pieces = new ReadableStream({
          start: async (out) => {
            out.enqueue(new TextEncoder().encode(`a ${REAL.slice(0, half)}`));
            await Bun.sleep(50);
            out.enqueue(new TextEncoder().encode(`${REAL.slice(half)} z`));
            out.close();
          },
        });
        return new Response(pieces);
      }

      // As Git meets it: it says who it is only when somebody asks.
      if (pathname.startsWith("/code.git") && !headers.has("authorization")) {
        const asks = { "www-authenticate": "Basic realm=code" };
        return new Response("Who?", { status: 401, headers: asks });
      }

      const shown = { auth: headers.get("authorization"), url: pathname + search, body };
      const answer = Response.json(shown, { headers: { "x-key": headers.get("x-key") ?? "none" } });
      answer.headers.append("set-cookie", "one=1");
      answer.headers.append("set-cookie", "two=2");
      return answer;
    },
  });

  /** The way there: all hosts are this one. */
  const wire = (url: string, init: RequestInit) => {
    const { host, pathname, search } = new URL(url);
    return fetch(`http://127.0.0.1:${server.port}${pathname}${search}`, {
      ...init,
      headers: [...new Headers(init.headers), ["x-host", host]],
    });
  };
  return { got, wire, close: () => server.stop(true) };
};
