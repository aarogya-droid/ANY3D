import { createHash, randomBytes } from "node:crypto";

/**
 * Connects to our server the way Claude does: finds the sign-in pages, registers, opens the
 * Continue page, presses the button and swaps the code for a token. A token lasts an hour, and
 * `refresh` gets the next one for the same person.
 */
export async function connect(origin: string, options: { private?: boolean } = {}): Promise<{ token: string; page: string; refresh: () => Promise<string> }> {
  const callback = "http://localhost/callback";
  const json = async (url: string, init?: RequestInit) => {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`${url} answered ${response.status}: ${await response.text()}`);
    return response.json() as Promise<any>;
  };

  const denied = await fetch(`${origin}/mcp`, { method: "POST" });
  const resourceUrl = /resource_metadata="([^"]+)"/.exec(denied.headers.get("WWW-Authenticate") ?? "")?.[1];
  if (denied.status !== 401 || !resourceUrl) throw new Error(`Expected a 401 that points to the sign-in pages, got ${denied.status}`);
  const resource = await json(resourceUrl);
  const server = await json(`${resource.authorization_servers[0].replace(/\/$/, "")}/.well-known/oauth-authorization-server`);
  const app = await json(server.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Test <app>", redirect_uris: [callback], token_endpoint_auth_method: "none" }),
  });

  const verifier = randomBytes(32).toString("base64url");
  const ask = new URL(server.authorization_endpoint);
  ask.search = new URLSearchParams({
    response_type: "code", client_id: app.client_id, redirect_uri: callback, state: "s1", resource: resource.resource, scope: "models",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  const opened = await fetch(ask), page = await opened.text();
  if (!opened.ok) throw new Error(`The Continue page answered ${opened.status}: ${page}`);
  const handle = /name="handle" value="([^"]+)"/.exec(page)![1]!;
  const cookies = opened.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");

  const pressed = await fetch(ask, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookies, Origin: origin },
    body: new URLSearchParams({ handle, decision: "continue", ...(options.private && { private: "yes" }) }),
  });
  const back = new URL(pressed.headers.get("Location") ?? "http://none");
  if (pressed.status !== 302 || back.searchParams.get("state") !== "s1") throw new Error(`Continue answered ${pressed.status}: ${await pressed.text()}`);

  const swap = (what: Record<string, string>) => json(server.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.client_id, resource: resource.resource, ...what }),
  });
  let tokens = await swap({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: callback, code_verifier: verifier });
  const refresh = async () => { tokens = await swap({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }); return tokens.access_token; };
  return { token: tokens.access_token, page, refresh };
}
