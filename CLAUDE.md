# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

ANY3D is an MCP server with an interactive view (an "MCP App"). It is shared from GitHub and runs on each person's own computer as a Claude desktop extension; the same server can also run online on Cloudflare. People add it to their own Claude, describe an object, and get a 3D-printable model they can change by talking or by hand in an editor beside the chat, check, download and keep in folders. [PLAN.md](PLAN.md) has the build steps, the reasons behind choices, and what is still unproven. The owner approves each step before the next one starts.

## Commands

| Command | What it does |
|---|---|
| `npm run demo` | The whole product without going online: real server, real sign-in, and a practice chat that stands in for the Claude app at http://127.0.0.1:5199. It picks up changes in `src` by itself and keeps its projects, so wait a few seconds and reload the page. It has once stopped noticing them: saving any file in `src/view` rebuilds everything. Only changes in `scripts/*.ts` need a restart, which empties its projects. Don't run `npm run build` next to it: two builds at once fail and the demo hangs |
| `npm test` | All tests |
| `npm run pack` | Builds `out/ANY3D.mcpb`, the file people install in the Claude desktop app. `ITD_SERVER=<unpacked>/src/local/start.js npx vitest run tests/local.test.ts` tests what is inside it |
| `npx vitest run tests/checks.test.ts -t "thin walls"` | One test |
| `npx vitest run tests/exam-practice.test.ts tests/exam-surprise.test.ts` | The critic's exam: 108 designs with known answers |
| `npm run types` | Type-checks the three TypeScript projects. There is no linter |
| `npm run build` | Bundles the view into `dist/view/index.html`. Wrangler also does this by itself before running or deploying the server |
| `npm run try -- headphoneHook` | Builds one model from `tests/models.ts`, prints its checks, and writes a picture, STL and 3MF to `out/` |
| `npm run ideas` | Asks the Claude Code on this computer for the 20 ideas in `tests/prompts.json` and saves the pictures in `out/ideas`. It uses its owner's Claude limit, so ask first. `npm run ideas -- cup-holder` does only one. Run it after changing what Claude reads, and look at every picture: the critic can't tell whether a thing works |
| `npm run deploy` | Deploys to Cloudflare, then applies database migrations |

Node runs the `.ts` files directly, so imports need the `.ts` ending and syntax that only TypeScript has (enums, constructor parameter properties) isn't allowed.

## How it fits together

One model travels through these layers:

1. **Claude writes a short piece of JavaScript per part**, using the shape library described in `LIBRARY_GUIDE` (`src/engine/library.ts`). That text is part of the `make_model` description, so it is the main thing that decides how good models are.
2. **`sandbox.ts` runs that code inside QuickJS**, a separate JavaScript engine compiled to WASM, with time and memory limits. Only a JSON tree of shapes comes out. Treat that tree as hostile: `build.ts` checks its form before using it.
3. **`build.ts` turns the tree into solids** with Manifold. **`apply.ts` then runs the part's steps**: changes made by hand, such as a hole or a rounded edge. `steps.ts` describes them and `edges.ts` finds the edges and flat faces people tap. `engine.ts` fuses parts that share a `piece` into one printed object, and `checks.ts` picks which way up to print and runs the critic's checks, most of which are in `critic.ts`. `columns.ts` splits a piece into thin columns to find what hangs in the air, and `supports.ts` adds supports or a rim to pieces that need them. These are kept apart from the piece (`extra`) and only joined to it in the download. Its `flatFoot` is different: it fills in under small edges that curve up from the bed, as part of the piece itself, so the print files have it and the view doesn't. The critic still judges the bottom as drawn.
4. **`src/server/tools.ts` answers.** Claude gets words, a picture from four angles and an ID. The view gets the shape itself from `open_view`.

`src/engine` has no Cloudflare or browser code, so it runs in tests (`node.ts` starts it) and in the Worker (`src/server/builds.ts` starts it). `steps.ts`, `edges.ts`, `vec.ts` and `reading.ts` also run in the view, so they can't import Manifold.

**Files made elsewhere** come in through `send_file` (the view sends the file in pieces) or `open_file` (Claude gives a path, only on someone's own computer). `opened.ts` reads STL and 3MF, makes closed solids, and smooths what's too detailed. Each object becomes a part whose code is `return opened("id");`, so cuts and steps work on it as on any other. The shape itself is in the `files` table, tied to one project, and `filesOf()` in `store.ts` has to be passed along with the model whenever it's built. Claude can't see such a shape in the code, so `get_model` adds pictures and the flat faces from `faces.ts`, with the holes in them. A file often lies the way it prints, and then Claude can mistake which side carries the weight, so it's told that too.

**Watching Claude build** happens beside all that, while Claude is still writing its request. `src/view/live.ts` gets the request bit by bit, and `src/engine/reading.ts` finds the parts, the sizes and the places where unfinished code can already run. The view-only tool `watch_part` runs it up to there. `src/engine/live.ts` compares that with what was there before, and answers with small meshes and with moments, such as "Hole: cylinder, 11 mm wide". `src/view/bench.ts` plays them. Once the model is saved, the view shows the critic's round and opens the editor.

**New design** opens an empty page with a box to type in (`src/view/fresh.ts`). Only Claude's own app can start Claude, so the words go to its chat, where people still press send or Allow. What Claude makes then opens in a view of its own. Depending on the app, that one replaces the page or lands in another tab. So it passes on what it hears with `share_progress`, and the page asks for that with `follow_design`. Then both show the design being built, and the page follows later changes too. This is held in memory only, and only while a page waits (`src/server/following.ts`). When it doesn't get through, the page finds the design once it's saved and plays it then.

An edit by hand goes the other way: `src/view/tools.ts` lists the tools and turns their settings into a step, `editor.ts` sends it with `edit_by_hand`, and `src/server/edits.ts` puts it in the model. A new kind of step goes in `steps.ts`, `apply.ts`, `schema.ts`, and both `makeStep` and `readStep` in `src/view/tools.ts`, or a saved one can't be opened again. What a tool previews and what the engine builds should share their maths in `steps.ts`, as `pathRings` and `spunOutline` do. `drawing.ts` has the pad and the exact sizes, which update themselves because `drawSide()` replaces the whole panel and would cut off a drag. `projects.ts` is the projects screen, `scene.ts` the 3D picture and `host.ts` everything that talks to Claude.

**The copy on someone's computer** is `src/local`: `server.ts` runs `makeServer` over stdio for one person, `d1.ts` stands in for D1 on Node's own SQLite and runs the same migrations, and `start.ts` lets Node import `.wasm` and `.html` the way Wrangler does. Setting `env.saveFile` is what marks it: files go to a folder instead of a link, `save_files` appears and there are no usage limits. Nothing may be printed to stdout there. `scripts/pack.ts` turns our TypeScript into JavaScript, and a new runtime library has to be added to its list.

**The plastic** a print takes is estimated by `plasticIn` in `checks.ts`. Going by volume, every hole looks like a saving, but small ones cost plastic. `report()`, `get_model` and the Weight tool all show the same number, with supports counted in. It's saved with each version, so Claude can say what a change saved. What really saves plastic is explained to Claude in `EDIT` in `tools.ts`. The **Lighten** tool (`lighten` in `apply.ts`) cuts a honeycomb. Three things make it worth having, and each has a test: it keeps clear of the parts joined to the wall, so `engine.ts` runs it after those are built; it leaves out holes that cost more plastic than they save (`savedByHole`); and a hole that doesn't fit is made smaller instead of cut off straight, because a flat top wider than 10 mm needs supports.

**The price** comes from Slant 3D's public service (`src/server/price.ts`), only when asked, and nothing can be ordered. The 1 to 10 answer is saved, and also sent to a Google Form once `FORM` holds its pre-filled link.

### Rules that are easy to break

- **Two kinds of tools.** The ones in `tools.ts` are for Claude. The ones in `view-tools.ts` have `visibility: ["app"]` and are only for the view. Never put the mesh in one of Claude's results: `structuredContent` can reach the model and results are cut at about 150,000 characters.
- **Whatever Claude must read goes in the words and in the data.** Use `tell()` for Claude's tools. When a result has `structuredContent`, Claude Code shows Claude only that, so without `report` in there it never sees the print checks.
- **Two kinds of errors.** `ModelError` means the design or request is at fault, and its message goes to Claude or the person, so write it as something they can act on. Anything else is treated as a crash: the engine is replaced and the build is tried once more.
- **Three wordings per print problem.** `Check.detail` is for Claude, with exact places and numbers. `fixFor()` tells Claude how to solve it. `inPlainWords()` is for people. A new kind of problem needs all three. A check that only passes because we added something has `helped: true`, and people must be told.
- **The exam decides if the critic is right.** When it's wrong about a design, first add that design to `tests/exam.ts` with the right answer, then change the critic until everything passes. Right answers come from the sources in PLAN.md. Don't change one to make the critic pass.
- **Pieces are drawn put together**, such as a lid on its box, because the critic can only check a fit that it can see. We lay them out for printing ourselves. For pieces drawn apart, Claude gets a note.
- **Claude's request can come in any order, and stop anywhere.** The last word or number may be half finished, so ask `settled()` first. Sizes may come after the parts that use them, and then those parts wait. Some versions of Claude may send everything at once.
- **Watching may never get in the way.** Nothing from `watch_part` or `share_progress` is saved, and when they fail the model still has to open. A change passes the `version` it started from, because the new one may be saved before the last question comes in.
- **Each part needs `asOriginal()`** after it is built. Manifold only gives it an ID there, and without one taps can't be matched to parts.
- **Versions are never changed, only added.** Undo, redo and history only move `head`, the version in use. `made_by` is `claude` or `hand`. A view shows the version it was opened with plus later changes made by hand, and can't overwrite a newer version made by Claude (`shownVersion` in `store.ts`).
- **Steps save places as fractions of the part's box** (0 to 1 on each axis), so they still fit when the part's size changes. A step that no longer fits is left out with a remark. It must never make the whole model fail.
- **What's in an opened file is hostile.** Check every number and limit every size in `opened.ts` before using it, and never read anything but `.stl` and `.3mf` from someone's computer.
- **Every button in the editor must work.** Don't show tools that aren't built. That includes "Open in Onshape", which waits for Onshape's written OK (see PLAN.md).
- **Only the New design page has a box to type in**, and it only passes the words on to Claude's chat with `askClaude`. For everything else people type or talk in that chat. Claude's app doesn't say whether the words were sent or still wait there, so never tell people they're sent: use `IN_CHAT`.
- **The view's address changes with the view** (`VIEW` in `tools.ts`). Claude's app keeps a view by its address until it's restarted, so with a fixed one people keep the old screen after an update. Older addresses must keep working, for chats from before.
- **The tapped part is saved on the server** as well as sent with `updateModelContext`, because each new note replaces the last one and Claude may not read it.
- **The view is one self-contained HTML file.** Claude blocks outside loading, `fetch` and possibly `eval`, so the view only talks through `app.callServerTool`. Don't use `<form>` in it, because a locked frame can block submitting. In the chat card, vertical drags must scroll the chat.
- **Two looks.** The card in the chat uses Claude's theme. Beside the chat and in full screen Claude reports `fullscreen` for both, and the view uses its own dark look there. Inside that look, lay things out by width.

### Cloudflare limits that shaped the code

- WASM can't be compiled at run time. Both engines are imported as `.wasm` files, and Manifold's `warp()` can't be used because it compiles a callback. Soft edges use `layered()` instead.
- Avoid creating functions inside the pixel loop in `render.ts`, and keep `keep_names` off in `wrangler.jsonc`. Together they made pictures six times slower there while Node showed nothing wrong.
- On Windows the local database fails to open if its path is long. Use `startLocal()` in `scripts/local-server.ts` with a short folder instead of `wrangler dev`.

### Sign-in

There are no accounts. Claude doesn't tell servers who the user is, so `src/server/signin.ts` shows one Continue page and hands out a random ID through OAuth. Everything is owned by that ID. Changing the server's address or the sign-in later forces everyone to remove and re-add the connector.

## Privacy and safety promises

- Save only what is sent to the tools. Don't add tool inputs that ask Claude for the person's message or a chat summary: the directory rules for connectors forbid it, and the Continue page says we never get it. When what we keep changes, change that page too.
- `plan`, Claude's one sentence about what it's making, is only shown while building. Never save it.
- Request logs stay off in `wrangler.jsonc`, because they contain internet addresses.
- `src/server/blocked.ts` refuses weapon parts and copyrighted characters. Its tests also list everyday words that must keep working, such as "glue gun stand".
- A price is only asked for when the person wants one, and the button says first that the print file goes to Slant 3D. Files are numbered, not named. Nothing may offer to order.
- No file comes out of a model that fails its checks or isn't a closed solid (`src/server/download.ts`).

## Trying the view

The practice chat knows a few ideas by heart. For anything else, `scripts/ask-claude.ts` runs the Claude Code installed on this computer with only our tools, using its owner's own sign-in (`claude auth login`, which only they can do). It leaves out the environment of the session it was started from, so never pass that on. To test the page without using up anyone's Claude limit, set `STAND_IN` to a script that acts like Claude Code, and `PORT` to run a second copy. `tests/ask-claude.test.ts` shows the messages it should print. What Claude is thinking about, in the practice chat, comes from Claude Code. The real app shows its own.

In the practice chat, open "For testing" and untick "locked frame" before using automated clicks, because they can't reach into it. A person can click either way. Browser panes that are hidden may draw only when a screenshot is taken, so take two and use the second.

Words from the editor wait in the practice chat's message box, as they can in the real app. "For testing" can also send or refuse them. To see a New design page follow a design from another view, tick "show in the chat, not beside it" once the page is open, and then send the words.
