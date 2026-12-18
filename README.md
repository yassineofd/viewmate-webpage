# ViewMate website

Landing page, privacy policy and **ViewMate Web**, the in-browser PDF reader and editor that goes with
the Android app in `../viewmate`.

Static files only: no backend, accounts, analytics or third-party requests. PDFs are processed in the
visitor's browser, and a Content Security Policy stops the pages from sending data anywhere else.

## Run it

```
npm install
npm run preview        # builds, then serves http://127.0.0.1:4173/
```

Node 20+. `public/` is generated; it is the folder to deploy.

## Before publishing: `site.config.json`

| Key | What to set |
| --- | --- |
| `siteUrl` | Final address, no trailing slash. Enables canonical URLs, social previews and the sitemap. |
| `playStoreUrl` | The Play listing. While empty the site says "coming to Google Play". |
| `contactEmail` | Shown on the privacy page. Google Play expects a way to reach you. |
| `appVersion`, `publisher` | Version and publisher name. |

Read `src/pages/privacy.html` before publishing it: it makes statements in your name. `privacy.html`
can be used as the privacy policy URL in Play Console.

Deploy `public/` to any static host at the root of a domain (the 404 page uses root links).
`vercel.json` covers Vercel; `public/_headers` covers Netlify and Cloudflare Pages.

## What ViewMate Web does

- **Read:** continuous or page by page, two pages, fit, zoom, night and inverted colors, contents,
  thumbnails, tabs, search, bookmarks with notes, read aloud with offline voices only, print.
- **Edit:** highlight, underline, strike through, draw, erase, pins, notes, text boxes, undo/redo.
  Saved copies hold real PDF annotations.
- **Fill & sign:** standard PDF forms, drawn signatures kept for reuse.
- **Page tools:** organize (reorder, rotate, delete, extract, insert), merge, split (`.zip`).

Originals are never modified.

### Differences from the Android app

- No device library scan, search across all PDFs, or collections.
- Encrypted PDFs can be read and their forms filled, but not annotated or used in page tools
  (pdf-lib cannot rewrite encrypted files).
- Drag to reorder needs a mouse; on touch screens use the arrow buttons under each page.

## Layout

```
src/pages, src/layouts   HTML
src/assets/css           base.css (tokens from the app's theme), site.css, app.css
src/assets/js/app        the web app
  reader, viewer, annotate, signature, speech, bookmarks, home   screens and UI
  pdfops, export, geometry, textindex, zip                       pure logic (unit-tested)
  pagetools, loader, store, ui, icons, theme, main
build.mjs                src/ + PDF.js + pdf-lib -> public/
tools/make-assets.py     regenerates logo, favicons and social image from the app's icon (needs Pillow)
```

## Tests

```
npm test                 # unit tests for the PDF writing, ranges, search, zip
npm run test:browser     # end to end in the installed Chrome (BROWSER_CHANNEL=msedge for Edge)
```

The browser test writes screenshots to `test/out/`. Its password check reuses a fixture from
`../viewmate` and is skipped if that folder is absent.
