import { createRootRouteWithContext, createRoute, Outlet } from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";
import { useData } from "@tinkered/react";

import { groups, hand, link } from "@/page/hand";

import { List } from "./list";
import { Thread } from "./thread";

// The screens, and what each address shows.

/** Every screen, with what you must know about the way to the server. */
function Frame() {
  const [state, all] = useData([link({}), groups({})]);
  const need = all?.find(({ name }) => name === "needs you")?.rows.length;
  if (state === "signed out") {
    return (
      <main className="out">
        <title>Turnyard</title>
        <h1>Sign in</h1>
        <p>Run this where Turnyard runs, and open its link here:</p>
        <pre>turnyard phone "my phone"</pre>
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
      <Outlet />
    </>
  );
}

const root = createRootRouteWithContext<{ scope: Scope.Handle }>()({
  component: Frame,
});

const list = createRoute({ getParentRoute: () => root, path: "/", component: List });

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

export const screens = root.addChildren([list, thread]);
