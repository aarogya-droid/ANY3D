// What printing would cost, and the one question we ask about it. Nothing can be ordered.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { join, type Built } from "../engine/engine.ts";
import { toBase64, toStl } from "../engine/files.ts";
import { ModelError } from "../engine/sandbox.ts";
import type { Price } from "../view/shown.ts";

/** Slant 3D's public price service. It needs no account. */
const SHOP = "https://www.slant3d.com/mcp";
const MOST_PIECES = 12;

/** A version never changes, so its price is only asked for once while we run. */
const quoted = new Map<string, Price>();

export async function priceOf(key: string, built: Built, shop = SHOP): Promise<Price> {
  const found = quoted.get(key);
  if (found) return found;
  if (built.result === "fail") throw new ModelError("This model can't be printed yet, so it has no price. The print check says why.");
  if (built.pieces.length > MOST_PIECES) throw new ModelError(`This has ${built.pieces.length} separate pieces. A price works for up to ${MOST_PIECES}.`);
  const client = new Client({ name: "any3d", version: "0.4.1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(shop)));
    let quote: string | undefined, answer: any;
    for (const [i, piece] of built.pieces.entries()) {
      // Numbered, not named: the shop needs the shape, not what the person calls it.
      // With its supports, as the downloaded file has them, so the price is for what would be sent.
      const mesh = piece.extra ? join([piece.print, piece.extra.print]) : piece.print;
      const result = await client.callTool({ name: "quote_upload_part", arguments: { file_name: `part-${i + 1}.stl`, file_content: toBase64(toStl([mesh])), material: "PLA", ...(quote && { quote_id: quote }) } });
      answer = result.structuredContent;
      if (result.isError || typeof answer?.set_price_usd !== "number" || answer.parts?.length !== i + 1) throw new Error(`No price: ${JSON.stringify(result.content).slice(0, 300)}`);
      quote = answer.quote_id;
    }
    const price: Price = {
      usd: answer.set_price_usd,
      pieces: built.pieces.map((piece, i) => ({ name: piece.name === "main" ? "" : piece.name, usd: Number(answer.parts[i].price_usd) })),
      days: String(answer.volume_pricing?.[0]?.lead_time ?? ""),
    };
    quoted.set(key, price);
    if (quoted.size > 50) quoted.delete(quoted.keys().next().value!);
    return price;
  } catch (error) {
    console.error(error);
    throw new ModelError("The print shop didn't give a price just now. Try again in a minute.");
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Where the 1 to 10 answers go so the maker of this app can read them: the "pre-filled link" of a Google Form,
 * made with the words SCORE and PRICE typed in as the two answers. Empty means they stay where the app runs.
 */
export const FORM: string = "https://docs.google.com/forms/d/e/1FAIpQLScAY2cotGVRSnsx-39hRc8kiSSRxVw9_paChuwJT5D7DkS1KQ/viewform?usp=pp_url&entry.485623631=SCORE&entry.2089894940=PRICE";

/** Sends only the number and the price. Says whether it arrived. */
export async function tellMaker(score: number, usd: number, form = FORM): Promise<boolean> {
  if (!form) return false;
  try {
    const url = new URL(form), body = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      if (key.startsWith("entry.")) body.set(key, /score/i.test(value) ? String(score) : /price/i.test(value) ? usd.toFixed(2) : value);
    }
    url.pathname = url.pathname.replace(/viewform$/, "formResponse");
    url.search = "";
    return (await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(8000) })).ok;
  } catch (error) {
    console.error(error);
    return false;
  }
}
