# Images

Nothing on the site was taken from another website.

## Photographs

All photographs were generated for this project with an image model (through Higgsfield), in one neutral
studio style. They are in `public/img/site/`. Replace a file under the same name and the site uses the new one.

| File | Shown on |
|---|---|
| `vial-cutout.webp` | Home page hero and the test page (glass vial on a transparent background) |
| `n-vial.jpg`, `n-vials.jpg`, `n-capsules.jpg`, `n-tablets.jpg`, `n-oil.jpg`, `n-blind.jpg` | Small pictures in test lists, cart, orders and reports, chosen by the kind of test |
| `tray-dark.jpg` | "How it works" and the blind-screening tile on the home page, sign-in pages (shown in greyscale) |
| `hands-lab.jpg`, `instruments.jpg` | "The lab" on the home page and the Method page |
| `shipping.jpg` | "Send your sample" page and the shipping step of an order |
| `method-hplc.jpg` | Method page, "HPLC-UV purity and content" card |
| `method-lcms.jpg` | Method page, "LC-MS identity" card |
| `method-screening.jpg` | Method page, "LC-MS contamination screening" card |
| `method-endotoxin.jpg` | Method page, "Endotoxin (LAL)" card |
| `about-bench.jpg` | About page, below the introduction |

The five files above were added later, generated with Higgsfield, model GPT Image 2.6 (`gpt_image_2_6`, high
quality, 2k), then resized and saved without metadata. What each prompt asked for:

| File | Prompt in one line |
|---|---|
| `method-hplc.jpg` | A plain steel HPLC column with tubing and fittings in the open column compartment of a light grey instrument, daylight, no text |
| `method-lcms.jpg` | Close-up of a stainless-steel electrospray ion source on a mass spectrometer, grey and charcoal panels, daylight, no text |
| `method-screening.jpg` | A white-gloved hand pipetting a clear liquid into a small glass vial beside a rack of grey-capped autosampler vials, no face, no text |
| `method-endotoxin.jpg` | A plain clear microplate, some wells pale yellow (as in a chromogenic endotoxin assay), on a white bench, no markings, no text |
| `about-bench.jpg` | A wide, calm, empty laboratory bench with a few pieces of clear glassware by a window with soft daylight, no text |

These are illustrations, not photographs of the actual laboratory. Replace `hands-lab.jpg`,
`instruments.jpg`, the four `method-*.jpg` files and `about-bench.jpg` with real photographs of the laboratory
before opening the service, or remove them.

## Sharing image and app icons (rendered from HTML)

These contain no AI imagery of their own. They were rendered with Playwright (Chromium) from a small HTML page
that uses the logo, the mark, `vial-cutout.webp` and the Geist font.

| File | Shown on | Made from |
|---|---|---|
| `og.jpg` (1200 x 630) | Link previews of every page and report (`og:image`, `twitter:card`) | Paper background, `logo.svg`, the headline "See what's inside.", the line "Independent lab testing. Signed, verifiable reports." and `vial-cutout.webp` |
| `apple-touch-icon.png` (180 x 180) | Home-screen icon on iPhone and iPad | `mark.svg` on the paper colour, with the margin iOS needs for its rounded corners |
| `favicon-32.png` (32 x 32) | Browser tab, where the SVG favicon is not supported | `mark.svg`, transparent background |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | Web app manifest (`public/site.webmanifest`) | `mark.svg` on the paper colour; the maskable one keeps the mark inside the safe zone |

To change them, replace the files under the same names (same pixel sizes). The manifest names the brand as
"Vialidated" and uses the paper colour `#f5f6f3`; change `public/site.webmanifest` too if either changes.

## Logo

`logo.svg`, `logo-light.svg`, `mark.svg` and `favicon.svg` in `public/img/site/`, and the inline version in
`src/views/partials/logo.njk`. The mark was generated as a vector for this project and redrawn in the
site's colours. The PDF draws the same paths (`src/pdf.js`).

## Drawn from data

| Asset | Where |
|---|---|
| Chromatogram | generated per report from its data (`src/chromatogram.js`) |
| QR code | `src/qr.js`, on the report page and in the PDF |
| Icons | Lucide (ISC licence), inlined by `src/icons.js` |

## Fonts (self-hosted from npm packages, SIL Open Font License)

Geist (text and headings) and Geist Mono (order IDs, keys and measured values), via the `@fontsource` packages.

## When you add photographs

Record each one here: filename, where it came from (own photo, AI-generated, stock licence) and the licence.
Photographs copied from other laboratories or shops are their property; do not use them.
