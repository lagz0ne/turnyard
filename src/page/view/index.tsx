import {
  createRootRouteWithContext,
  createRoute,
  Outlet,
  useLocation,
} from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";
import { useData } from "@tinkered/react";

import { groups, hand, link } from "@/page/hand";
import { yard } from "@/page/yard";

import { List, Start } from "./list";
import { Machines } from "./machines";
import { Logo } from "./parts";
import { Thread } from "./thread";

// The screens, and what each address shows.

/** A phone shows the list or one thread. A wide screen shows both, side by side. */
function Frame() {
  const [state, all] = useData([link({}), groups({})]);
  const home = useLocation({ select: ({ pathname }) => pathname === "/" });
  const need = all?.find(({ name }) => name === "needs you")?.rows.length;
  if (state === "signed out") {
    return (
      <main className="out">
        <title>Turnyard</title>
        <Logo />
        <form action="/in">
          <button className="main">Sign in</button>
        </form>
      </main>
    );
  }

  return (
    <>
      <title>{need ? `(${need}) Turnyard` : "Turnyard"}</title>
      {state === "down" ? (
        <p className="down" role="status">
          No connection. What you see can be old.
        </p>
      ) : null}
      <div className="frame" data-at={home ? "list" : "thread"}>
        <aside aria-label="Threads">
          <List />
        </aside>
        <div className="pane">
          <Outlet />
        </div>
      </div>
    </>
  );
}

const root = createRootRouteWithContext<{ scope: Scope.Handle }>()({
  component: Frame,
});

const list = createRoute({ getParentRoute: () => root, path: "/", component: Start });

const thread = createRoute({
  getParentRoute: () => root,
  path: "/t/$thread",
  onEnter: ({ context, params }) => context.scope.run(hand.look, { input: params }),
  onLeave: ({ context, params }) => context.scope.run(hand.look, { input: params }),
  component: function One() {
    const { thread: id } = thread.useParams();
    return <Thread key={id} thread={id} />;
  },
});

const machines = createRoute({
  getParentRoute: () => root,
  path: "/machines",
  onEnter: ({ context }) => void context.scope.settle(yard.see, { input: { look: false } }),
  component: Machines,
});

export const screens = root.addChildren([list, thread, machines]);
