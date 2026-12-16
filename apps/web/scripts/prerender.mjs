// Prerenders the public marketing pages into dist/ after `vite build` (no browser needed).
// - dist/<path>/index.html for each page, with title, description, canonical and Open Graph tags.
// - dist/sitemap.xml and the Sitemap line in robots.txt when SITE_URL is set (absolute URLs are
//   required there); without SITE_URL they are skipped with a warning.
// Usage: node scripts/prerender.mjs   (run by `pnpm build`)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const ssrDir = join(root, 'dist-ssr');
const siteUrl = (process.env.SITE_URL ?? '').replace(/\/$/, '');

const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const { render, PAGES, SITE_NAME } = await import(
  pathToFileURL(join(ssrDir, 'entry-server.js')).href
);
const shell = readFileSync(join(dist, 'index.html'), 'utf8');
if (!shell.includes('<div id="root"></div>')) throw new Error('index.html has no empty #root');

for (const page of PAGES) {
  const html = render(page.path);
  const url = siteUrl ? `${siteUrl}${page.path === '/' ? '/' : page.path}` : null;
  const head = [
    `<title>${esc(page.title)}</title>`,
    `<meta name="description" content="${esc(page.description)}" />`,
    page.noindex ? '<meta name="robots" content="noindex" />' : '',
    url ? `<link rel="canonical" href="${esc(url)}" />` : '',
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(SITE_NAME)}" />`,
    `<meta property="og:title" content="${esc(page.title)}" />`,
    `<meta property="og:description" content="${esc(page.description)}" />`,
    url ? `<meta property="og:url" content="${esc(url)}" />` : '',
    siteUrl ? `<meta property="og:image" content="${esc(siteUrl)}/og.png" />` : '',
    `<meta name="twitter:card" content="summary_large_image" />`,
  ]
    .filter(Boolean)
    .join('\n    ');
  const out = shell
    .replace(/<title>[^<]*<\/title>/, '')
    .replace(/<meta\s+name="description"[\s\S]*?\/>/, '')
    .replace('</head>', `    ${head}\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root"><div data-prerendered>${html}</div></div>`);
  const file = page.path === '/' ? join(dist, 'index.html') : join(dist, page.path, 'index.html');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, out);
  console.log(`prerendered ${page.path} (${Buffer.byteLength(out)} bytes)`);
}

let robots = readFileSync(join(dist, 'robots.txt'), 'utf8').replace(/^Sitemap:.*\n?/gm, '');
if (siteUrl) {
  const urls = PAGES.filter((p) => !p.noindex)
    .map((p) => `  <url><loc>${esc(siteUrl + (p.path === '/' ? '/' : p.path))}</loc></url>`)
    .join('\n');
  writeFileSync(
    join(dist, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
  );
  robots = `${robots.trimEnd()}\nSitemap: ${siteUrl}/sitemap.xml\n`;
  console.log('wrote sitemap.xml');
} else {
  console.warn('SITE_URL is not set: skipped sitemap.xml, canonical and og:url/og:image tags.');
}
writeFileSync(join(dist, 'robots.txt'), robots);
rmSync(ssrDir, { recursive: true, force: true });
