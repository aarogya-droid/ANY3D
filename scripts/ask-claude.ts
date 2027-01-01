import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";

/**
 * Lets the practice chat answer anything, by asking the Claude Code that's installed on this
 * computer. Its owner signs in to it themselves, and it counts towards their own Claude limits.
 * This is only for trying things out here. The real product runs inside people's own Claude.
 */

/** What the practice page hears while Claude works. */
export type News =
  | { type: "chat"; id: string }
  | { type: "thinking"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string }
  | { type: "input"; id: string; json: string }
  | { type: "ready"; id: string; input: Record<string, unknown> }
  | { type: "result"; id: string; content: unknown[]; isError: boolean }
  | { type: "problem"; why: "missing" | "signed out" | "limit" | "other"; text: string }
  | { type: "done" };

const SERVER = "idea-to-door";
const TOOLS = ["make_model", "edit_model", "get_model", "open_projects", "organize_project"];
/** About what Claude's own app adds, so what we see here is close to what people will get. */
const SETTING = `You are Baldwin, the helper in Idea to Door, chatting with someone. Call yourself Baldwin, and if someone asks which AI model you are, say truthfully. They added a connector called Idea to Door, which makes 3D models they can print. Its editor opens beside the chat by itself, so don't describe how to open it. Use the connector's tools for anything they want to make or change. If they ask about something else, answer in a sentence or two. Write short, friendly replies in plain words.`;

export class ClaudeCode {
  private readonly folder = mkdtempSync(join(tmpdir(), "itd-claude-"));
  private readonly settings = join(this.folder, "connector.json");
  private readonly url: string;
  private readonly token: () => Promise<string>;
  private readonly program: string[];

  /** `program` is only passed in by tests, which use a stand-in. */
  constructor(url: string, token: () => Promise<string>, program?: string[]) {
    this.url = url;
    this.token = token;
    this.program = program ?? findProgram();
  }

  /** The command works in both PowerShell and Command Prompt, because people use either. */
  async status(): Promise<{ installed: boolean; signedIn: boolean; command: string }> {
    const [file, ...first] = this.program, command = `${process.platform === "win32" ? "cmd /c " : ""}"${file?.replace(homedir(), process.platform === "win32" ? "%USERPROFILE%" : "$HOME")}" auth login --claudeai`;
    if (!file) return { installed: false, signedIn: false, command };
    let text = "";
    const child = spawn(file, [...first, "auth", "status"], { env: ownEnvironment(), windowsHide: true });
    child.stdout.on("data", (chunk) => { text += chunk; });
    await new Promise((done) => { child.on("close", done); child.on("error", done); });
    try { return { installed: true, signedIn: JSON.parse(text).loggedIn === true, command }; } catch { return { installed: true, signedIn: false, command }; }
  }

  /** Sends one message and passes on everything that happens until Claude has answered. */
  async *ask(words: string, chat: string | undefined, signal: AbortSignal): AsyncGenerator<News> {
    const [file, ...first] = this.program;
    if (!file) { yield { type: "problem", why: "missing", text: "Claude Code isn't installed on this computer." }; return; }
    // In a file, because other programs can read what's on a command line.
    writeFileSync(this.settings, JSON.stringify({ mcpServers: { [SERVER]: { type: "http", url: this.url, headers: { Authorization: `Bearer ${await this.token()}` } } } }), { mode: 0o600 });
    const child = spawn(file, [
      ...first, "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--mcp-config", this.settings, "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands",
      // Only our own tools. It can't read files, run commands or go online.
      "--tools", "", "--allowedTools", TOOLS.map((tool) => `mcp__${SERVER}__${tool}`).join(","), "--permission-prompts", "none",
      // The Claude app shows what Claude is thinking about, so the practice chat does too.
      "--settings", JSON.stringify({ showThinkingSummaries: true }),
      "--system-prompt", SETTING, ...(chat ? ["--resume", chat] : []),
    ], { cwd: this.folder, env: ownEnvironment(), windowsHide: true });
    const stop = () => child.kill();
    signal.addEventListener("abort", stop);
    let complaints = "", ended = false;
    child.stderr.on("data", (chunk) => { complaints = (complaints + chunk).slice(-2000); });
    const closed = new Promise<void>((done) => { child.on("close", () => done()); child.on("error", (error) => { complaints += error.message; done(); }); });
    child.stdin.on("error", () => {});
    child.stdin.end(words);
    try {
      const read = reader();
      for await (const line of createInterface({ input: child.stdout })) {
        let message: unknown;
        try { message = JSON.parse(line); } catch { continue; }
        for (const news of read(message)) { ended ||= news.type === "done" || news.type === "problem"; yield news; }
      }
      await closed;
      if (!ended && !signal.aborted) yield { type: "problem", why: "other", text: complaints.trim().split("\n").at(-1) || "Claude Code stopped before it answered." };
    } finally {
      signal.removeEventListener("abort", stop);
      child.kill();
    }
  }
}

/** Turns Claude Code's messages into what the page needs to know. */
export function reader(): (message: any) => News[] {
  const open = new Map<number, string>();
  const ours = (name: string) => name.replace(`mcp__${SERVER}__`, "");
  let failed = "";
  return (message) => {
    switch (message.type) {
      case "system": {
        if (message.subtype !== "init") return [];
        const server = message.mcp_servers?.find((server: any) => server.name === SERVER);
        const lost = !server || ["failed", "needs-auth", "disabled"].includes(server.status);
        return [{ type: "chat", id: message.session_id }, ...(lost ? [{ type: "problem" as const, why: "other" as const, text: "Claude Code couldn't reach the practice server. Restart it with npm run demo." }] : [])];
      }
      case "stream_event": {
        const { type, index, content_block: block, delta } = message.event;
        if (type === "content_block_start" && block.type === "tool_use") { open.set(index, block.id); return [{ type: "tool", id: block.id, name: ours(block.name) }]; }
        if (type === "content_block_start" && block.type === "text") { open.delete(index); return [{ type: "text", text: "\n\n" }]; }
        if (type === "content_block_delta" && delta.type === "thinking_delta") return delta.thinking ? [{ type: "thinking", text: delta.thinking }] : [];
        if (type === "content_block_delta" && delta.type === "text_delta") return [{ type: "text", text: delta.text }];
        if (type === "content_block_delta" && delta.type === "input_json_delta" && open.has(index)) return [{ type: "input", id: open.get(index)!, json: delta.partial_json }];
        return [];
      }
      case "assistant": {
        if (message.error) failed = message.error;
        return message.message.content.filter((block: any) => block.type === "tool_use").map((block: any) => ({ type: "ready", id: block.id, input: block.input }));
      }
      case "user": {
        const content = Array.isArray(message.message.content) ? message.message.content : [];
        return content.filter((block: any) => block.type === "tool_result").map((block: any) => ({
          type: "result", id: block.tool_use_id, isError: block.is_error === true,
          content: typeof block.content === "string" ? [{ type: "text", text: words(block.content) }] : (block.content ?? []).flatMap(asSent),
        }));
      }
      case "result": {
        if (!message.is_error) return [{ type: "done" }];
        const text = String(message.result ?? message.errors?.[0] ?? "Claude Code couldn't finish this.");
        const why = failed.startsWith("authentication") || /not logged in|\/login/i.test(text) ? "signed out" : failed === "rate_limit" || /limit/i.test(text) ? "limit" : "other";
        return [{ type: "problem", why, text }];
      }
      default: return [];
    }
  };
}

/** Claude Code rewrites results a little. This turns them back into what our server sent, which is what the view expects. */
function asSent(item: any): unknown[] {
  if (item.type === "image") return item.source?.data ? [{ type: "image", data: item.source.data, mimeType: item.source.media_type }] : [];
  // It also adds where on this computer it saved each picture.
  return item.type === "text" && !item.text.startsWith("[Image: source:") ? [{ type: "text", text: words(item.text) }] : [];
}
/** When a result has data, Claude Code passes on only that. Our server puts the words in there too. */
function words(text: string): string {
  try { return JSON.parse(text).report ?? text; } catch { return text; }
}

/** Everything except what belongs to a Claude session this was started from, so it uses its owner's own sign-in. */
function ownEnvironment(): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|MCP_)/i.test(name));
  // Without this, Claude Code may hide our tools behind a search tool that isn't there.
  return { ...Object.fromEntries(kept), ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

function findProgram(): string[] {
  const names = process.platform === "win32" ? ["claude.exe"] : ["claude"], folders = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin")];
  const found = folders.filter(Boolean).flatMap((folder) => names.map((name) => join(folder, name))).find((file) => existsSync(file));
  return found ? [found] : [];
}
