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

These are illustrations, not photographs of the actual laboratory. Replace `hands-lab.jpg` and
`instruments.jpg` with real photographs of the laboratory before opening the service, or remove the section.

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
