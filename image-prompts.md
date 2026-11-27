# Image prompt for ChatGPT / Higgsfield

Paste everything in the block below into ChatGPT as one message. It produces the six photographs the
site has slots for. Save each result under the exact filename given and put it in `public/img/site/`.
The site picks the files up automatically; until a file exists it shows a technical drawing instead.

```
You are generating a set of 6 photographs for the website of an independent analytical testing
laboratory. Use Higgsfield (or your built-in image generator) and create each image separately.
All six must look like they come from the same photo shoot.

SHARED STYLE (applies to every image)
- Photorealistic studio photography, not a 3D render and not an illustration.
- Environment: near-black graphite (#050707), matte dark surfaces, dark anodised metal.
- Lighting: cold neutral key light from the side, deep shadows, one thin accent of
  international-orange light (#FF5A1F) as a rim light or a reflection. Orange is the only colour.
- Camera: 85 mm macro look, shallow depth of field, fine film grain, crisp glass reflections,
  slightly high contrast.
- Composition: calm, precise, a lot of empty dark space around the subject so text can be
  placed over it later.
- Strictly forbidden: people, faces, hands, any text, letters, numbers, logos, brand names,
  readable labels, syringes, needles, pills, purple or blue neon, glow effects, lens flares,
  smoke, floating particles, sci-fi holograms.
- All labels and caps must be completely blank.

IMAGE 1 - save as hero-vial.jpg - aspect ratio 4:5 (portrait), at least 1600 x 2000 px
A single small sealed glass serum vial with a compact white lyophilised powder cake at the
bottom, aluminium crimp seal and a blank flip-off cap. It stands on a dark anodised metal plate
with fine engraved measurement lines. Orange rim light along one edge of the glass. Subject in
the lower two thirds, empty dark space above.

IMAGE 2 - save as lab-hplc.jpg - aspect ratio 16:10 (landscape), at least 2400 x 1500 px
Close-up of a liquid chromatography system: an autosampler tray with neat rows of small clear
and amber glass vials, stainless steel capillary tubing and fittings, a steel column in its
holder, dark instrument housing. One orange status light reflected in the steel.

IMAGE 3 - save as lab-lcms.jpg - aspect ratio 16:10 (landscape), at least 2400 x 1500 px
Detail of a mass spectrometer ion source: polished steel cone, small glass window, a fine
capillary needle pointing at the inlet, dark housing. Clean and precise. A soft orange
reflection on the polished metal.

IMAGE 4 - save as lab-bench.jpg - aspect ratio 16:10 (landscape), at least 2400 x 1500 px
A dark laboratory bench with a metal rack of small glass vials in sharp focus, a precision
pipette lying beside it, and an analytical balance out of focus in the background. Orderly and
minimal, nothing else on the bench.

IMAGE 5 - save as sample-packaging.jpg - aspect ratio 4:3 (landscape), at least 2000 x 1500 px
An open small padded shipping box with a black foam insert holding one sealed glass vial
upright. Beside it a blank white card. Three-quarter view from above on a dark surface. The
orange accent is a thin strip of tape on the edge of the box.

IMAGE 6 - save as lab-endotoxin.jpg - aspect ratio 4:3 (landscape), at least 2000 x 1500 px
A clear 96-well microplate with pale yellow liquid in some of the wells, lit from below, on a
dark surface. A rack of pipette tips beside it, slightly out of focus.

After generating, check each image against the forbidden list. If any image contains text,
a logo, a hand or a second colour besides orange, regenerate that image. Deliver the six images
as JPG, named exactly as specified.
```

## Where the images appear

| File | Used on |
|---|---|
| `hero-vial.jpg` | Home page hero, behind the 3D vial model |
| `lab-hplc.jpg` | Method page, HPLC-UV section; home "how it works" |
| `lab-lcms.jpg` | Method page, LC-MS section |
| `lab-bench.jpg` | About page |
| `sample-packaging.jpg` | "Send your sample" page and the shipping instructions on the order page |
| `lab-endotoxin.jpg` | Method page, endotoxin section |
