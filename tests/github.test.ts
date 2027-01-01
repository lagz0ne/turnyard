import { afterEach, expect, test } from "vite-plus/test";

import { makeHouse } from "./house";
import { makeBrowser, makeHub } from "./hub";

// Sign in with GitHub, over real ports, with a small GitHub of ours.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const makeBoth = async (person = "lagz0ne") => {
  const hub = makeHub();
  closers.push(hub.close);
  const house = await makeHouse({ github: { person, hub } });
  closers.push(house.close);
  return { hub, ...house, browser: () => makeBrowser(house.url) };
};

const unescape = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");

/** The form that makes the app. */
const formOf = (text: string) => {
  const action = new URL(unescape(/action="([^"]+)"/.exec(text)?.[1] ?? ""));
  const manifest = JSON.parse(unescape(/name="manifest" value="([^"]+)"/.exec(text)?.[1] ?? ""));
  return { action, manifest, state: action.searchParams.get("state") ?? "" };
};

type Both = Awaited<ReturnType<typeof makeBoth>>;

/** The first time: the owner makes the app. */
const setUp = async ({ hub, browser }: Both) => {
  const mine = browser();
  const { manifest, state } = formOf((await mine.open("/github")).text);
  const made = await mine.open(hub.create(manifest, state));
  expect(made).toMatchObject({ status: 303, to: "http://127.0.0.1/github" });
  return mine;
};

test("the first time you make the app, then you are in, and the next time one tap is enough", async () => {
  const both = await makeBoth("LagZ0ne");
  const { hub, browser, line } = both;
  expect((await browser().open("/in")).text).toContain("Sign in with GitHub");

  const mine = browser();
  const first = await mine.open("/github");
  const { action, manifest } = formOf(first.text);
  expect(action.pathname).toBe("/settings/apps/new");
  expect(manifest).toMatchObject({
    name: "Turnyard 127.0.0.1",
    redirect_url: "http://127.0.0.1/github/made",
    callback_urls: ["http://127.0.0.1/github/back"],
    public: false,
    default_permissions: {},
  });

  const ready = await setUp(both);
  const { to } = await ready.open("/github");
  expect(new URL(to).searchParams.get("code_challenge_method")).toBe("S256");
  const inside = await ready.open(hub.authorize(new URL(to)));
  expect(inside).toMatchObject({ status: 303, to: "/" });
  expect(ready.jar.get("turnyard")).toMatch(/^[\w-]{72}$/);
  expect((await line(["phones"])).out).toMatch(/ GitHub lagz0ne\n$/);

  // The app stays. A late second answer of GitHub changes nothing.
  const other = browser();
  const again = await other.open("/github");
  expect(again.status).toBe(303);
  expect(await other.open(hub.authorize(new URL(again.to)))).toMatchObject({ to: "/" });
});

test("somebody else gets in neither as the first one nor later", async () => {
  const both = await makeBoth();
  const { hub, browser, line } = both;
  hub.signIn("stranger");
  const thief = browser();
  const { manifest, state } = formOf((await thief.open("/github")).text);
  const first = await thief.open(hub.create(manifest, state));
  expect(first).toMatchObject({ status: 403 });
  expect(first.text).toContain("The app belongs to stranger, and this Turnyard to lagz0ne.");
  expect((await thief.open("/github")).text).toContain("Make it on GitHub");

  hub.signIn("lagz0ne");
  await setUp(both);
  hub.signIn("stranger");
  const { to } = await thief.open("/github");
  const later = await thief.open(hub.authorize(new URL(to)));
  expect(later).toMatchObject({ status: 403 });
  expect(later.text).toContain("stranger cannot sign in here.");
  expect(thief.jar.get("turnyard")).toBeNull();
  expect((await line(["phones"])).out).toContain("Nobody is signed in.");
});

test("an answer counts once, and only in the browser that asked", async () => {
  const both = await makeBoth();
  const { hub, browser } = both;
  const mine = browser();
  await mine.open("/github");
  const early = await mine.open(
    `/github/back?code=x&state=${(mine.jar.get("turnyard-github") ?? "").split(".")[0]}`,
  );
  expect(early.text).toContain("The GitHub app is not here yet.");

  const ready = await setUp(both);
  const { to } = await ready.open("/github");
  const answer = hub.authorize(new URL(to));
  const other = await browser().open(answer);
  expect(other).toMatchObject({ status: 403 });
  expect(other.text).toContain("This sign-in is over, or it is not yours.");

  expect(await ready.open(answer)).toMatchObject({ status: 303, to: "/" });
  const second = await ready.open(answer);
  expect(second).toMatchObject({ status: 403 });
  expect(second.text).toContain("GitHub did not accept this sign-in.");
  expect((await ready.open("/github/else")).status).toBe(404);
});

test("GitHub does not answer: it says so, and the next try works", async () => {
  const both = await makeBoth();
  const { hub, browser } = both;
  hub.breaks(true);
  const got = await browser().open("/github");
  expect(got).toMatchObject({ status: 403 });
  expect(got.text).toContain("GitHub does not answer. Try again soon.");
  hub.breaks(false);
  await setUp(both);

  const wrong = await makeBoth("nobody-there");
  expect((await wrong.browser().open("/github")).text).toContain("GitHub does not answer.");
});
