import { mkdir, mkdtemp } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:tls";

import { chromium, type Page } from "playwright-core";

// Uses the page of a program file as you would, on a screen as wide as a phone:
// `bun tests/browser.ts dist/turnyard [folder for pictures]`. The server dies in the middle.
// The phone reaches it over HTTPS through a door in front of it, as with `tailscale serve`.

const [file = "", pictures] = process.argv.slice(2);
const home = await mkdtemp(join(tmpdir(), "turnyard-browser-"));
const url = "https://127.0.0.1:4722";

const env = {
  ...process.env,
  TURNYARD_HOME: home,
  TURNYARD_PORT: "4721",
  TURNYARD_PUBLIC: url,
  TURNYARD_GITHUB: "lagz0ne",
  USER: "you",
};

const [key, cert] = [join(home, "door.key"), join(home, "door.crt")];

await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1 \
  -keyout ${key} -out ${cert}`.quiet();

const door = createServer(
  { key: await Bun.file(key).text(), cert: await Bun.file(cert).text() },
  (phone) => {
    const inside = connect(4721, "127.0.0.1");
    phone.pipe(inside).pipe(phone);

    phone.on("error", () => inside.destroy());
    inside.on("error", () => phone.destroy());
    phone.on("close", () => inside.destroy());
    inside.on("close", () => phone.destroy());
  },
).listen(4722, "127.0.0.1");

const serve = async () => {
  const server = Bun.spawn([join(process.cwd(), file), "serve"], {
    cwd: home,
    env,
    stdout: "pipe",
    stderr: "inherit",
  });
  await server.stdout.getReader().read();
  return server;
};

const call = async (...args: string[]) => {
  const one = Bun.spawn([join(process.cwd(), file), ...args], { cwd: home, env, stdout: "pipe" });
  const out = await new Response(one.stdout).text();
  await one.exited;
  return out;
};

const must = (is: boolean, what: string) => {
  if (!is) throw new Error(`The page does not work: ${what}.`);
};

const bad: string[] = [];

/** Nothing goes over the edge, and one picture when you want it. */
const look = async (page: Page, name: string) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  must(wide <= 0, `"${name}" is ${wide} pixels too wide`);
  if (pictures) await page.screenshot({ path: join(pictures, `${name}.png`) });
};

const story = async (page: Page, kill: () => Promise<void>, again: () => Promise<void>) => {
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const shows = (text: string) => page.getByText(text, { exact: true }).first().waitFor();

  await page.goto(url);
  await shows("Sign in");
  await look(page, "signed-out");
  await press("Sign in");
  await page.getByRole("button", { name: "Sign in with GitHub" }).waitFor();
  await look(page, "ways");
  const { link } = JSON.parse(await call("phone", "my phone", "--json"));
  await page.goto(link);
  await look(page, "link");
  await press("Sign in");

  // A new thread, from the first screen.
  await shows("Nothing here. Write the first task.");
  await page
    .getByLabel("What do you want done?")
    .fill("ask Which color? | red | blue; say Painted");
  await look(page, "new");
  await press("Start");
  await press("blue");
  await shows("Painted");
  await shows("blue");
  await page.getByText("rests", { exact: true }).waitFor();
  await look(page, "done");
  await page.getByRole("button", { name: "Copy" }).first().click();
  await shows("Copied");
  must(
    (await page.evaluate(() => navigator.clipboard.readText())) === 'Done, with "blue".',
    "the copy",
  );

  // The server dies while you write. Your words stay, and count once.
  await page.getByLabel("The next task").fill("ask And the name?; say Named; wait 60s; say Late");
  await kill();
  await shows("No connection. What you see can be old.");
  await look(page, "no-connection");
  await again();
  await page.getByText("No connection").waitFor({ state: "detached", timeout: 40_000 });
  await press("Send");
  await page.getByLabel("Your answer").fill("Hải Đăng");
  await look(page, "question");
  await press("Answer");
  await shows("Named");

  // What waits: change it, move it, drop it.
  for (const text of ["say two", "say three", "say four"]) {
    await page.getByLabel("The next task").fill(text);
    await press("Send");
    await page.waitForFunction(
      () => document.querySelector<HTMLTextAreaElement>(".write textarea")?.value === "",
    );
  }
  await page.getByText("3 tasks wait").click();
  const task = (text: string) => page.getByRole("listitem").filter({ hasText: text });
  await task("say four").getByRole("button", { name: "Drop" }).click();
  await page.getByText("2 tasks wait").waitFor();
  await shows("A task that waited was dropped.");
  await task("say two").getByRole("button", { name: "Change" }).click();
  await page.getByLabel("The words of this task").fill("say zwei");
  await press("Save");
  await shows("say zwei");
  await task("say three").getByRole("button", { name: "Up" }).click();
  await look(page, "waiting");
  await press("Stop");
  await press("Go on");
  await shows("zwei");
  const texts = await page.locator(".text .words").allInnerTexts();
  must(texts.join() === "Painted,Named,three,zwei", `the thread says ${texts.join()}`);

  // An end that comes after you left is new. So look at it first.
  await page.getByText("rests", { exact: true }).waitFor();
  await page.getByLabel("All threads").click();
  await shows("Turnyard");
  await page.getByRole("region", { name: "rests" }).waitFor();
  await look(page, "list");
};

if (pictures) await mkdir(pictures, { recursive: true });
let server = await serve();

const browser = await chromium.launch(
  process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" },
);

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 },
    ignoreHTTPSErrors: true,
    permissions: ["clipboard-read", "clipboard-write"],
    deviceScaleFactor: pictures ? 2 : 1,
  });

  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => bad.push(String(error)));

  const kill = async () => {
    server.kill("SIGKILL");
    await server.exited;
  };
  const again = async () => {
    server = await serve();
  };

  await story(page, kill, again).catch(async (error: unknown) => {
    await page.screenshot({ path: join(home, "broken.png") });
    process.stderr.write(`${await page.locator("body").innerText()}\n${home}/broken.png\n`);
    throw error;
  });

  must(bad.length === 0, bad.join("; "));
} finally {
  await browser.close();
  server.kill();
  await server.exited;
  door.close();
}

process.stdout.write("The page works.\n");
