export function buildHtmlFromSections({ headerText = '', heroText = '', footerText = '', contentHints = {} }) {
  const headline = contentHints.headline || heroText || 'Build something people remember.';
  const cta = contentHints.cta || 'Get Started';
  const footerNote = contentHints.footerNote || footerText || 'All rights reserved.';
  const title = headerText || 'Website Clone';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <header class="site-header">
    <div class="brand">${escapeHtml(title || 'Brand')}</div>
    <nav>
      <a href="#hero">Home</a>
      <a href="#about">About</a>
      <a href="#contact">Contact</a>
    </nav>
  </header>
  <main>
    <section id="hero" class="hero">
      <p class="eyebrow">${escapeHtml(headerText || 'Cloned with structure and fidelity')}</p>
      <h1>${escapeHtml(headline)}</h1>
      <p class="lede">${escapeHtml(heroText || 'A faithful, responsive reconstruction of the original layout.')}</p>
      <button class="primary">${escapeHtml(cta)}</button>
    </section>
    <section id="about" class="content-block">
      <h2>Highlights</h2>
      <p>${escapeHtml(heroText || 'Section text extracted from the source site.')}</p>
    </section>
  </main>
  <footer class="site-footer">${escapeHtml(footerNote)}</footer>
  <script src="script.js"></script>
</body>
</html>`;

  const css = `:root {
  color-scheme: light;
  --bg: #0f172a;
  --panel: #111827;
  --text: #f8fafc;
  --muted: #cbd5e1;
  --accent: #38bdf8;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: Inter, system-ui, sans-serif;
  background: linear-gradient(180deg, #081120 0%, #0f172a 100%);
  color: var(--text);
}
.site-header, .site-footer, .hero, .content-block {
  width: min(1100px, calc(100% - 2rem));
  margin: 0 auto;
}
.site-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1.25rem 0;
}
.site-header nav a {
  color: var(--muted);
  text-decoration: none;
  margin-left: 1rem;
}
.hero {
  min-height: 70vh;
  display: grid;
  align-content: center;
  gap: 1rem;
  padding: 3rem 0 4rem;
}
.hero h1 {
  font-size: clamp(2.5rem, 7vw, 5rem);
  line-height: 0.95;
  max-width: 12ch;
  margin: 0;
}
.eyebrow { color: var(--accent); text-transform: uppercase; letter-spacing: .12em; }
.lede { color: var(--muted); max-width: 55ch; font-size: 1.1rem; }
.primary {
  width: fit-content;
  padding: 0.9rem 1.3rem;
  border-radius: 999px;
  border: 0;
  background: var(--accent);
  color: #00131d;
  font-weight: 700;
}
.content-block {
  padding: 2rem 0 4rem;
}
.site-footer {
  padding: 2rem 0 3rem;
  color: var(--muted);
  border-top: 1px solid rgba(255,255,255,0.08);
}`;

  const js = `document.querySelector('.primary')?.addEventListener('click', () => {
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
});`;

  return { html, css, js };
}

export function visionSchema() {
  return {
    summary: 'brief overall summary',
    layout: 'layout note',
    spacing: 'spacing note',
    colors: 'color note',
    typography: 'typography note',
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
