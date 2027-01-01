// Asking what printing costs, against a pretend print shop, so no file leaves the computer.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { join, type Built } from "../src/engine/engine.ts";
import { toStl } from "../src/engine/files.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { priceOf, tellMaker } from "../src/server/price.ts";
import { diceBox } from "./models.ts";

const received: { file_name: string; quote_id?: string }[] = [];
let broken = false, url = "", box: Built;

// Each upload adds one part to the quote, as the real shop does: $2 a part.
const shop = createServer((request, response) => {
  let body = "";
  request.on("data", (part) => (body += part));
  request.on("end", () => {
    if (request.method !== "POST") return void response.writeHead(405).end();
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return void response.writeHead(202).end();
    let result: unknown = { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "shop", version: "1" } };
    if (method === "tools/call") {
      received.push(params.arguments);
      const parts = received.map(() => ({ price_usd: 2 }));
      result = broken ? { content: [{ type: "text", text: "closed" }], isError: true } : { content: [], structuredContent: { quote_id: "q1", parts, set_price_usd: parts.length * 2, volume_pricing: [{ lead_time: "1-3 days" }] } };
    } else if (method !== "initialize") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "no" } }));
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
});

beforeAll(async () => {
  box = (await nodeEngine()).build(diceBox);
  await new Promise<void>((ready) => shop.listen(0, "127.0.0.1", ready));
  url = `http://127.0.0.1:${(shop.address() as AddressInfo).port}/mcp`;
}, 60_000);
afterAll(() => void shop.close());

test("each printed piece is priced once, by number and never by name", async () => {
  const price = await priceOf("box:1", box, url);
  expect(price).toMatchObject({ usd: box.pieces.length * 2, days: "1-3 days" });
  expect(price.pieces).toHaveLength(box.pieces.length);
  expect(received.map((sent) => sent.file_name)).toEqual(box.pieces.map((_, i) => `part-${i + 1}.stl`));
  expect(received.slice(1).every((sent) => sent.quote_id === "q1")).toBe(true);
  const before = received.length;
  expect(await priceOf("box:1", box, url)).toEqual(price);
  expect(received).toHaveLength(before);
});

test("supports are priced too, since the download has them", async () => {
  const piece = box.pieces[0]!, held = { ...piece, extra: { print: piece.print, volume: 1 } as NonNullable<typeof piece.extra> };
  received.length = 0; // The pretend shop counts parts from its first upload.
  await priceOf("held:1", { ...box, pieces: [held] }, url);
  const sent = Buffer.from((received[0] as unknown as { file_content: string }).file_content, "base64");
  expect(sent.length).toBe(toStl([join([piece.print, piece.print])]).length);
});

test("a model that can't be printed is never sent", async () => {
  const before = received.length;
  await expect(priceOf("bad:1", { ...box, result: "fail" }, url)).rejects.toThrow("can't be printed");
  expect(received).toHaveLength(before);
});

test("a shop that fails gives words a person can act on", async () => {
  broken = true;
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(priceOf("box:2", box, url)).rejects.toThrow("Try again in a minute");
  quiet.mockRestore();
  broken = false;
});

test("without a form, answers stay where the app runs", async () => {
  expect(await tellMaker(7, 9.5, "")).toBe(false);
});

test("with a form, only the number and the price are sent", async () => {
  const sent = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
  expect(await tellMaker(7, 9.5, "https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.1=SCORE&entry.2=PRICE")).toBe(true);
  const [to, options] = sent.mock.calls[0]!;
  expect(String(to)).toBe("https://docs.google.com/forms/d/e/abc/formResponse");
  expect(String(options!.body)).toBe("entry.1=7&entry.2=9.50");
  sent.mockRestore();
});
