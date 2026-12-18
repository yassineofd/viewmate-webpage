// Builds src/ + the two PDF libraries into public/, the folder to deploy.
//   node build.mjs
import { cp, mkdir, readFile, readdir, rm, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICONS } from './src/assets/js/app/icons.js';

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, 'src');
const out = join(root, 'public');
const config = JSON.parse(await readFile(join(root, 'site.config.json'), 'utf8'));
const siteUrl = config.siteUrl.replace(/\/$/, '');

// The page may only talk to its own origin, so "your PDF is never uploaded"
// is enforced by the browser and not only promised. wasm-unsafe-eval is needed
// by PDF.js's image decoders.
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'app'), { recursive: true });
await cp(join(src, 'assets'), join(out, 'assets'), { recursive: true });

// --- libraries -------------------------------------------------------------
const pdfjs = join(root, 'node_modules', 'pdfjs-dist');
const vendor = join(out, 'assets', 'vendor');
await mkdir(join(vendor, 'pdfjs'), { recursive: true });
// The "legacy" builds also run on browsers a few years old.
for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) await copyFile(join(pdfjs, 'legacy', 'build', file), join(vendor, 'pdfjs', file));
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) await cp(join(pdfjs, dir), join(vendor, 'pdfjs', dir), { recursive: true });
await cp(join(pdfjs, 'web', 'images'), join(vendor, 'pdfjs', 'images'), { recursive: true });
await copyFile(join(pdfjs, 'web', 'pdf_viewer.css'), join(vendor, 'pdfjs', 'pdf_viewer.css'));
await copyFile(join(pdfjs, 'LICENSE'), join(vendor, 'pdfjs', 'LICENSE'));
await copyFile(join(root, 'node_modules', 'pdf-lib', 'dist', 'pdf-lib.esm.min.js'), join(vendor, 'pdf-lib.esm.min.js'));
await copyFile(join(root, 'node_modules', 'pdf-lib', 'LICENSE.md'), join(vendor, 'pdf-lib-LICENSE.md'));

// --- pages -----------------------------------------------------------------
const play = config.playStoreUrl
  ? `<a class="btn btn-outlined" href="${escape(config.playStoreUrl)}" rel="noopener">Get it on Google Play</a>`
  : '<span class="btn btn-outlined soon">Android app · coming to Google Play</span>';
const contact = config.contactEmail
  ? `<p>Questions about privacy? Write to <a href="mailto:${escape(config.contactEmail)}">${escape(config.contactEmail)}</a>.</p>`
  : '';

async function page(source, target) {
  let html = await readFile(join(src, 'pages', source), 'utf8');
  const meta = JSON.parse(html.match(/^<!--meta ([\s\S]*?)-->\s*/)[1]);
  html = html.replace(/^<!--meta [\s\S]*?-->\s*/, '');
  const layout = await readFile(join(src, 'layouts', `${meta.layout}.html`), 'utf8');
  const depth = target.split('/').length - 1;
  // The 404 page is served for any path, so its links must be absolute.
  const base = target === '404.html' ? '/' : depth ? '../'.repeat(depth) : './';
  const url = siteUrl ? `${siteUrl}/${target.replace(/(^|\/)index\.html$/, '$1')}` : '';
  const values = {
    content: html,
    title: escape(meta.title),
    description: escape(meta.description),
    csp: CSP,
    canonical: url ? `<link rel="canonical" href="${url}">\n  <meta property="og:url" content="${url}">` : '',
    ogImage: `${siteUrl || base.replace(/\/$/, '')}/assets/img/og.png`,
    robots: meta.noindex ? '<meta name="robots" content="noindex">' : '',
    play,
    // Where "Get the app" points from inside the web app.
    getApp: config.playStoreUrl ? escape(config.playStoreUrl) : `${base}index.html#get-app`,
    contact,
    version: escape(config.appVersion),
    publisher: escape(config.publisher),
    year: String(new Date().getFullYear()),
  };
  for (const [name, path] of Object.entries(ICONS)) values[`icon_${name}`] = `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (all, key) => (key === 'base' ? base : key in values ? values[key] : all));
  await mkdir(dirname(join(out, target)), { recursive: true });
  await writeFile(join(out, target), fill(fill(layout)));
}

await page('home.html', 'index.html');
await page('app.html', 'app/index.html');
await page('privacy.html', 'privacy.html');
await page('licenses.html', 'licenses.html');
await page('404.html', '404.html');

// --- everything else ---------------------------------------------------------
await writeFile(join(out, 'app', 'manifest.webmanifest'), JSON.stringify({
  name: 'ViewMate',
  short_name: 'ViewMate',
  description: 'All Your PDFs, One Easy View',
  start_url: './',
  scope: './',
  display: 'standalone',
  background_color: '#101820',
  theme_color: '#101820',
  icons: [192, 512].map((s) => ({ src: `../assets/img/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'any maskable' })),
  file_handlers: [{ action: './', accept: { 'application/pdf': ['.pdf'] } }],
}, null, 2));

await writeFile(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n${siteUrl ? `Sitemap: ${siteUrl}/sitemap.xml\n` : ''}`);
if (siteUrl) {
  const urls = ['', 'app/', 'privacy.html'].map((p) => `  <url><loc>${siteUrl}/${p}</loc></url>`).join('\n');
  await writeFile(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
}
// Netlify and Cloudflare Pages read _headers; vercel.json covers Vercel.
await writeFile(join(out, '_headers'), `/*\n  Content-Security-Policy: ${CSP}; frame-ancestors 'none'\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n`);

if (!existsSync(join(out, 'assets', 'vendor', 'pdfjs', 'pdf.min.mjs'))) throw new Error('PDF.js missing: run npm install first.');
console.log(`Built ${(await readdir(out)).length} items into public/`);
