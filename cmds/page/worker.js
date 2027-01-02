// It runs in the browser also when the page is closed. It shows a message, and opens what it is about.

addEventListener("install", () => self.skipWaiting());
addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** One after the other, or two messages that come together would not see each other. */
let last = Promise.resolve();

addEventListener("push", (event) => {
  const { id, thread = "", path = "", title, text } = event.data.json();
  const tag = thread || path || "turnyard";
  const show = async () => {
    // The newest message of a thread or a record takes the place of the one before. The same one rings once.
    const before = await self.registration.getNotifications({ tag });
    const same = before.some(({ data }) => data.id === id);
    await self.registration.showNotification(title, {
      body: text,
      tag,
      renotify: !same,
      silent: same,
      icon: "/icon.png",
      data: { id, thread, path },
    });
  };
  last = last.then(show, show);
  event.waitUntil(last);
});

addEventListener("notificationclick", (event) => {
  const { thread, path } = event.notification.data;
  const to = thread ? `/t/${encodeURIComponent(thread)}` : path || "/";
  event.notification.close();
  const open = async () => {
    const [page] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!page) return self.clients.openWindow(to);
    await page.focus();
    return page.navigate(to);
  };
  event.waitUntil(open());
});
