import { page } from "./page.ts";

/** A placeholder. The real page with an "Add to Claude" button comes at launch. */
export function homePage(): Response {
  return new Response(page("Idea to Door", `<h1>Idea to Door</h1><p>Tell Baldwin what you want to make, and get a 3D model you can print.</p><p class="soft">This is an early test, not open to everyone yet.</p>`), {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex" },
  });
}
