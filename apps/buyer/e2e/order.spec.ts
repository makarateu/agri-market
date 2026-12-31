import type { Page } from "@playwright/test";
import type { BuyerOrder, OrderStatus, PartStatus } from "@agri/api";
import { button, chooseFiveKg, expect, openSale, orderNumber, PAY_PAGE, payOrder, telegramApp, test } from "./fixtures";

// BUYER-6

const chips = (page: Page, text: string) => page.getByRole("main").locator("span.rounded-full").getByText(text, { exact: true });
const step = (page: Page, name: string) =>
  page.getByRole("list", { name: "Progress" }).getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
const control = (page: Page, name: string, data: object) => page.context().request.post(`/__mock/${name}`, { data });

/** Gives the two sales of order 0147 these statuses, for the ones that the mock has no scenario for. */
async function setParts(page: Page, status: OrderStatus, parts: [PartStatus, PartStatus]) {
  await page.route("**/api/v1/buyer/orders/0147", async (route) => {
    const response = await route.fetch();
    const order = (await response.json()) as BuyerOrder;
    const time = order.placedAt;
    order.status = status;
    order.parts.forEach((part, index) => {
      const hasCome = parts[index] !== "paid";
      Object.assign(part, { status: parts[index], readyAt: hasCome ? time : null, collectedAt: parts[index] === "collected" ? time : null });
    });
    order.readyKg = order.parts.filter((part) => part.status === "ready_for_pickup").reduce((sum, { totalKg }) => sum + totalKg, 0);
    await route.fulfill({ response, json: order });
  });
}

test("V4-8: after paying it says so, with a close button instead of back", async ({ page }) => {
  await openSale(page);
  await chooseFiveKg(page);
  await button(page, "Pay 15,500 ៛ by KHQR").click();
  await expect(page).toHaveURL(PAY_PAGE);
  const number = orderNumber(page);
  await payOrder(page);
  const received = page.getByRole("heading", { name: "Payment received" });
  await expect(received).toBeVisible();
  await expect(page.getByText("Paid 15,500 ៛")).toBeVisible();
  await page.reload();
  await expect(received).toBeVisible();

  // Later it is an order like any other.
  await page.getByRole("link", { name: "View my orders" }).click();
  await page.getByRole("link", { name: new RegExp(`Order ${number},`) }).click();
  await expect(page).toHaveURL(new RegExp(`/orders/${number}$`));
  await expect(page.getByRole("heading", { name: `Order ${number}` })).toBeVisible();
  await expect(received).toBeHidden();
  await page.getByRole("link", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/orders$/);

  await page.goto(`/orders/${number}?paid=1`);
  await page.getByRole("link", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/sales$/);
});

test.describe("not paid", () => {
  test.use({ scenario: "paying" });

  test("V4-8: an order without a payment opens the pay screen, also after its time", async ({ page }) => {
    await page.goto("/orders/0147");
    await expect(page).toHaveURL(/\/orders\/0147\/pay$/);
    await control(page, "expire", { orderNumber: "0147" });
    await page.goto("/orders/0147");
    await expect(page).toHaveURL(/\/orders\/0147\/pay$/);
    await expect(page.getByRole("heading", { name: "Payment time is over" })).toBeVisible();
  });
});

test.describe("partly ready", () => {
  test.use({ scenario: "day2" });

  test("BUYER-6: shows what is ready now, with the sales apart", async ({ page }) => {
    await page.goto("/orders/0147");
    await expect(page.getByRole("heading", { name: "Order 0147" })).toBeVisible();
    await expect(page.getByText("Ready now: 3 of 8 kg")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Mixed vegetables" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cucumber and pumpkin" })).toBeVisible();
    await expect(step(page, "Ready for pickup")).toContainText("1 of 2 sales ready");
    await expect(page.getByText("You can pick up what is ready now. Or wait and pick up everything at once.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Show pickup code" })).toHaveAttribute("href", "/orders/0147/pickup");
    // Buyers cannot cancel.
    await expect(button(page, /cancel/i)).toHaveCount(0);
  });

  test("BUYER-6: one sale collected before, and the other one ready", async ({ page }) => {
    await setParts(page, "ready_for_pickup", ["collected", "ready_for_pickup"]);
    await page.goto("/orders/0147");
    await expect(page.getByText("Ready now: 3 of 8 kg")).toBeVisible();
    await expect(step(page, "Paid")).toContainText(/by KHQR/);
    await expect(step(page, "Collected")).toContainText("1 of 2 sales collected");
    await expect(step(page, "Collected").getByRole("img", { name: "Not yet" })).toBeVisible();
  });

  test("BUYER-6: arriving goods and the handover show by themselves", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/orders/0147?paid=1");
    await expect(page.getByText("Ready now: 3 of 8 kg")).toBeVisible();
    await control(page, "arrive", { saleNumber: "SO-0031", pointId: "sen_sok" });
    await expect(chips(page, "Ready for pickup")).toHaveCount(3, { timeout: 15_000 });
    await expect(page.getByText("8 kg, 22,300 ៛")).toBeVisible();
    await control(page, "hand-over", { orderNumber: "0147" });
    await expect(chips(page, "Collected")).toHaveCount(3, { timeout: 15_000 });
    await expect(step(page, "Collected")).toContainText(/\d+ \w+, \d\d:\d\d/);
    await expect(page.getByRole("link", { name: "Show pickup code" })).toHaveCount(0);
  });
});

test.describe("ready", () => {
  test.use({ scenario: "day2-pickup" });

  test("BUYER-6: everything is ready", async ({ page }) => {
    await page.goto("/orders/0147");
    await expect(chips(page, "Ready for pickup")).toHaveCount(3);
    await expect(step(page, "Ready for pickup")).toContainText(/\d+ \w+, \d\d:\d\d/);
    await expect(page.getByRole("link", { name: "Show pickup code" })).toBeVisible();
    await expect(page.getByRole("link", { name: "View my orders" })).toBeVisible();
  });
});

test.describe("with an order that waits for its goods", () => {
  test.use({ scenario: "day1-closed" });

  test("V4-8: paid", async ({ page }) => {
    await page.goto("/orders/0147");
    await expect(page.getByRole("heading", { name: "Order 0147" })).toBeVisible();
    await expect(page.getByText("8 kg, 22,300 ៛")).toBeVisible();
    await expect(chips(page, "Paid")).toHaveCount(3);
    await expect(step(page, "Paid")).toContainText(/\d+ \w+, 11:4\d, by KHQR/);
    await expect(step(page, "Ready for pickup").getByRole("img", { name: "Not yet" })).toBeVisible();
    await expect(step(page, "Collected")).toContainText("Show your code at pickup");
    await expect(page.getByText("Morning glory, 2 kg")).toBeVisible();
    await expect(page.getByRole("link", { name: "Show pickup code" })).toHaveCount(0);
    await expect(button(page, /cancel/i)).toHaveCount(0);
  });

  test("BUYER-6: past, one sale collected and one not collected", async ({ page }) => {
    await setParts(page, "past", ["collected", "not_collected"]);
    await page.goto("/orders/0147");
    await expect(chips(page, "Not collected")).toHaveCount(1);
    await expect(chips(page, "Collected")).toHaveCount(1);
    await expect(step(page, "Collected")).toContainText("1 of 2 sales collected");
    await expect(page.getByRole("link", { name: "Show pickup code" })).toHaveCount(0);
  });

  test("V4-8: the first sale is collected, and the other one has not arrived", async ({ page }) => {
    await setParts(page, "paid", ["collected", "paid"]);
    await page.goto("/orders/0147");
    await expect(step(page, "Ready for pickup")).toContainText("1 of 2 sales ready");
    await expect(step(page, "Collected")).toContainText("1 of 2 sales collected");
    await expect(page.getByRole("link", { name: "Show pickup code" })).toHaveCount(0);
  });

  test("BUYER-6: past, nothing collected", async ({ page }) => {
    await setParts(page, "past", ["not_collected", "not_collected"]);
    await page.goto("/orders/0147");
    await expect(chips(page, "Not collected")).toHaveCount(2);
    await expect(step(page, "Collected")).toContainText("Not collected");
  });

  test("BUYER-6: the map opens in a new window, and there is no link without an address for it", async ({ page }) => {
    await page.context().route("https://maps.app.goo.gl/**", (route) => route.fulfill({ body: "map" }));
    await page.goto("/orders/0147");
    const popup = page.waitForEvent("popup");
    await button(page, "Open in maps").click();
    await expect(await popup).toHaveURL(/^https:\/\/maps\.app\.goo\.gl\//);
    await expect(page).toHaveURL(/\/orders\/0147$/);

    await page.route("**/api/v1/buyer/orders/0147", async (route) => {
      const response = await route.fetch();
      const order = (await response.json()) as BuyerOrder;
      order.dropoffPoint.mapUrl = null;
      await route.fulfill({ response, json: order });
    });
    await page.reload();
    await expect(page.getByText("Phnom Penh", { exact: true })).toBeVisible();
    await expect(button(page, "Open in maps")).toHaveCount(0);
  });
});

test.describe("in Telegram", () => {
  test.use({ scenario: "day1-closed", telegram: `${telegramApp("ios")} window.Telegram.WebApp.openLink = (url) => { window.opened = url; };` });

  test("BUYER-6: Telegram opens the map outside the mini app", async ({ page }) => {
    await page.goto("/orders/0147");
    await button(page, "Open in maps").click();
    expect(await page.evaluate(() => (window as unknown as { opened: string }).opened)).toMatch(/^https:\/\/maps\.app\.goo\.gl\//);
  });
});

test.describe("not ready", () => {
  test.use({ scenario: "day1-closed" });

  test("has no pickup code yet", async ({ page }) => {
    await page.goto("/orders/0147");
    await expect(page.getByRole("heading", { name: "Order 0147" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Show pickup code" })).toHaveCount(0);
  });
});
