const SVG_CHILD_TAG_RE =
  /^<(?:animate|animateMotion|animateTransform|circle|clipPath|defs|desc|ellipse|feBlend|feColorMatrix|feComponentTransfer|feComposite|feConvolveMatrix|feDiffuseLighting|feDisplacementMap|feDistantLight|feDropShadow|feFlood|feFuncA|feFuncB|feFuncG|feFuncR|feGaussianBlur|feImage|feMerge|feMergeNode|feMorphology|feOffset|fePointLight|feSpecularLighting|feSpotLight|feTile|feTurbulence|filter|foreignObject|g|image|line|linearGradient|marker|mask|metadata|mpath|path|pattern|polygon|polyline|radialGradient|rect|set|stop|switch|symbol|text|textPath|tspan|use|view)(?:[\s/>]|$)/i;

export function template(html: string): () => Node {
  let cachedDoc: Document | null = null;
  let cachedNode: Node | null = null;

  return (): Node => {
    const doc = document;
    if (cachedNode === null || cachedDoc !== doc) {
      const tpl = doc.createElement("template");
      const trimmed = html.trimStart();
      if (SVG_CHILD_TAG_RE.test(trimmed)) {
        tpl.innerHTML = `<svg>${trimmed}</svg>`;
        cachedNode = tpl.content.firstChild?.firstChild ?? doc.createTextNode("");
      } else {
        tpl.innerHTML = html;
        cachedNode = tpl.content.firstChild ?? doc.createTextNode("");
      }
      cachedDoc = doc;
    }
    return cachedNode.cloneNode(true);
  };
}
