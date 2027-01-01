import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../tests/connect.ts";
import { ClaudeCode } from "./ask-claude.ts";
import { startLocal } from "./local-server.ts";

/**
 * Asks the Claude Code on this computer for the ideas in tests/prompts.json and saves what comes out in
 * out/ideas: npm run ideas. For only some of them: npm run ideas -- cup-holder lantern.
 * It counts towards its owner's Claude limit, so ask them first. Passing the checks only means that it
 * prints. Look at every picture and ask yourself whether the thing would work.
 */
const OUT = "out/ideas";
const wanted = process.argv.slice(2), all = JSON.parse(readFileSync("tests/prompts.json", "utf8")) as { name: string; words: string }[];
const unknown = wanted.filter((name) => !all.some((idea) => idea.name === name));
if (unknown.length) throw new Error(`There's no idea called ${unknown.join(", ")}. There is: ${all.map((idea) => idea.name).join(", ")}`);

mkdirSync(OUT, { recursive: true });
const server = await startLocal(mkdtempSync(join(tmpdir(), "itd-"))), { token } = await connect(server.origin);
const claude = new ClaudeCode(`${server.origin}/mcp`, async () => token, process.env.STAND_IN ? [process.execPath, process.env.STAND_IN] : undefined);

/** Returns why there's no point in trying the next one, if there isn't. */
async function tryIdea({ name, words }: { name: string; words: string }): Promise<string | undefined> {
  const started = Date.now(), changes: { input?: unknown; result?: string }[] = [];
  let answer = "", verdict = "no model", stop: string | undefined;
  for await (const news of claude.ask(words, undefined, new AbortController().signal)) {
    if (news.type === "text") answer += news.text;
    if (news.type === "ready") changes.push({ input: news.input });
    if (news.type === "problem") { verdict = news.text; if (news.why !== "other") stop = news.text; }
    if (news.type !== "result") continue;
    const items = news.content as { type: string; text?: string; data?: string }[], result = items.map((item) => item.text ?? "").join("\n").trim();
    changes.push({ result });
    verdict = /The critic says: (.*)/.exec(result)?.[1] ?? verdict;
    // The newest picture stays, so it shows what the person would have got.
    for (const { data } of items) if (data) writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  }
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify({ words, verdict, answer: answer.trim(), changes }, null, 2));
  console.log(`${name}: ${verdict} (${Math.round((Date.now() - started) / 1000)} seconds)`);
  return stop;
}

try {
  for (const idea of all.filter(({ name }) => !wanted.length || wanted.includes(name))) {
    const stop = await tryIdea(idea);
    if (stop) { console.log(`Stopped here: ${stop}`); break; }
  }
  console.log(`The pictures and answers are in ${OUT}.`);
} finally {
  await server.stop();
}
