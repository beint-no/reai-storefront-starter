// Fast, zero-dependency HTML5 tag & attribute state-machine scanner.
// Skips HTML comments and rawtext <script>/<style> bodies so attribute checks
// never false-positive on embedded JS/CSS strings.

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

/**
 * @typedef {{
 *   name: string,
 *   isClose: boolean,
 *   selfClosing: boolean,
 *   line: number,
 *   offset: number,
 *   attrs: Map<string, string>,
 *   raw: string,
 * }} HtmlToken
 */

/**
 * Compute 1-based line number at byte/char offset.
 * @param {string} content
 * @param {number} offset
 * @returns {number}
 */
export function lineNumberAt(content, offset) {
  let line = 1;
  const end = Math.min(Math.max(offset, 0), content.length);
  for (let i = 0; i < end; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Scan HTML into tag tokens with parsed lowercase attribute maps and exact line numbers.
 * @param {string} html
 * @returns {HtmlToken[]}
 */
export function scanHtml(html) {
  /** @type {HtmlToken[]} */
  const tokens = [];
  const len = html.length;
  let i = 0;
  let line = 1;

  const advanceTo = (target) => {
    for (; i < target; i++) {
      if (html.charCodeAt(i) === 10) line++;
    }
  };

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    advanceTo(lt);

    // HTML comment <!-- ... -->
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      advanceTo(end === -1 ? len : end + 3);
      continue;
    }

    // Doctype or processing instruction <! ... > / <? ... >
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const gt = html.indexOf(">", i + 2);
      advanceTo(gt === -1 ? len : gt + 1);
      continue;
    }

    const startOffset = i;
    const startLine = line;
    let j = i + 1;
    const isClose = html[j] === "/";
    if (isClose) j++;

    const nameStart = j;
    while (j < len && /[A-Za-z0-9:-]/.test(html[j])) j++;
    const name = html.slice(nameStart, j).toLowerCase();
    if (!name) {
      advanceTo(i + 1);
      continue;
    }

    /** @type {Map<string, string>} */
    const attrs = new Map();
    let selfClosing = false;

    while (j < len) {
      while (j < len && /\s/.test(html[j])) j++;
      if (j >= len) break;
      if (html[j] === ">") {
        j++;
        break;
      }
      if (html[j] === "/" && html[j + 1] === ">") {
        selfClosing = true;
        j += 2;
        break;
      }
      const attrStart = j;
      while (j < len && !/[\s=/>"']/.test(html[j])) j++;
      const attrName = html.slice(attrStart, j).toLowerCase();
      if (!attrName) {
        j++;
        continue;
      }
      while (j < len && /\s/.test(html[j])) j++;
      let attrVal = "";
      if (html[j] === "=") {
        j++;
        while (j < len && /\s/.test(html[j])) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          j++;
          const valStart = j;
          const valEnd = html.indexOf(quote, j);
          if (valEnd === -1) {
            attrVal = html.slice(valStart);
            j = len;
          } else {
            attrVal = html.slice(valStart, valEnd);
            j = valEnd + 1;
          }
        } else {
          const valStart = j;
          while (j < len && !/[\s>]/.test(html[j])) j++;
          attrVal = html.slice(valStart, j);
        }
      }
      if (!attrs.has(attrName)) attrs.set(attrName, attrVal);
    }

    const raw = html.slice(startOffset, j);
    tokens.push({
      name,
      isClose,
      selfClosing: selfClosing || VOID_TAGS.has(name),
      line: startLine,
      offset: startOffset,
      attrs,
      raw,
    });
    advanceTo(j);

    // Skip rawtext content of <script> and <style> elements.
    if (!isClose && !selfClosing && (name === "script" || name === "style")) {
      const closeRe = new RegExp(`</${name}\\s*>`, "i");
      const rest = html.slice(i);
      const m = closeRe.exec(rest);
      if (m) {
        advanceTo(i + m.index + m[0].length);
      } else {
        advanceTo(len);
      }
    }
  }

  return tokens;
}
