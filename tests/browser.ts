import { mkdir, mkdtemp } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:tls";

import { chromium, type Page } from "playwright-core";

import { CREW, MASTER, TEAM, TOPICS } from "./rights";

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
  // Nobody is there: no call of this test leaves the machine.
  ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
  USER: "you",
  NODE_EXTRA_CA_CERTS: join(home, "door.crt"),
};

const projects = {
  home: { accounts: ["work"] },
  shop: { accounts: ["work", "own"], machines: ["here", "desk"] },
  lab: { accounts: ["work"] },
  ours: { accounts: ["work"] },
  talk: { accounts: ["work"] },
};

await Bun.write(join(home, "turnyard.json"), JSON.stringify({ projects }));

const [key, cert] = [join(home, "door.key"), join(home, "door.crt")];

await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1 \
  -addext subjectAltName=IP:127.0.0.1 -keyout ${key} -out ${cert}`.quiet();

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

/** The maker of the phone: it takes the messages of the server. */
const taken: string[] = [];

const maker = Bun.serve({
  port: 4723,
  hostname: "127.0.0.1",
  tls: { key: Bun.file(key), cert: Bun.file(cert) },
  fetch: (request) => {
    taken.push(request.headers.get("content-encoding") ?? "");
    return new Response(null, { status: 201 });
  },
});

/** A test browser has no maker. So its address is ours, and the rest is the real browser. */
const ownMaker = () => {
  const mail = {
    endpoint: "https://127.0.0.1:4723/mail",
    unsubscribe: async () => true,
    toJSON: () => ({
      endpoint: mail.endpoint,
      keys: {
        p256dh:
          "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
        auth: "tBHItJI5svbpez7KI4CCXg",
      },
    }),
  };
  let on = false;
  Object.assign(PushManager.prototype, {
    getSubscription: async () => (on ? mail : null),
    subscribe: async () => {
      on = true;
      return mail;
    },
  });
};

/** A thread gives work to two others. You say yes once, and you can stop them all. */
const family = async (page: Page, press: (name: string) => Promise<void>) => {
  const shows = (text: string) => page.getByText(text).filter({ visible: true }).first().waitFor();
  await call("send", "team", "give say The API works | ask Which page first?; say I wait for both");
  await page.goto(`${url}/t/team`);
  await shows("ask Which page first?");
  await look(page, "give");
  await press("yes");
  await shows("I wait for both");
  await shows("waits");
  await look(page, "gave");

  await page.goto(`${url}/t/team.2`);
  await shows("Which page first?");
  await look(page, "child");
  await page.getByLabel("Your answer").fill("The shop");
  await press("Answer");
  await page.getByRole("link", { name: "for team", exact: true }).click();
  await page.waitForURL(`${url}/t/team`);
  await shows('Done, with "The shop".');
  await shows("rests");
  await look(page, "results");
};

/** You create a record, name an agent in it, and close it. */
const records = async (page: Page, press: (name: string) => Promise<void>) => {
  const shows = (text: string) => page.getByText(text).filter({ visible: true }).first().waitFor();
  await Bun.write(join(home, "talk.yaml"), TOPICS.replace("name: team", "name: talk"));
  await call("preset", "save", join(home, "talk.yaml"));
  await call("project", "talk", "--preset", "talk");
  await page.goto(url);
  await page.getByRole("link", { name: "Records" }).click();
  await shows("No records yet. Create one below.");
  await look(page, "records-none");

  await page.getByLabel("Title").fill("The shop takes an order twice");
  await press("@builder");
  const first = page.getByLabel("The first line. Name a role, and it starts");
  must((await first.inputValue()) === "@builder ", "the name of the role");
  const seen = "I press Pay two times, and I get two orders.";
  const says = "Each tap makes its own order. One id for each order repairs it.";
  await first.fill(`@builder ${seen}\ntransition topic/1 answer open ${says}\\nsay Seen`);
  await press("Create");
  await page.waitForURL(`${url}/r/talk/topic/1`);
  await shows("answer: now answered");
  await shows("nobody goes on with it");
  await look(page, "record");

  await page.getByLabel("Write a line").fill("Thank you, please build it.");
  await press("Comment");
  await shows("Thank you, please build it.");
  await page.getByLabel("All records").click();
  await page.getByRole("region", { name: "needs you" }).filter({ visible: true }).waitFor();
  await call("entity", "talk", "topic", "Send a mail for each order");
  await shows("Send a mail for each order");
  await look(page, "records");
  await page.getByLabel("All threads").click();
  // The thread of an agent has the name of the record too.
  const row = page.locator('a[href="/r/talk/topic/1"]').filter({ visible: true });
  await row.waitFor();
  await look(page, "records-home");

  await row.click();
  await press("close");
  await shows("close: now closed");
  await page.getByLabel("All records").click();
  await page.getByRole("region", { name: "done" }).waitFor();
};

/** You select the preset of each project, read one, and save your own text as its next version. */
const presets = async (page: Page, press: (name: string) => Promise<void>) => {
  await Bun.write(join(home, "team.yaml"), TEAM);
  await call("preset", "save", join(home, "team.yaml"));
  await page.getByRole("link", { name: "Select one" }).click();
  await page.getByLabel("Preset for home").selectOption("team");
  await look(page, "presets-none");
  const mine = page.getByRole("region", { name: "Project home" });
  await mine.getByRole("button", { name: "Select" }).click();
  await mine.getByText("follows team@1").waitFor();
  must((await call("project", "shop", "--preset", "chat")).includes("chat@1"), "the command");
  await page.getByText("follows chat@1").waitFor();
  await look(page, "presets");

  const team = page.getByRole("region", { name: "team", exact: true });
  await team.getByRole("link", { name: "Open" }).click();
  const text = page.getByLabel("The text of the preset");
  await text.fill(TEAM.replace("maxTries: 5\n", ""));
  await press("Save as version 2");
  await page.getByText("maxTries is missing.").waitFor();
  await look(page, "preset-wrong");
  await text.fill(TEAM.replace("maxTries: 5", "maxTries: 4"));
  await press("Save as version 2");
  await page.getByRole("button", { name: "Save as version 3" }).waitFor();
  await look(page, "preset");

  // The project keeps its version.
  await page.getByLabel("All presets").click();
  await mine.getByText("follows team@1").waitFor();

  // Nothing is in it yet, so it can move, and back.
  const moves = async (preset: string) => {
    await mine.getByText("Move it to another preset").click();
    await page.getByLabel("New preset for home").selectOption(preset);
    await press("Show the plan");
    await mine.getByText("moves from").waitFor();
    await look(page, "presets-plan");

    await press(`Move home to ${preset}`);
    await mine.getByText(`follows ${preset}`).waitFor();
  };
  await moves("mission@1");
  must((await call("project")).includes("home  mission@1"), "the project moved");
  await call("project", "home", "--preset", "team@1", "--migrate");
  await mine.getByText("follows team@1").waitFor();
  await page.getByLabel("All threads").click();
};

/** You tell each agent of a project something, see what they kept, and take it along to another preset. */
const memories = async (page: Page, press: (name: string) => Promise<void>) => {
  await Bun.write(join(home, "crew.yaml"), CREW);
  await call("preset", "save", join(home, "crew.yaml"));
  await call("project", "lab", "--preset", "crew");
  const kept = "keep lessons The tests need Docker.; keep notes The store is in src/stores.";
  await call("send", "first", kept, "--project", "lab", "--wait");

  await page.goto(`${url}/project/lab`);
  await page.getByText("The tests need Docker.", { exact: true }).waitFor();
  const text = page.getByLabel("Instructions for each agent of the project");
  await text.fill("Use bun, and never npm.");
  await press("Save as version 1");
  await page.getByText("version 1", { exact: true }).waitFor();
  await page.getByText("Delete", { exact: true }).first().click();
  await look(page, "project");
  must((await call("project", "lab")).includes("never npm"), "the command shows the text");

  await page.getByLabel("All projects").click();
  const lab = page.getByRole("region", { name: "Project lab" });
  await lab.getByText("Move it to another preset").click();
  await page.getByLabel("New preset for lab").selectOption("mission@1");
  await press("Show the plan");
  await lab.getByText("What agents kept goes with it:").waitFor();
  await page.getByLabel("lessons").selectOption("decided");
  await page.getByLabel("notes/builder").selectOption("archive");
  await look(page, "project-moves");
  await press("Move lab to mission@1");
  await lab.getByText("follows mission@1").waitFor();

  await lab.getByRole("link", { name: "Open" }).click();
  const decided = page.getByRole("region", { name: "decided" });
  await decided.getByText("The tests need Docker.", { exact: true }).waitFor();
  await decided.getByText("Delete", { exact: true }).click();
  await press("Delete memory 1 for good");
  await page.getByText("The tests need Docker.", { exact: true }).waitFor({ state: "detached" });
  await look(page, "project-after");
  await page.goto(url);
};

/** You delete a thread that rests, and it is not in the list any more. */
const deleted = async (page: Page, press: (name: string) => Promise<void>) => {
  await page.goto(`${url}/t/team`);
  const text = page.getByText("go, for good.");
  must(!(await text.isVisible()), "the page asks before it deletes");
  await page.getByLabel("More").click();
  await text.waitFor();
  await look(page, "delete");
  await press("Delete this thread");
  await page.getByText('There is no thread "team".').waitFor();
  await look(page, "deleted");

  await page.getByLabel("All threads").click();
  await page.getByRole("region", { name: "rests" }).waitFor();
  must((await page.locator('a[href="/t/team"]').count()) === 0, "the list without it");
};

/** You change who pays for a thread of a real agent. Its task is for a later year. */
const payers = async (page: Page) => {
  const task = ["--project", "shop", "--agent", "claude", "--at", "2099-01-01T02:00:00"];
  const account = page.getByLabel("The account that pays");

  await call("send", "later", "Look at the shop", ...task);
  await page.goto(`${url}/t/later`);
  must((await account.inputValue()) === "work", "the first account pays");
  await account.selectOption("own");
  await page.waitForFunction(() => document.querySelector("select")?.value === "own");
  await look(page, "account");
  must((await call("use", "later", "own")).includes("own pays for later"), "the command");

  const machine = page.getByLabel("The machine that works on it");
  must((await machine.inputValue()) === "", "each machine can take it");
  await machine.selectOption("desk");
  await page.waitForFunction(() => document.querySelectorAll("select")[1]?.value === "desk");
  await look(page, "machine");
};

const DRAWN = `The prices, and what I changed in [the code](src/price.ts:12):

| Size | Price |
|---|---|
| S | 4 |

\`\`\`diff
@@ -1 +1 @@
-const price = 3;
+const price = 4;
\`\`\`

![The prices](./charts/my%20prices.png)

\`\`\`choice
{"ask": "Which one next?", "of": ["Search", "Login"]}
\`\`\`

\`\`\`form
{"ask": "A new shop", "fields": [{"name": "Name"}, {"name": "Size", "of": ["S", "M"]}, {"name": "Note", "maybe": true}]}
\`\`\``;

/** A picture of one point. */
const DOT = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A task for tomorrow, and how it waits. */
const planned = async (page: Page) => {
  await page.goto(`${url}/t/drawn`);
  await page.getByLabel("The next task").fill("Look at the prices again");
  await page.getByLabel("It starts at").fill("2099-01-02T09:30");
  await page.getByLabel("Add files").setInputFiles([
    { name: "a very long name of a picture from my phone.png", mimeType: "image/png", buffer: DOT },
    { name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("uno") },
  ]);

  await look(page, "planned");
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator(".waiting summary").click();

  await page.getByText("Starts at").waitFor();
  await look(page, "planned-waits");
};

/** What an agent draws: you use each part once, and a picture comes from the save of the thread. */
const drawn = async (page: Page, press: (name: string) => Promise<void>) => {
  // The script says words back that it does not know.
  await call("send", "drawn", DRAWN, "--wait");
  await page.goto(`${url}/t/drawn`);
  const picture = page.getByRole("img", { name: "The prices" }).first();
  await picture.scrollIntoViewIfNeeded();
  const src = await picture.getAttribute("src");
  must(src === "/files?thread=drawn&path=charts%2Fmy+prices.png", `a picture at ${src}`);
  const code = await page.getByRole("link", { name: "the code" }).getAttribute("href");
  must(code === "/files?thread=drawn&path=src%2Fprice.ts", "the address of a file");
  must((await page.locator(".change .more").innerText()).includes("price = 4"), "a code change");
  await look(page, "drawn");

  await page.getByLabel("Name").fill("Hải Đăng");
  await page.getByRole("form", { name: "A new shop" }).getByLabel("Size").selectOption("M");
  await page.getByRole("form").getByRole("button", { name: "Send" }).first().click();
  await press("Login");
  await page.locator(".part.used").nth(1).waitFor();
  must((await page.locator(".part.used").count()) === 2, "each part is used");
  await page.getByText("Size: M", { exact: false }).first().waitFor();
  await look(page, "drawn-used");
};

/** You pause all new work, and the list says so until it goes on. */
const switches = async (page: Page, press: (name: string) => Promise<void>) => {
  await page.getByRole("link", { name: "Machines and accounts" }).click();
  await page.getByRole("region", { name: "here" }).waitFor();
  await press("Look again now");
  await page
    .getByText(/parts work/)
    .first()
    .waitFor();

  await press("Pause all new work");
  await press("Pause own");
  await page.getByRole("button", { name: "Resume own" }).waitFor();
  await look(page, "machines");

  await page.getByLabel("All threads").click();
  await page.getByRole("link", { name: "Paused: all new work, own" }).click();
  await press("Resume all new work");
  await press("Resume own");
  await page.getByRole("button", { name: "Pause own" }).waitFor();
  await page.getByLabel("All threads").click();
};

/** What an agent makes of the first screen, and a screen of its own. */
const HOME = [
  { "new-task": { place: "top" } },
  { counts: { project: "all", states: ["needs you", "runs", "rests"] } },
  { text: { text: "Good morning. The release goes out on Friday." } },
  { button: { name: "Plan my day", project: "shop", task: "say The plan is ready" } },
  {
    threads: {
      project: "all",
      states: ["needs you", "new", "runs", "stopped", "rests"],
      group: "project",
      fold: ["home"],
      lines: 1,
    },
  },
  { links: { to: ["machine-room", "machines", "presets"] } },
];

/** An agent changes the screens while you look, and you take it back. */
const screens = async (page: Page, press: (name: string) => Promise<void>) => {
  await Bun.write(join(home, "painter.yaml"), MASTER.replace("name: team", "name: painter"));
  await call("preset", "save", join(home, "painter.yaml"));
  await call("project", "ours", "--preset", "painter");
  await call("send", "tidy", "say The store is tidy", "--project", "home", "--wait");

  const room = JSON.stringify(["machines", "accounts"].map((name) => ({ [name]: {} })));
  const script = `screen machine-room ${room}; screen home ${JSON.stringify(HOME)}; say Look now`;
  await call("send", "painter", script, "--project", "ours", "--wait");
  await page.getByText("Good morning.").waitFor();
  await page.getByRole("link", { name: "Screens · version 2" }).waitFor();
  must((await page.locator(".frame .write").count()) === 1, "one place to write");
  await look(page, "screens-home");
  await press("Plan my day");
  await page.getByText("The plan is ready", { exact: true }).first().waitFor();
  await page.getByLabel("All threads").click();

  await page.getByRole("link", { name: "machine-room", exact: true }).click();
  await page.getByRole("region", { name: "here" }).waitFor();
  await look(page, "screens-more");
  await page.setViewportSize({ width: 1280, height: 800 });
  await look(page, "screens-wide");
  await page.setViewportSize({ width: 390, height: 780 });
  await page.getByLabel("All threads").click();

  await page.getByRole("link", { name: "Screens · version 2" }).click();
  const text = page.getByLabel("The text of your screens");
  await text.waitFor();
  await look(page, "screens-file");
  await text.fill("home: [chart]");
  await press("Save");
  await page.getByText("home.1: this is no block").waitFor();
  await press("Take the last change back");
  await page.getByText("Version 1", { exact: true }).waitFor();
  await press("Our own screens again");
  await page.getByText("Version 3", { exact: true }).waitFor();
  await page.getByLabel("All threads").click();
  await page.getByRole("region", { name: "rests" }).waitFor();
};

/** You keep a password, and a key that you paste into a task by mistake stops there. */
const secrets = async (page: Page, press: (name: string) => Promise<void>) => {
  await page.getByRole("link", { name: "Secrets", exact: true }).click();
  await page.getByText("Your first one").waitFor();
  await page.getByLabel("Name, as programs know it").fill("SHOP_KEY");
  await page.getByLabel("The password or key").fill("the-real-password-of-the-shop");
  await page.getByLabel("Addresses that it is for").fill("api.shop.example");
  await page.getByLabel("shop", { exact: true }).check();
  await look(page, "secrets-new");
  await press("Keep it");

  const mine = page.getByRole("region", { name: "SHOP_KEY" });
  await mine.getByText("for api.shop.example").waitFor();
  const shown = await page.content();
  must(!shown.includes("the-real-password"), "the password came back to the page");
  await look(page, "secrets");

  await page.getByLabel("All threads").click();
  const words = page.getByLabel("What do you want done?");
  await words.fill("say the-real-password-of-the-shop");
  await press("Start");
  await page.getByRole("link", { name: "Put it into your secrets" }).first().waitFor();
  await look(page, "secrets-stop");
  await words.fill("");

  await page.getByRole("link", { name: "Secrets", exact: true }).click();
  await mine.getByText("Delete", { exact: true }).click();
  await press("Delete SHOP_KEY for good");
  await page.getByText("Your first one").waitFor();
  await page.getByLabel("All threads").click();
  await page.getByRole("region", { name: "rests" }).waitFor();
};

/** A message comes to the real script of the page, and you tap it. */
const messages = async (page: Page, press: (name: string) => Promise<void>) => {
  await press("Tell me on this phone");
  await page.getByText("Messages are on").waitFor();
  must(taken.join() === "aes128gcm", "the first message");
  await look(page, "messages-on");

  const [worker] = page.context().serviceWorkers();
  if (!worker) throw new Error("The page has no script for messages.");
  const row = page
    .getByRole("region", { name: "rests" })
    .getByRole("link", { name: "Which color" });
  const thread = (await row.getAttribute("href"))?.replace("/t/", "") ?? "";
  const note = { id: "1", thread, title: "Shop", text: "Which color?" };

  const chrome = await page.context().newCDPSession(page);
  const found = Promise.withResolvers<string>();
  chrome.on("ServiceWorker.workerRegistrationUpdated", ({ registrations: [one] }) => {
    if (one) found.resolve(one.registrationId);
  });
  await chrome.send("ServiceWorker.enable");
  const message = { origin: url, registrationId: await found.promise, data: JSON.stringify(note) };
  // The same one twice, as after a stop of the server.
  await chrome.send("ServiceWorker.deliverPushMessage", message);
  await chrome.send("ServiceWorker.deliverPushMessage", message);

  const shown = () =>
    worker.evaluate(async () => {
      const { registration } = Object(globalThis);
      const all: Notification[] = await registration.getNotifications();
      return all.map(({ title, body, silent }) => `${title}: ${body} ${silent}`).join();
    });
  const end = Date.now() + 5000;
  while ((await shown()) !== "Shop: Which color? true" && Date.now() < end) await Bun.sleep(50);
  must((await shown()) === "Shop: Which color? true", `the phone shows "${await shown()}"`);

  await worker.evaluate(async () => {
    const { registration, NotificationEvent, WindowClient } = Object(globalThis);
    // Only a real tap may bring a window to the front.
    WindowClient.prototype.focus = async () => undefined;
    const [notification] = await registration.getNotifications();
    dispatchEvent(new NotificationEvent("notificationclick", { notification }));
  });
  await page.waitForURL(`${url}/t/${thread}`);
};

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
  const shows = (text: string) =>
    page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor();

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

  // Nothing starts before you select what each project follows.
  await shows("Nothing here. Write the first task.");
  must(await page.getByRole("button", { name: "Start" }).isDisabled(), "no start with no preset");
  await look(page, "no-preset");
  await presets(page, press);

  // A new thread, from the first screen.
  await shows("Nothing here. Write the first task.");
  const own = () =>
    document.fonts.load("14px Geist Variable", "aả").then((fonts) => fonts.length === 2);
  must(await page.evaluate(own), "the page has its own letters");
  await page
    .getByLabel("What do you want done?")
    .fill("ask Which color? | red | blue; say Painted");
  await page.getByLabel("Project").selectOption("shop · script");
  const proof = page.getByLabel("A command that proves it");
  await proof.fill("bun test search && bun run lint");
  await look(page, "way");
  await proof.fill("");
  await page.getByRole("button", { name: "Tasks from GitHub issues" }).waitFor();
  await look(page, "new");
  await press("Start");
  await press("blue");
  await shows("Painted");
  await shows("blue");
  await shows("rests");
  await look(page, "done");
  must((await call("list", "--json")).includes('"project":"shop"'), "the project of the thread");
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
  // Something was wrong before the stop: you still see it after the start.
  const alarm = {
    id: "off desk",
    since: Date.now(),
    title: 'The machine "desk" is away',
    text: "It was last here at 10:12 AM. Its threads wait: start it, or move them to another machine.",
    threads: ["paint-the-shop-1a2b", "later"],
  };
  await Bun.write(join(home, "alarms.json"), JSON.stringify({ alarms: [alarm] }));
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
  await shows("rests");
  await page.getByLabel("All threads").click();
  await shows("Turnyard");
  await page.getByRole("region", { name: "rests" }).waitFor();
  await page.getByRole("region", { name: 'The machine "desk" is away' }).waitFor();
  await look(page, "list");
  await switches(page, press);
  await screens(page, press);
  await secrets(page, press);
  await messages(page, press);

  // A wide screen shows the list beside the thread.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("region", { name: "rests" }).waitFor();
  await shows("zwei");
  await look(page, "wide");
  await page.setViewportSize({ width: 390, height: 780 });
  await payers(page);
  await family(page, press);
  await drawn(page, press);
  await planned(page);
  await memories(page, press);
  await records(page, press);
  await deleted(page, press);
};

if (pictures) await mkdir(pictures, { recursive: true });

for (const name of ["work", "own"]) {
  const secret = new Blob([`sk-ant-api03-${name}`]);
  const login = Bun.spawn([join(process.cwd(), file), "login", name], { env, stdin: secret });
  await login.exited;
}

let server = await serve();

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
  // The script for messages asks for a right certificate, also in a test.
  args: ["--ignore-certificate-errors"],
});

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 },
    ignoreHTTPSErrors: true,
    permissions: ["clipboard-read", "clipboard-write", "notifications"],
    deviceScaleFactor: pictures ? 2 : 1,
  });

  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(ownMaker);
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
  await maker.stop();
}

process.stdout.write("The page works.\n");
