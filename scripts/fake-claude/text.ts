/** Reads JSON that's still being written, by closing whatever is open. Undefined when it can't be read yet. */
export function closeJson(text: string): Record<string, unknown> | undefined {
  const open: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") open.pop();
  }
  const ends = open.reverse().join(""), cut = text.replace(/\\(u[0-9a-fA-F]{0,3})?$/, "");
  // What's half written may be a value, or a name that has no value yet.
  for (const start of [quoted ? `${cut}"` : cut, `${cut}${quoted ? '"' : ""}: null`, cut.replace(/,\s*$/, ""), cut.replace(/,?\s*"[^"]*"\s*:?\s*$/, "")]) {
    try { return JSON.parse(start + ends); } catch { /* try the next way */ }
  }
  return undefined;
}

/** Shows the simple formatting Claude uses in short answers: paragraphs, lists, bold and code. */
export function formatted(text: string): HTMLElement[] {
  const make = (tag: string, words: string) => {
    const made = document.createElement(tag);
    for (const bit of words.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
      const kind = bit.startsWith("**") && bit.length > 4 ? "strong" : bit.startsWith("`") && bit.length > 2 ? "code" : "";
      made.append(kind ? Object.assign(document.createElement(kind), { textContent: bit.replace(/^(\*\*|`)|(\*\*|`)$/g, "") }) : bit);
    }
    return made;
  };
  return text.trim().split(/\n{2,}/).flatMap((block) => {
    const out: HTMLElement[] = [];
    for (const line of block.split("\n")) {
      const item = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
      if (!item) out.push(make("p", line.replace(/^#+\s*/, "")));
      else if (out.at(-1)?.tagName === "UL") out.at(-1)!.append(make("li", item[1]!));
      else { const list = document.createElement("ul"); list.append(make("li", item[1]!)); out.push(list); }
    }
    return out;
  });
}
