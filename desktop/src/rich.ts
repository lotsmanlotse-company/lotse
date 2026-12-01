// Alerts are written in the bot's small HTML dialect (<b>, <i>, <s>, <code>, <blockquote>, <a>).
// They are rebuilt here node by node, keeping only those tags, so nothing else can reach the page.

const KEEP = new Set(["B", "STRONG", "I", "EM", "S", "CODE", "BLOCKQUOTE", "BR"]);

export function rich(html: string): DocumentFragment {
  const src = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html").body.firstElementChild!;
  const out = document.createDocumentFragment();
  const copy = (from: Node, to: Node) => {
    for (const n of Array.from(from.childNodes)) {
      if (n.nodeType === Node.TEXT_NODE) {
        to.appendChild(document.createTextNode(n.textContent ?? ""));
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        const el = n as Element;
        if (el.tagName === "A") {
          const href = el.getAttribute("href") ?? "";
          if (/^https:\/\//i.test(href)) {
            const a = document.createElement("a");
            a.href = href;
            a.target = "_blank";
            a.rel = "noopener";
            copy(el, a);
            to.appendChild(a);
          } else copy(el, to);
        } else if (KEEP.has(el.tagName)) {
          const k = document.createElement(el.tagName.toLowerCase());
          copy(el, k);
          to.appendChild(k);
        } else copy(el, to);
      }
    }
  };
  copy(src, out);
  return out;
}
