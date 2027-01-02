import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { escape, page } from "./page.ts";

/** App names and addresses come from outside, so everything is escaped. */
export function continuePage(app: ConsentDescription, handle: string): string {
  const who = app.clientDomain
    ? `<strong>${escape(app.clientName)}</strong>, from ${escape(app.clientDomain)}, wants to connect.`
    : `An app calling itself <strong>${escape(app.clientName)}</strong> wants to connect.`;
  return page("Connect ANY3D", `
<h1>Turn ideas into real things</h1>
<p>Describe something to Baldwin, get a 3D model, change it, and download it for printing. You don't need an account.</p>
<h2>What we keep</h2>
<ul>
  <li>A random ID, so your designs stay yours</li>
  <li>Your designs and every change to them: names, shapes, sizes, colors, print checks and how much plastic they take</li>
  <li>The shape of a model file you open here, until you delete its project</li>
  <li>Your folders. You can delete a project or folder yourself at any time</li>
  <li>The spot you tapped last, how often you use this, and what worked on your device</li>
  <li>If you answer how likely you'd be to order: your number and the price</li>
</ul>
<h2>Only if you ask for a price</h2>
<p>The print file is sent to Slant 3D, a print company. Nothing is ordered. Your 1 to 10 answer and the price may go to the maker of this app, and you're told when they do.</p>
<h2>What we never get</h2>
<p>The name and email on your account, or the rest of your chat.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label><input type="checkbox" name="private" value="yes"><span>Don't use my designs to improve this tool</span></label>
  <button name="decision" value="continue">Continue</button>
  <button class="quiet" name="decision" value="cancel">Cancel</button>
</form>
${app.redirectIsLoopback ? `<p class="warning"><strong>This connects an app on your own computer.</strong> Continue only if you just started this yourself.</p>` : ""}
<small>${who} You'll go back to ${escape(app.redirectHost)}.</small>`);
}

export function problemPage(title: string, text: string, status: number): Response {
  return new Response(page(title, `<h1>${escape(title)}</h1><p>${escape(text)}</p>`), {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "frame-ancestors 'none'" },
  });
}
