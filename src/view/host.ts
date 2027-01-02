import { App, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/** The connection to Claude, shared by every screen. */
export const app = new App({ name: "any3d", version: "0.4.1" }, { availableDisplayModes: ["inline", "fullscreen"] });
export const host: { context: McpUiHostContext } = { context: {} };
export const isFull = () => host.context.displayMode === "fullscreen";
export const can = () => app.getHostCapabilities();

/** Runs one of our server's tools. Problems come back as messages that are fine to show. */
export async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(result.content.find((item) => item.type === "text")?.text ?? "That didn't work.");
  return result.structuredContent as T;
}

export const wordsOf = (error: unknown, otherwise: string): string => (error instanceof Error && error.message ? error.message : otherwise);

/**
 * Passes words on to Claude's chat. Claude's app either asks the person first or puts the words in its message
 * box, where they still have to be sent, and it doesn't say which. So never tell people it's sent: say IN_CHAT.
 */
export async function askClaude(text: string): Promise<boolean> {
  if (!can()?.message) return false;
  // People get plenty of time to answer when Claude asks them.
  const { isError } = await app.sendMessage({ role: "user", content: [{ type: "text", text }] }, { timeout: 600_000 }).catch(() => ({ isError: true }));
  return !isError;
}
export const IN_CHAT = "Press send there, or Allow if Claude asks you first.";

/** Random letters and digits, for something that needs a name only for a while. */
export const randomId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => (byte % 36).toString(36)).join("");

/** A note Claude can read with the person's next message. Each one replaces the last. */
export function tellClaude(text: string): void {
  if (can()?.updateModelContext) app.updateModelContext({ content: [{ type: "text", text }] }).catch(console.error);
}

export const device: Record<string, string | boolean> = {};

/** Notes which features this version of Claude has, so we know what works where. No personal details. */
export async function reportDevice(): Promise<void> {
  const has = can(), about = app.getHostVersion(), { context } = host;
  device.wasm ??= await WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => true, () => false);
  const report = {
    ...device, modes: (context.availableDisplayModes ?? []).join(" "), mode: context.displayMode ?? "", touch: !!context.deviceCapabilities?.touch,
    downloadFile: !!has?.downloadFile, openLinks: !!has?.openLinks, modelContext: !!has?.updateModelContext, message: !!has?.message, sampling: !!has?.sampling, width: innerWidth,
  };
  call("report_device", { host: `${about?.name ?? "unknown"} ${about?.version ?? ""}`.trim(), platform: context.platform ?? "unknown", report }).catch(console.error);
}

/** Moving between screens. main.ts fills these in. */
export const go = { project: (_id: string): void => {}, projects: (_starting?: boolean): void => {}, fresh: (_idea?: string): void => {}, full: async (_on: boolean): Promise<void> => {} };
