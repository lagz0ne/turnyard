import { createRouter, RouterProvider } from "@tanstack/react-router";
import { ws } from "@tinkered/bun/client";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import { page } from "@/page";
import { hand } from "@/page/hand";
import { screens } from "@/page/view";

// The page in the browser. Nothing else here knows that it is a browser.

const scope = await createScope({
  capsules: [
    ws.client({
      url: `${location.origin.replace(/^http/, "ws")}/rpc`,
      // A phone that slept can hold a dead link. Then this finds it.
      keepAlive: { every: 25_000, wait: 5000 },
    }),
    page.board({ read: ws.client }),
    page.api({ remote: ws.client }),
    hand({ shelf: localStorage, paste: navigator.clipboard }),
  ],
}).ready;

const router = createRouter({ routeTree: screens, context: { scope } });

declare module "@tanstack/react-router" {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- the router reads this name
  interface Register {
    router: typeof router;
  }
}

/** You put the phone away while you looked at a thread: you saw it. */
document.addEventListener("visibilitychange", () => {
  const thread = router.state.matches.at(-1)?.params;
  if (thread && "thread" in thread) scope.run(hand.look, { input: { thread: thread.thread } });
});

const box = document.getElementById("app");

if (box) {
  createRoot(box).render(
    <ScopeProvider scope={scope}>
      <RouterProvider router={router} />
    </ScopeProvider>,
  );
}
