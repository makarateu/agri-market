import { newKey, type PickupSummary } from "@agri/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Scenario } from "../fixtures";
import { getSession } from "../sessions";
import { findDelivery, findOrder, move, partsOfSale, type State } from "../state";
import { as, control, outcome, request } from "../testing";

// Scanning, handing over and the summary (SRS 8.5 and 8.6) through the real API client.

// One session for this file, because the tests also look at the state: the handovers and the bot messages.
const COOKIE = "pickup";
beforeEach(() => {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => request(url, init, COOKIE));
  return () => vi.unstubAllGlobals();
});
async function start(scenario: Scenario): Promise<State> {
  await control("reset", { scenario }, COOKIE);
  return getSession(COOKIE).state;
}

/** Makes goods arrive with only the rules in state.ts, so these tests do not need MOCK-4. */
function goodsArrive(state: State, saleNumber: string, pointId: string) {
  const delivery = findDelivery(state, saleNumber, pointId);
  for (const step of ["packing", "on_the_way", "arrived", "ready_for_pickup"] as const) move("delivery", delivery, step);
  for (const { part } of partsOfSale(state, saleNumber, pointId)) {
    move("part", part, "ready_for_pickup");
    part.readyAt = state.clock.now();
  }
}

const SS = "sen_sok";
const PP = "phnom_penh";
const { staff: sophea } = as("dropoff-sen-sok");
const { staff: chenda } = as("dropoff-both");
const { buyer: dara } = as("dara");
const FIRST = "op_0147_0032";
const SECOND = "op_0147_0031";
const BOTH = [SECOND, FIRST];

const handOver = (partIds: string[] = [FIRST], key = newKey(), staff = sophea) => staff.handover(SS, "0147", { partIds }, key);
const failure = (status: number, code: string, details?: unknown) => expect.objectContaining({ status, code, details });
const handoversOf = (state: State, order = "0147") => state.handovers.filter(({ orderNumber }) => orderNumber === order);
const sales = (parts: { saleNumber: string }[]) => parts.map(({ saleNumber }) => saleNumber);

// The number can also be typed, and then the results are the same (STAFF-18).
describe.each([
  ["scan", (pointId: string, order: string) => chenda.scan(pointId, { token: `mock-pickup-${order}` })],
  ["typed number", (pointId: string, order: string) => chenda.getHandover(pointId, order)],
])("results of a %s", (name, open) => {
  it("ready to hand over, with the parts for later apart, and no money", async () => {
    await start("day2");
    const handover = await open(SS, "0147");
    expect(handover).toMatchObject({
      orderNumber: "0147",
      buyerName: "Dara",
      paidAt: expect.stringMatching(/T04:40:00/),
      packs: 3,
      parts: [{ id: FIRST, status: "ready_for_pickup", packs: 3 }],
      laterParts: [{ id: SECOND, status: "paid", packs: 5 }],
    });
    expect(JSON.stringify(handover)).not.toMatch(/amount/i);
  });

  it("an order that is not paid does not exist", async () => {
    await start("paying");
    const code = name === "scan" ? "CODE_NOT_FOUND" : "NOT_FOUND";
    await expect(open(SS, "0147")).rejects.toEqual(failure(404, code));
    // Not even at another point.
    await expect(open(PP, "0147")).rejects.toEqual(failure(404, code));
  });

  it("WRONG_POINT, with only the name of the right point", async () => {
    await start("day2");
    const details = { point: { id: SS, name: "Sen Sok" } };
    await expect(open(PP, "0147")).rejects.toEqual(failure(409, "WRONG_POINT", details));
    // Also when it is collected there. The status of the order is a detail too.
    await expect(open(PP, "0091")).rejects.toEqual(failure(409, "WRONG_POINT", details));
  });

  it("NOT_READY when nothing has arrived yet", async () => {
    await start("day1-closed");
    await expect(open(SS, "0147")).rejects.toEqual(failure(409, "NOT_READY"));
  });

  it("NOT_READY with the earlier handover, when one part is collected and the other has not arrived", async () => {
    await start("day2");
    const earlier = await handOver();
    await expect(open(SS, "0147")).rejects.toEqual(failure(409, "NOT_READY", { earlier }));
  });

  it("ALREADY_COLLECTED, with the time, the name and the packs", async () => {
    await start("day2");
    // 12:17 in Cambodia.
    const details = { orderNumber: "0091", packs: 3, collectedAt: expect.stringMatching(/T05:17:00/), collectedBy: "Sophea", buyerName: "Sokun" };
    await expect(open(SS, "0091")).rejects.toEqual(failure(409, "ALREADY_COLLECTED", details));
  });

  it("ALREADY_COLLECTED has the last handover, when there were two", async () => {
    const state = await start("day2");
    await handOver();
    goodsArrive(state, "SO-0031", SS);
    const last = await handOver([SECOND], newKey(), chenda);
    handoversOf(state)[0].at -= 60_000;
    await expect(open(SS, "0147")).rejects.toEqual(failure(409, "ALREADY_COLLECTED", { ...last, buyerName: "Dara" }));
    expect(last).toMatchObject({ packs: 5, collectedBy: "Chenda" });
  });

  it("PICKUP_FINISHED when nobody collected it", async () => {
    await start("day2");
    await expect(open(SS, "0012")).rejects.toEqual(failure(409, "PICKUP_FINISHED"));
  });

  it("PICKUP_FINISHED when only one part was collected", async () => {
    const state = await start("day2");
    await handOver();
    goodsArrive(state, "SO-0031", SS);
    move("part", findOrder(state, "0147").parts[0], "not_collected");
    await expect(open(SS, "0147")).rejects.toEqual(failure(409, "PICKUP_FINISHED"));
  });
});

it("an unknown code or number is not found", async () => {
  await start("day2");
  await expect(sophea.scan(SS, { token: "0147" })).rejects.toEqual(failure(404, "CODE_NOT_FOUND"));
  await expect(sophea.getHandover(SS, "9999")).rejects.toEqual(failure(404, "NOT_FOUND"));
  await expect(sophea.scan(SS, { token: "" })).rejects.toEqual(failure(400, "INVALID_INPUT", { fields: ["token"] }));
});

describe("handing over", () => {
  it("in two steps with one payment, when the sales arrive at different times", async () => {
    const state = await start("day2");
    const messages = state.messages.length;
    const first = await handOver();
    expect(first).toEqual({ orderNumber: "0147", packs: 3, collectedAt: expect.any(String), collectedBy: "Sophea" });
    expect(await dara.getOrder("0147")).toMatchObject({
      status: "paid",
      readyKg: 0,
      parts: [{ status: "paid", collectedAt: null }, { status: "collected", collectedAt: first.collectedAt }],
    });

    goodsArrive(state, "SO-0031", SS);
    expect(await sophea.scan(SS, { token: "mock-pickup-0147" })).toMatchObject({ packs: 5, laterParts: [] });
    expect(await handOver([SECOND])).toMatchObject({ packs: 5 });
    expect((await dara.getOrder("0147")).status).toBe("collected");
    expect(handoversOf(state).map(({ packs }) => packs)).toEqual([3, 5]);
    // No message at the handover.
    expect(state.messages).toHaveLength(messages);
  });

  it("once for everything that is ready", async () => {
    const state = await start("day2-pickup");
    expect(await handOver(BOTH)).toMatchObject({ packs: 8 });
    expect(handoversOf(state)).toHaveLength(1);
    expect((await dara.getOrder("0147")).status).toBe("collected");
    const { orders } = await sophea.getPickupList("SO-0031", SS);
    expect(orders.find(({ orderNumber }) => orderNumber === "0147")).toMatchObject({ status: "collected", collectedAt: expect.any(String) });
  });
});

describe("PARTS_CHANGED, with what to hand over now", () => {
  it("because more goods arrived while staff looked at the screen", async () => {
    const state = await start("day2");
    goodsArrive(state, "SO-0031", SS);
    const error = await handOver().catch((one) => one);
    expect(error).toMatchObject({ status: 409, code: "PARTS_CHANGED", details: await sophea.getHandover(SS, "0147") });
    expect(error.details).toMatchObject({ packs: 8 });
    expect(handoversOf(state)).toEqual([]);
    expect(await outcome(handOver(BOTH))).toBe("ok");
  });

  it("because one part has not arrived, or is of another order", async () => {
    const state = await start("day2");
    expect(await outcome(handOver(BOTH))).toBe("409 PARTS_CHANGED");
    expect(await outcome(handOver([SECOND]))).toBe("409 PARTS_CHANGED");
    expect(await outcome(handOver([FIRST, "op_0091_0032"]))).toBe("409 PARTS_CHANGED");
    expect(handoversOf(state)).toEqual([]);
  });
});

describe("two phones and the same order", () => {
  it("the second one hears who handed over, and when", async () => {
    const state = await start("day2-pickup");
    const results = await Promise.allSettled([handOver(BOTH, newKey(), sophea), handOver(BOTH, newKey(), chenda)]);
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    await expect(handOver(BOTH)).rejects.toMatchObject({ code: "ALREADY_COLLECTED", details: { packs: 8, collectedBy: "Sophea", buyerName: "Dara" } });
    expect(handoversOf(state)).toHaveLength(1);
  });

  it("also when another part is still to come, or has arrived since", async () => {
    const state = await start("day2");
    await handOver();
    expect(await outcome(handOver())).toBe("409 ALREADY_COLLECTED");
    goodsArrive(state, "SO-0031", SS);
    expect(await outcome(handOver())).toBe("409 ALREADY_COLLECTED");
    expect(await outcome(handOver(BOTH))).toBe("409 ALREADY_COLLECTED");
  });
});

describe("the same key", () => {
  it("records one handover and gives the same answer", async () => {
    const state = await start("day2");
    // Sent twice at the same time, as after a lost connection.
    const [first, second] = await Promise.all([handOver([FIRST], "k"), handOver([FIRST], "k")]);
    expect(second).toEqual(first);
    expect(await handOver([FIRST], "k", chenda)).toEqual(first);
    expect(handoversOf(state)).toHaveLength(1);
  });

  it("is only for one order, and works after a refusal", async () => {
    const state = await start("day2");
    expect(await outcome(handOver(BOTH, "k"))).toBe("409 PARTS_CHANGED");
    expect(await outcome(handOver([FIRST], "k"))).toBe("ok");
    const [{ orderNumber }] = (await sophea.getPickupList("SO-0032", SS)).orders.filter(({ status }) => status === "ready_for_pickup");
    const other = await sophea.handover(SS, orderNumber, { partIds: [`op_${orderNumber}_0032`] }, "k");
    expect(other.orderNumber).toBe(orderNumber);
    expect(handoversOf(state, orderNumber)).toHaveLength(1);
  });
});

describe("a handover is refused", () => {
  it.each([[[]], [[FIRST, FIRST]], [FIRST], [undefined]])("when the parts are not a list of different ones: %j", async (partIds) => {
    const state = await start("day2");
    const wrong = sophea.handover(SS, "0147", { partIds: partIds as string[] }, newKey());
    await expect(wrong).rejects.toEqual(failure(400, "INVALID_INPUT", { fields: ["partIds"] }));
    expect(handoversOf(state)).toEqual([]);
  });

  it("without a key", async () => {
    await start("day2");
    const answer = await request(
      `/api/v1/staff/points/${SS}/orders/0147/handover`,
      { method: "POST", headers: { Authorization: "Bearer dropoff-sen-sok" }, body: "{}" },
      COOKIE,
    );
    expect([answer.status, (await answer.json()).details]).toEqual([400, { fields: ["Idempotency-Key"] }]);
  });

  it("after pickup has finished, at another point, or for an unknown order", async () => {
    await start("day2");
    const input = { partIds: ["op_0012_0027"] };
    await expect(sophea.handover(SS, "0012", input, newKey())).rejects.toEqual(failure(409, "PICKUP_FINISHED"));
    const wrong = failure(409, "WRONG_POINT", { point: { id: SS, name: "Sen Sok" } });
    await expect(chenda.handover(PP, "0147", input, newKey())).rejects.toEqual(wrong);
    await expect(sophea.handover(SS, "9999", input, newKey())).rejects.toEqual(failure(404, "NOT_FOUND"));
    // Someone who does not work at the point gets 403, before anything about the order.
    await expect(sophea.handover(PP, "9999", input, newKey())).rejects.toMatchObject({ status: 403, code: "WRONG_POINT" });
  });
});

describe("the summary", () => {
  const packsLeft = ({ ordersLeft }: PickupSummary) => ordersLeft.reduce((total, { packs }) => total + packs, 0);
  const summaries = () => Promise.all(["SO-0031", "SO-0032"].map((sale) => sophea.getPickupSummary(sale, SS)));

  it("splits one handover of two sales between them", async () => {
    await start("day2-pickup");
    const before = await summaries();
    await handOver(BOTH);
    const after = await summaries();
    const difference = after.map((one, index) => [one.ordersCollected - before[index].ordersCollected, packsLeft(before[index]) - packsLeft(one)]);
    expect(difference).toEqual([[1, 5], [1, 3]]);
  });

  it("adds up when everything is collected", async () => {
    await start("day2-pickup");
    for (const { orderNumber } of (await sophea.getPickupSummary("SO-0031", SS)).ordersLeft) {
      const { parts } = await sophea.getHandover(SS, orderNumber);
      expect(sales(parts)).toContain("SO-0031");
      await sophea.handover(SS, orderNumber, { partIds: parts.map(({ id }) => id) }, newKey());
    }
    expect(await sophea.getPickupSummary("SO-0031", SS)).toEqual({ ordersCollected: 29, ordersLeft: [] });
  });
});

it("the pickup list and the summary are only there while the goods are ready", async () => {
  await start("day2");
  const calls = [sophea.getPickupList, sophea.getPickupSummary];
  for (const call of calls) {
    await expect(call("SO-0031", SS)).rejects.toEqual(failure(409, "INVALID_STATUS", { status: "waiting_goods" }));
    await expect(call("SO-0030", SS)).rejects.toMatchObject({ status: 409, code: "INVALID_STATUS" });
    expect(await outcome(call("SO-9999", SS))).toBe("404 NOT_FOUND");
  }
  await start("day1");
  for (const call of calls) await expect(call("SO-0031", SS)).rejects.toEqual(failure(409, "INVALID_STATUS", { status: "open" }));
});
