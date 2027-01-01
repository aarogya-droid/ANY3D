import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { download } from "./download.ts";
import type { Env, Props } from "./env.ts";
import { homePage } from "../pages/home.ts";
import { signIn } from "./signin.ts";
import { makeServer } from "./tools.ts";

/** Claude's requests, after the sign-in library has checked who they belong to. */
const forClaude = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { person } = ctx.props as Props, { origin } = new URL(request.url);
    return createMcpHandler(() => makeServer(env, person, origin)).fetch(request);
  },
};

/** Pages people open in their own browser. */
const forPeople = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/authorize") return signIn(request, env);
    if (pathname.startsWith("/download/")) return download(env, pathname.slice("/download/".length));
    if (pathname === "/") return homePage();
    return new Response("There's nothing here.", { status: 404 });
  },
};

const YEAR = 365 * 24 * 60 * 60;

/** The sign-in rules name our own address, which differs between this computer and the real site. */
const providers = new Map<string, OAuthProvider<Env>>();
function provider(origin: string): OAuthProvider<Env> {
  let found = providers.get(origin);
  if (!found) {
    found = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: forClaude,
      defaultHandler: forPeople,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: ["models"],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: "Idea to Door" },
      // Someone who comes back after a long break should still find their designs.
      refreshTokenTTL: YEAR,
    });
    providers.set(origin, found);
  }
  return found;
}

export default {
  fetch: (request, env, ctx) => provider(new URL(request.url).origin).fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
