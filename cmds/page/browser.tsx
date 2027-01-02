import { createRouter, RouterProvider } from "@tanstack/react-router";
import { ws } from "@tinkered/bun/client";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import { page } from "@/page";
import { chest } from "@/page/chest";
import { hand } from "@/page/hand";
import { rack } from "@/page/rack";
import { items } from "@/page/records";
import { screens as sheets } from "@/page/screens";
import { told } from "@/page/told";
import { screens } from "@/page/view";
import { yard } from "@/page/yard";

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
    yard,
    rack,
    items,
    sheets,
    chest,
    hand({
      shelf: localStorage,
      paste: navigator.clipboard,
      wire: fetch,
    }),
    told({
      phone: {
        workers: "serviceWorker" in navigator ? navigator.serviceWorker : undefined,
        notes: "Notification" in window ? Notification : undefined,
      },
    }),
  ],
}).ready;

const router = createRouter({ routeTree: screens, context: { scope } });

declare module "@tanstack/react-router" {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- the router reads this name
  interface Register {
    router: typeof router;
  }
}

// You use this page, so your phone need not ring for what you see here. What the server does not
// hear now, it hears at the next touch.
router.subscribe("onResolved", () => {
  const params = router.state.matches.at(-1)?.params;
  const thread = params && "thread" in params ? params.thread : undefined;
  void scope.settle(told.arrive, { input: { thread } });
});

for (const touch of ["pointerdown", "keydown", "scroll"]) {
  document.addEventListener(touch, () => void scope.settle(told.here), {
    capture: true,
    passive: true,
  });
}

document.addEventListener("visibilitychange", () => {
  void scope.settle(document.visibilityState === "visible" ? told.here : told.away);
});

/** You put the phone away while you looked at a thread: you saw it. */
document.addEventListener("visibilitychange", () => {
  const thread = router.state.matches.at(-1)?.params;
  if (thread && "thread" in thread) scope.run(hand.look, { input: { thread: thread.thread } });
});

void scope.settle(told.look);

const box = document.getElementById("app");

if (box) {
  createRoot(box).render(
    <ScopeProvider scope={scope}>
      <RouterProvider router={router} />
    </ScopeProvider>,
  );
}
