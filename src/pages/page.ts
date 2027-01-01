export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The frame around every page of ours. It loads nothing from other sites. */
export function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escape(title)}</title>
<style>
  :root { --paper: #f6f6f4; --card: #fff; --ink: #22211f; --soft: #5f5d58; --line: #dddbd5; --accent: #1f6fbf; --on-accent: #fff; }
  @media (prefers-color-scheme: dark) { :root { --paper: #1d1c1a; --card: #282724; --ink: #f1efea; --soft: #b5b2aa; --line: #45433e; --accent: #7db8f0; --on-accent: #10202f; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; background: var(--paper); color: var(--ink); font: 17px/1.5 system-ui, sans-serif; }
  main { width: 100%; max-width: 460px; background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 28px; }
  h1 { margin: 0 0 8px; font-size: 26px; line-height: 1.2; text-wrap: balance; }
  h2 { margin: 24px 0 6px; font-size: 17px; }
  p { margin: 0 0 12px; }
  ul { margin: 0; padding-left: 20px; }
  li { margin: 4px 0; }
  small, .soft { color: var(--soft); }
  small { display: block; margin-top: 18px; font-size: 14px; }
  label { display: flex; gap: 12px; align-items: center; min-height: 44px; margin: 18px 0; cursor: pointer; }
  input[type="checkbox"] { width: 22px; height: 22px; flex: none; accent-color: var(--accent); }
  button { width: 100%; min-height: 50px; border: 0; border-radius: 12px; font: inherit; font-weight: 600; cursor: pointer; background: var(--accent); color: var(--on-accent); }
  button.quiet { margin-top: 8px; background: none; color: var(--soft); font-weight: 400; }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  .warning { padding: 12px; border: 1px solid var(--line); border-radius: 12px; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}
