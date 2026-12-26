import { button, expect, openMatch, signIn, test } from "./fixtures";

test("wicket alerts require a click, handle denied permission and unsubscribe the final match", async ({ page }) => {
  const actions: string[] = [];
  await page.route("**/api/matches/engine-test/wicket-alerts/key", route =>
    route.fulfill({ json: { publicKey: "B" + "A".repeat(86) } }));
  await page.route("**/api/matches/engine-test/wicket-alerts", route => {
    const req = route.request();
    expect(req.headers().authorization).toContain("Bearer ");
    const { action, subscription } = req.postDataJSON();
    expect(subscription.endpoint).toBe("https://fcm.googleapis.com/fcm/send/test");
    actions.push(action);
    return route.fulfill({ json: { enabled: action === "enable", unsubscribe: action === "disable" } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "default" });
    Object.defineProperty(Notification, "requestPermission", { value: async () => {
      const count = Number(sessionStorage.getItem("asked")) + 1;
      sessionStorage.setItem("asked", String(count));
      return count === 1 ? "denied" : "granted";
    } });
    let active = false;
    const subscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/test",
      unsubscribe: async () => {
        active = false;
        sessionStorage.setItem("removed", "yes");
        return true;
      },
    };
    Object.defineProperty(PushManager.prototype, "getSubscription", { value: async () => active ? subscription : null });
    Object.defineProperty(PushManager.prototype, "subscribe", { value: async (options: PushSubscriptionOptionsInit) => {
      if (!options.userVisibleOnly || !options.applicationServerKey) throw new Error("Missing push options");
      active = true;
      return subscription;
    } });
  });
  await openMatch(page);
  const enable = button(page, "Enable wicket alerts");
  await expect(enable).toHaveCount(0);
  await signIn(page);
  await expect(enable).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("asked"))).toBeNull();
  await enable.click();
  await expect(page.getByText("Allow notifications in browser settings to enable alerts.")).toBeVisible();
  expect(actions).toEqual([]);
  await enable.click();
  await expect(page.getByText(/Alerts stay on/)).toBeVisible();
  await button(page, "Turn off wicket alerts").click();
  await expect(page.getByText("Wicket alerts off.")).toBeVisible();
  expect(actions).toEqual(["enable", "disable"]);
  expect(await page.evaluate(() => sessionStorage.getItem("removed"))).toBe("yes");
});

test("the worker tags a wicket by match and sequence and opens only local match pages", async ({ page, context }) => {
  await openMatch(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  const worker = context.serviceWorkers().find(item => item.url().endsWith("/sw.js"))!;
  const result = await worker.evaluate(async () => {
    const shown: NotificationOptions[] = [];
    const opened: string[] = [];
    const scope = globalThis as unknown as {
      registration: ServiceWorkerRegistration;
      clients: { matchAll: () => Promise<unknown[]>; openWindow: (url: string) => Promise<void> };
    };
    scope.registration.showNotification = async (_, options) => { shown.push(options!); };
    scope.clients.matchAll = async () => [];
    scope.clients.openWindow = async url => { opened.push(url); };
    const tasks: Promise<unknown>[] = [];
    const waitUntil = (task: Promise<unknown>) => tasks.push(task);
    const wicket = { matchId: "engine-test", seq: 7, title: "Wicket", body: "Bowled" };
    dispatchEvent(Object.assign(new Event("push"), { waitUntil, data: { json: () => wicket } }));
    for (const data of [shown[0].data, { matchId: "../account" }]) {
      const notification = { data, close() {} };
      dispatchEvent(Object.assign(new Event("notificationclick"), { waitUntil, notification }));
    }
    await Promise.all(tasks);
    return { shown, opened };
  });
  expect(result.shown).toEqual([{ body: "Bowled", tag: "wicket-engine-test-7", data: { matchId: "engine-test" } }]);
  expect(result.opened).toEqual([page.url()]);
});
