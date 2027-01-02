import type { Page } from "@playwright/test";
import { button, closeCheckout, expect, payOrder, telegramApp, test } from "./fixtures";

// V4-7

const control = (page: Page, name: string, data: object) => page.context().request.post(`/__mock/${name}`, { data });
const PAID = /\/orders\/0147\?paid=1$/;

test.use({ scenario: "paying" });

test("the payment page opens by itself on top of the app, with the amount and the time left below it", async ({ page }) => {
  await page.goto("/orders/0147/pay");
  await expect(page.getByRole("heading", { name: "22,300 ៛" })).toBeVisible();
  await expect(page.getByText("0147, 8 kg")).toBeVisible();
  await expect(page.getByRole("timer")).toHaveText(/^[89]:\d\d$/);
  await expect(page.getByText("We keep your goods for 10 minutes.")).toBeVisible();
  const sheet = page.getByRole("dialog", { name: "Pay by KHQR" });
  const frame = sheet.locator("iframe");
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("src", /\/__mock\/checkout\/0147\?lang=en$/);
  await expect(frame.contentFrame().getByText("0147").first()).toBeVisible();
  // The phone's back button closes only the sheet.
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/orders\/0147\/pay$/);
  await button(page, "Show the KHQR code").click();
  await closeCheckout(page);
  await expect(sheet).toHaveCount(0);
  // The payment page can ask to close too, and nobody else can.
  await button(page, "Show the KHQR code").click();
  await expect(frame).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: "CLOSE" }, "*"));
  await page.waitForTimeout(500);
  await expect(frame).toBeVisible();
  await frame.contentFrame().locator("body").evaluate(() => window.parent.postMessage({ type: "CLOSE" }, "*"));
  await expect(sheet).toHaveCount(0);
});

test.describe("in Khmer", () => {
  test.use({ language: "km" });
  test("the payment page is in Khmer too", async ({ page }) => {
    await page.goto("/orders/0147/pay");
    await expect(page.locator("iframe")).toHaveAttribute("src", /\?lang=km$/);
  });
});

test("a payment while the payment page is open goes on to the order", async ({ page }) => {
  await page.goto("/orders");
  await page.getByRole("link", { name: /Order 0147,/ }).click();
  await expect(page.locator("iframe")).toBeVisible();
  await payOrder(page);
  await expect(page).toHaveURL(PAID, { timeout: 6_000 });
  await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/orders$/);
});

test("a payment opens the order, and Back does not return here", async ({ page }) => {
  await page.goto("/orders");
  await page.getByRole("link", { name: /Order 0147,/ }).click();
  await expect(page.getByRole("timer")).toBeVisible();
  // Also after a reload in the middle.
  await page.reload();
  await expect(page.getByRole("timer")).toBeVisible();
  await payOrder(page);
  await expect(page).toHaveURL(PAID, { timeout: 6_000 });
  await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/orders$/);
});

test("time over: the server decides, and the buyer goes on", async ({ page }) => {
  await page.goto("/orders/0147/pay");
  await expect(page.getByRole("timer")).toBeVisible();
  await control(page, "expire", { orderNumber: "0147" });
  await expect(page.getByRole("heading", { name: "Payment time is over" })).toBeVisible({ timeout: 6_000 });
  await expect(button(page, "Show the KHQR code")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "See all sales" })).toHaveAttribute("href", "/sales");
  await page.getByRole("link", { name: "Back to basket" }).click();
  await expect(page).toHaveURL(/\/basket$/);
});

test("at 0:00 it only says that it is checking, until the payment of the last second arrives", async ({ page }) => {
  let isOver = true;
  await page.route("**/api/v1/buyer/orders/0147", async (route) => {
    const response = await route.fetch();
    const order = await response.json();
    // The clock has run out, and the server does not know yet.
    if (isOver) order.payment.expiresAt = order.placedAt;
    await route.fulfill({ response, json: order });
  });
  await page.goto("/orders/0147/pay");
  await expect(page.getByText("Checking your payment...")).toBeVisible();
  await expect(page.getByRole("timer")).toHaveCount(0);
  await expect(button(page, "Show the KHQR code")).toHaveCount(0);
  await page.waitForTimeout(4000);
  await expect(page.getByRole("heading", { name: "Payment time is over" })).toHaveCount(0);
  isOver = false;
  await payOrder(page);
  await expect(page).toHaveURL(PAID, { timeout: 6_000 });
});

test.describe("without a signal", () => {
  test.use({ expectedProblem: /ERR_INTERNET_DISCONNECTED|Failed to load resource/ });
  test("everything stays, because the buyer can still pay", async ({ page, context }) => {
    await page.goto("/orders/0147/pay");
    await expect(page.getByRole("timer")).toBeVisible();
    await context.setOffline(true);
    await page.waitForTimeout(5000);
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(button(page, "Show the KHQR code")).toBeEnabled();
    await context.setOffline(false);
    await payOrder(page);
    await expect(page).toHaveURL(PAID, { timeout: 10_000 });
  });
});

test.describe("an order that is paid already", () => {
  test.use({ scenario: "day2-pickup" });
  test("opens as an order", async ({ page }) => {
    await page.goto("/orders/0147/pay");
    await expect(page).toHaveURL(/\/orders\/0147$/);
    await expect(page.getByRole("heading", { name: "Order 0147" })).toBeVisible();
  });
});

test.describe("in Telegram", () => {
  test.use({ telegram: `${telegramApp("ios")} window.Telegram.WebApp.openLink = (url) => { window.opened = url; };` });
  test("the popup stays clear of Telegram's own buttons", async ({ page }) => {
    await page.goto("/orders/0147/pay");
    // As on an iPhone in full screen.
    await page.addStyleTag({ content: ":root { --tg-safe-area-inset-top: 54px; --tg-content-safe-area-inset-top: 46px; --tg-safe-area-inset-bottom: 34px; }" });
    const sheet = page.getByRole("dialog", { name: "Pay by KHQR" });
    const close = sheet.getByRole("button", { name: "Close", exact: true });
    await expect(page.locator("dialog[open]:not([data-opening])")).toBeVisible();
    expect((await close.boundingBox())!.y).toBeGreaterThanOrEqual(100);
    const box = (await sheet.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(844 - 34);
    await close.click();
    await expect(sheet).toHaveCount(0);
  });

  test("in Telegram Web, which is a page around the app, the payment page opens outside", async ({ page }) => {
    await page.goto("/__mock/checkout/0147");
    await page.evaluate(() => {
      document.body.innerHTML = '<iframe src="/orders/0147/pay" width="360" height="700"></iframe>';
    });
    const app = page.frameLocator("iframe");
    await app.getByRole("button", { name: "Show the KHQR code" }).click();
    await expect(app.getByRole("dialog")).toHaveCount(0);
    const opened = await app.locator("body").evaluate(() => (window as unknown as { opened: string }).opened);
    expect(opened).toMatch(/^http:\/\/[^/]+\/__mock\/checkout\/0147\?lang=en$/);
  });
});
