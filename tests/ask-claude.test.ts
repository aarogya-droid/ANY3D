import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { ClaudeCode, reader, type News } from "../scripts/ask-claude.ts";
import { closeJson } from "../scripts/fake-claude/text.ts";

/** A pretend Claude Code that repeats back how it was started. */
function standIn(code: string): ClaudeCode {
  const file = join(mkdtempSync(join(tmpdir(), "itd-test-")), "claude.mjs");
  writeFileSync(file, `import { readFileSync } from "node:fs"; const args = process.argv.slice(2), words = args[0] === "auth" ? "" : readFileSync(0, "utf8"), say = (m) => console.log(JSON.stringify(m)); ${code}`);
  return new ClaudeCode("http://127.0.0.1:1/mcp", async () => "secret-token", [process.execPath, file]);
}
async function ask(claude: ClaudeCode, words: string, chat?: string): Promise<News[]> {
  const heard: News[] = [];
  for await (const news of claude.ask(words, chat, new AbortController().signal)) heard.push(news);
  return heard;
}

test("Claude Code gets the words, only our tools, and nothing from the session it was started in", async () => {
  process.env.CLAUDE_CODE_TEST_SECRET = "x";
  const claude = standIn(`
    const { mcpServers } = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
    say({ type: "result", is_error: true, result: JSON.stringify({ words, args, inherited: Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC)/.test(name)), sent: mcpServers["idea-to-door"].headers.Authorization }) });`);
  const [news] = await ask(claude, "--version & a shelf \"for\" plants", "0a1b2c3d-0000-4000-8000-000000000000");
  const { words, args, inherited, sent } = JSON.parse((news as any).text);
  delete process.env.CLAUDE_CODE_TEST_SECRET;
  expect(words).toBe("--version & a shelf \"for\" plants");
  expect(inherited).toEqual(["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]);
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args[args.indexOf("--allowedTools") + 1].split(",")).toHaveLength(5);
  expect(JSON.parse(args[args.indexOf("--settings") + 1])).toEqual({ showThinkingSummaries: true });
  expect(args[args.indexOf("--resume") + 1]).toBe("0a1b2c3d-0000-4000-8000-000000000000");
  // The key only travels in a file. Other programs can read command lines.
  expect(sent).toBe("Bearer secret-token");
  expect(args.join(" ")).not.toContain("secret-token");
});

test("it can tell whether someone is signed in, and says when Claude Code stops early", async () => {
  expect(await standIn(`say({ loggedIn: true });`).status()).toMatchObject({ installed: true, signedIn: true });
  expect(await standIn(`say({ loggedIn: false }); process.exit(1);`).status()).toMatchObject({ installed: true, signedIn: false });
  expect(await ask(standIn(`console.error("boom"); process.exit(3);`), "hi")).toEqual([{ type: "problem", why: "other", text: "boom" }]);
});

test("Claude Code's messages become what the page shows", () => {
  const read = reader(), init = { type: "system", subtype: "init", session_id: "s1", mcp_servers: [{ name: "idea-to-door", status: "connected" }] };
  const event = (event: unknown) => read({ type: "stream_event", event });
  expect(read(init)).toEqual([{ type: "chat", id: "s1" }]);
  expect(event({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "mcp__idea-to-door__make_model" } })).toEqual([{ type: "tool", id: "t1", name: "make_model" }]);
  expect(event({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"name":' } })).toEqual([{ type: "input", id: "t1", json: '{"name":' }]);
  expect(read({ type: "assistant", message: { content: [{ type: "thinking" }, { type: "tool_use", id: "t1", name: "x", input: { name: "Shelf" } }] } })).toEqual([{ type: "ready", id: "t1", input: { name: "Shelf" } }]);
  expect(read({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "ok" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] }] } }))
    .toEqual([{ type: "result", id: "t1", isError: false, content: [{ type: "text", text: "ok" }, { type: "image", data: "AAAA", mimeType: "image/png" }] }]);
  // Thoughts come in pieces, and some of those are empty.
  expect(["", "The poles should lie flat."].flatMap((thinking) => event({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } }))).toEqual([{ type: "thinking", text: "The poles should lie flat." }]);
  // This is how the real one passes on a result that has data: the picture, where it was saved, then only the data.
  const report = "Shelf, model_id ab12, version 1. The critic says: it prints well as it is.";
  expect(read({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }, { type: "text", text: "[Image: source: C:\\somewhere.png]" }, { type: "text", text: JSON.stringify({ report, model_id: "ab12", version: 1 }) }] }] } }))
    .toEqual([{ type: "result", id: "t2", isError: false, content: [{ type: "image", data: "AAAA", mimeType: "image/png" }, { type: "text", text: report }] }]);
  expect(event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Here it is." } })).toEqual([{ type: "text", text: "Here it is." }]);
  expect(read({ type: "result", is_error: false, result: "Here it is." })).toEqual([{ type: "done" }]);

  // These two are what the installed Claude Code really says when nobody is signed in.
  const signedOut = reader();
  signedOut({ type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] } });
  expect(signedOut({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" })).toMatchObject([{ why: "signed out" }]);
  expect(reader()({ type: "result", is_error: true, result: "You've hit your limit · resets 3pm" })).toMatchObject([{ why: "limit" }]);
  expect(reader()({ ...init, mcp_servers: [{ name: "idea-to-door", status: "failed" }] })).toMatchObject([{ type: "chat" }, { type: "problem" }]);
});

test("a tool call can be read while it's still being written", () => {
  const whole = { name: "Shelf \"A\"", sliders: { width: { value: 5.5 } }, parts: [{ name: "a", code: "return box(1, 2, 3); // {[\n" }, { name: "b", code: "x\\y" }] }, text = JSON.stringify(whole);
  for (let end = 1; end < text.length; end++) {
    const read = closeJson(text.slice(0, end)) as typeof whole | undefined;
    if (!read) continue;
    if (read.name) expect(whole.name.startsWith(read.name)).toBe(true);
    if (read.parts?.length > 1) expect(read.parts[0]).toEqual(whole.parts[0]);
  }
  expect(closeJson(text)).toEqual(whole);
  const readable = Array.from({ length: text.length }, (_, i) => closeJson(text.slice(0, i + 1))).filter(Boolean).length;
  expect(readable / text.length).toBeGreaterThan(0.85);
});
