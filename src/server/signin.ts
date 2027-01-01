import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { continuePage, problemPage } from "../pages/continue.ts";
import type { Env, Props } from "./env.ts";
import { addPerson } from "./store.ts";

/**
 * One button instead of an account. Pressing Continue makes a random ID and hands it to Claude.
 * The library keeps the request itself, so the form can't be forged or used twice.
 */
export async function signIn(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === "GET") {
      const asked = await oauth.parseAuthRequest(request), details = await oauth.describeConsent(asked);
      const { handle, headers } = await oauth.beginConsent(asked);
      headers.set("Content-Type", "text/html; charset=utf-8");
      return new Response(continuePage(details, handle), { headers });
    }
    if (request.method !== "POST") return new Response("Not allowed", { status: 405 });

    const form = await request.formData(), handle = String(form.get("handle"));
    if (form.get("decision") !== "continue") {
      const { headers } = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers });
    }
    const { success } = await env.SIGNUPS.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
    if (!success) return problemPage("Too many tries", "Wait a minute, then connect again from Baldwin.", 429);

    const approved = await oauth.approveConsent(request, handle, {});
    const props: Props = { person: await addPerson(env.DB, form.get("private") === null) };
    const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: props.person, metadata: {}, scope: approved.request.scope, props });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    // Only go back to the app once the library has confirmed its address. Otherwise explain here.
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) return problemPage("This page has expired", "Go back to Baldwin and connect again.", 400);
    throw error;
  }
}
