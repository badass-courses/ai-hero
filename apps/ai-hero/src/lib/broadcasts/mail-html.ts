import { marked } from "marked";
import sanitize from "sanitize-html";

const options: sanitize.IOptions = {
  allowedTags:
    "div p h1 h2 h3 h4 h5 h6 br hr blockquote pre code strong b em i u s del a ul ol li img figure figcaption table caption thead tbody tfoot th tr td".split(
      " ",
    ),
  allowedAttributes: {
    a: ["href", "title"],
    img: ["src", "alt", "title"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan"],
    ol: ["start"],
  },
  allowedSchemes: ["https", "http", "mailto"],
  allowedSchemesByTag: { img: ["https", "http"] },
  allowProtocolRelative: false,
  nonTextTags: [
    "script",
    "style",
    "textarea",
    "xmp",
    "option",
    "head",
    "title",
    "iframe",
    "object",
    "svg",
    "math",
    "xml",
    "template",
  ],
  transformTags: { center: "div", button: "strong" },
  onOpenTag(name, attrs) {
    if (
      name === "img" &&
      (["width", "height"].some((key) =>
        /^[01](?:px)?$/i.test(attrs[key] ?? ""),
      ) ||
        /(?:width|height):\s*[01]px\b|display:\s*none/i.test(
          attrs.style ?? "",
        ) ||
        /(?:^|\/)(?:open|track|pixel)(?:[./?]|$)/i.test(attrs.src ?? ""))
    )
      delete attrs.src;
  },
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
};

// Keep a single HTML block in Markdown. Blank lines would otherwise switch
// back to Markdown in the middle of a table or a code sample.
export function archiveBody(html: string) {
  let body = sanitize(html, options);
  const empty =
    /<(div|p|strong|b|em|i|a|figure|figcaption|blockquote|ul|ol|li|table|tbody|tr|td|th)(?: [^>]*)?>(?:\s|&nbsp;|\u200b|<br \/>)*<\/\1>/g;
  while (body.search(empty) !== -1)
    body = body.replace(empty, (match) =>
      match.includes("<br />") ? "<br />" : " ",
    );
  return `<div>${body.trim().replace(/\r\n?|\n/g, "&#10;")}</div>`;
}

export function renderMail(body: string, preview = false) {
  return sanitize(
    marked.parse(body, { async: false }),
    preview
      ? {
          ...options,
          allowedAttributes: {
            ...options.allowedAttributes,
            a: [],
            img: ["alt"],
          },
          exclusiveFilter: undefined,
        }
      : options,
  );
}
