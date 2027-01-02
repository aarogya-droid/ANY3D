# ANY3D

**3D print anything, anywhere.** Describe an object to Baldwin and get a 3D-printable model. Turn it around, change it by talking or by hand, see what printing it would cost, and download the file.

Baldwin is the helper inside ANY3D. It runs on your own Claude.

## Add it to Claude

You need the Claude desktop app, signed in.

1. Download `ANY3D.mcpb` from this page's **Releases**.
2. In the Claude desktop app, open **Settings**, then **Desktop app**, and press **Manage** next to **Extensions**. (In the older layout it's **Settings**, then **Extensions**.)
3. Open **Advanced settings**, press **Install Extension…**, choose the file and follow the prompts.
4. Start a new chat and say what you want, such as "make me a stand for my phone".

Use a chat without a folder attached, or the 3D view won't show. Each design uses your own Claude usage. If it won't install, update the Claude app and try again. If Claude says ANY3D is switched off, turn on ANY3D and its tools in the + menu next to the message box.

## What you can do

- **Start a design:** say what you want in the chat. Or say "open ANY3D", press **New design**, then **Start a design with Baldwin**, and type it on the empty page. Press send in Claude's chat, and watch it get built.
- **Change it:** say what you want different, tap a part and say it, or use the tools in the 3D view.
- **Open a file:** bring in an STL or 3MF you already have with **Open a file** on the projects screen, or say "open bracket.stl from my Downloads". Then ask for changes, such as holes, a cut or a new size. For STEP and other formats, export an STL first.
- **Use less plastic:** ask for it, and Baldwin changes the design and says about how much that saves. Or cut a honeycomb through a flat wall yourself with **Lighten**. **Weight** in the 3D view shows about how much plastic a print takes.
- **Check it:** every design is checked for printing, and Baldwin fixes what it finds.
- **Price:** the **Price** button shows what [Slant 3D](https://www.slant3d.com) would charge to print it, before shipping. Nothing can be ordered here.
- **Download:** 3MF or STL, to print yourself or send to any print shop.

## What stays on your computer

Your projects and saved files are in a folder called **ANY3D** in your user folder. There are no accounts.

Two things leave your computer, both only when you ask:

- Getting a price sends the print file to Slant 3D.
- Answering the "how likely would you order" question may send your number and the price to the maker of this app. The app tells you when it does.

What you type in the chat goes to Claude, as in any chat.

## About printing

The app won't give you a file that fails its checks: it must be a closed solid, in one piece, able to stand on the print bed, and small enough to fit it. No software can promise that every print comes out, because printers and plastics differ. For something that has to fit exactly, print a small test first.

## Other AI apps

Any app that can run a local MCP server can use it. With Node 22.18 or newer:

```
git clone <this repository>
cd <its folder>
npm install
npm run build
```

Then give your app the command `node <full path to>/src/local/start.ts`. Apps that can show MCP Apps get the 3D view. Others get pictures, and the `save_files` tool writes the print files to your folder.

## For developers

`npm run demo` runs it with a practice chat, `npm test` runs the tests, and `npm run pack` builds `out/ANY3D.mcpb`. [CLAUDE.md](CLAUDE.md) explains how the code fits together.

## Open source

ANY3D is free to use, change and share under the [MIT license](LICENSE). To change it, fork this repository, make your change, check it with `npm test` and `npm run types`, and open a pull request. The lettering font has [its own license](src/engine/font.LICENSE.txt).

## Feedback

Something broke, or you want something new? [Open an issue](https://github.com/aarogya-droid/ANY3D/issues/new) and say what you asked for and what happened.
