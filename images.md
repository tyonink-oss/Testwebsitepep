# Images

The site ships without photographs. Every image slot has a fixed filename; when the file is missing the
page falls back to a drawing (the rotating vial model on the home page) or simply leaves the slot out.
Nothing on the site was taken from another website.

## Slots

Put the files in `public/img/site/` (in git / in the Docker image) or upload them to `data/uploads/site/`
on the server (wins over the first location). Accepted: `.jpg`, `.jpeg`, `.webp`, `.png`. Replacing a
file under the same name replaces the image 1:1; no code or template change is needed.

| Filename (without extension) | Format | Shown on | Status |
|---|---|---|---|
| `hero-vial` | 4:5 portrait, 1600 x 2000 or larger | Home page hero, behind the 3D vial model (drawn at 34 % opacity) | empty: 3D model only |
| `lab-hplc` | 16:10, 2400 x 1500 or larger | Method page, HPLC-UV block | empty |
| `lab-lcms` | 16:10, 2400 x 1500 or larger | Method page, LC-MS block | empty |
| `lab-endotoxin` | 4:3, 2000 x 1500 or larger | Method page, endotoxin block | empty |
| `lab-bench` | 16:10, 2400 x 1500 or larger | About page | empty |
| `sample-packaging` | 4:3, 2000 x 1500 or larger | "Send your sample" page and the shipping instructions on the order page | empty |

A ready-to-paste prompt that produces all six in one consistent style is in `image-prompts.md`.

## Drawn assets (part of the code, no source to credit)

| Asset | Where |
|---|---|
| Brand mark (corner brackets with a square) | `src/views/layout.njk`, `public/img/site/favicon.svg`, PDF header and seal in `src/pdf.js` |
| Rotating wireframe vial | canvas drawing in `public/js/site.js` |
| Chromatogram, gauge rings, record fingerprint, m/z axis | generated per certificate from its data (`src/chromatogram.js`, `src/routes/verify.js`) |
| Certificate seal and QR code | vector drawing in `src/pdf.js`, `src/qr.js` |

## Fonts (self-hosted from npm packages, SIL Open Font License)

Archivo (headings), Geist and Geist Mono (text and data), Doto (dot-matrix numerals), via the `@fontsource` packages.

## When you add photographs

Record each one here: filename, where it came from (own photo, AI-generated, stock licence) and the licence.
Photographs copied from other laboratories or shops are their property; do not use them.
