export async function snapshot(page) {
  return page.evaluate(() => {
    function serializeNode(node, depth = 0) {
      if (depth > 50) return null;
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent.trim();
        return text ? { type: 'text', content: text } : null;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return null;

      const el = node;
      const children = [];

      if (el.shadowRoot) {
        for (const child of el.shadowRoot.childNodes) {
          const serialized = serializeNode(child, depth + 1);
          if (serialized) children.push({ ...serialized, _shadow: true });
        }
      }

      for (const child of el.childNodes) {
        const serialized = serializeNode(child, depth + 1);
        if (serialized) children.push(serialized);
      }

      const computedStyle = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();

      return {
        type: 'element',
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        classes: Array.from(el.classList),
        attrs: Object.fromEntries(Array.from(el.attributes).map((a) => [a.name, a.value])),
        rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
        styles: {
          display: computedStyle.display,
          position: computedStyle.position,
          background: computedStyle.backgroundColor,
          color: computedStyle.color,
          font: computedStyle.fontFamily,
          fontSize: computedStyle.fontSize,
          padding: computedStyle.padding,
          margin: computedStyle.margin,
          zIndex: computedStyle.zIndex,
          flexDir: computedStyle.flexDirection,
          gridCols: computedStyle.gridTemplateColumns,
        },
        children,
      };
    }

    return serializeNode(document.documentElement);
  });
}

export async function extractTextContent(page) {
  return page.evaluate(() => {
    const cloned = document.documentElement.cloneNode(true);
    const templates = cloned.querySelectorAll('template');
    templates.forEach((t) => {
      const div = document.createElement('div');
      div.innerHTML = t.innerHTML;
      t.replaceWith(div);
    });
    return cloned.textContent.replace(/\s+/g, ' ').trim();
  });
}
