import type { Page } from "@playwright/test";
import { button, expect, payOrder, telegramApp, test } from "./fixtures";

// V4-7

const control = (page: Page, name: string, data: object) => page.context().request.post(`/__mock/${name}`, { data });
const PAID = /\/orders\/0147\?paid=1$/;

test.use({ scenario: "paying" });

test("shows the amount and the time left, and opens the payment page outside the app", async ({ page }) => {
  await page.goto("/orders/0147/pay");
  await expect(page.getByRole("heading", { name: "22,300 ៛" })).toBeVisible();
  await expect(page.getByText("0147, 8 kg")).toBeVisible();
  await expect(page.getByRole("timer")).toHaveText(/^[89]:\d\d$/);
  await expect(page.getByText("We keep your goods for 10 minutes.")).toBeVisible();
  const popup = page.waitForEvent("popup");
  await button(page, "Show the KHQR code").click();
  await expect(await popup).toHaveURL(/\/__mock\/checkout\/0147$/);
  await expect(page).toHaveURL(/\/orders\/0147\/pay$/);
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
  test("the payment page opens outside the mini app, with its whole address", async ({ page }) => {
    await page.goto("/orders/0147/pay");
    await button(page, "Show the KHQR code").click();
    expect(await page.evaluate(() => (window as unknown as { opened: string }).opened)).toMatch(/^http:\/\/[^/]+\/__mock\/checkout\/0147$/);
  });
});
