'use strict';
// Seed catalog of analyses. Identifiers (CAS, formula, average molecular weight) are public reference
// data; where an identifier is not certain it is left empty instead of guessed. Prices in US cents.

const categories = [
  { slug: 'glp-1', name: 'GLP-1 & Incretins', blurb: 'Single, dual and triple incretin-receptor agonists: identity, purity and content per vial.' },
  { slug: 'healing-recovery', name: 'Healing & Recovery', blurb: 'Repair and immune-modulating peptides, including the common multi-peptide blends.' },
  { slug: 'growth-hormone-axis', name: 'Growth Hormone Axis', blurb: 'GHRH analogues, secretagogues, growth-hormone fragments and recombinant proteins.' },
  { slug: 'cognition', name: 'Cognition & Neuro', blurb: 'Neuropeptide analogues and their acetylated and amidated variants.' },
  { slug: 'bioregulators', name: 'Bioregulators', blurb: 'Short di-, tri- and tetrapeptides of the Khavinson series.' },
  { slug: 'skin-sexual-health', name: 'Skin & Melanocortins', blurb: 'Copper peptides, melanocortin agonists, kisspeptin and oxytocin.' },
  { slug: 'metabolic-longevity', name: 'Metabolic & Longevity', blurb: 'Mitochondrial peptides, cofactors and small-molecule metabolic research compounds.' },
  { slug: 'sarms', name: 'SARMs & Related', blurb: 'Selective androgen receptor modulators, PPAR agonists and related research compounds.' },
  { slug: 'pharmaceutical', name: 'Pharmaceutical Actives', blurb: 'PDE5 inhibitors, SERMs, dopamine agonists, thyroid hormones and gonadotropins.' },
  { slug: 'anabolic-steroids', name: 'Anabolic Steroids', blurb: 'Identity and concentration of androgenic-anabolic steroids in oils, tablets and raw powders.' },
  { slug: 'blind-screening', name: 'Blind Screenings', blurb: 'Unknown or unlabelled material: we identify what is in the sample before quantifying it.' },
];

// T(category, name, cas, formula, mw, priceUSD, summary, extra)
const T = (category, name, cas, formula, mw, price, summary, extra = {}) => ({ category, name, cas, formula, mw, price: price * 100, summary, kind: 'substance', ...extra });
const PEP = 'peptide', SM = 'small', PROT = 'protein', OIL = 'steroid';

const tests = [
  // ---- GLP-1 & incretins ----
  T('glp-1', 'Semaglutide', '910463-68-2', 'C187H291N45O59', 4113.58, 175, 'Acylated GLP-1(7–37) analogue with a C18 diacid side chain.', { cls: PEP }),
  T('glp-1', 'Tirzepatide', '2023788-19-2', 'C225H348N48O68', 4813.45, 175, 'Dual GIP and GLP-1 receptor agonist, 39 residues, C20 diacid side chain.', { cls: PEP }),
  T('glp-1', 'Retatrutide', '2381089-83-2', 'C221H342N46O68', 4731.33, 175, 'Triple GIP, GLP-1 and glucagon receptor agonist.', { cls: PEP }),
  T('glp-1', 'Cagrilintide', '1415456-99-3', 'C194H312N54O59S2', 4409.01, 175, 'Long-acting acylated amylin analogue.', { cls: PEP }),
  T('glp-1', 'Cagrilintide + Semaglutide', '', '', null, 260, 'CagriSema blend: both peptides identified and quantified separately.', { kind: 'blend', cls: PEP, aka: 'CagriSema' }),
  T('glp-1', 'Survodutide', '', 'C192H289N47O61', 4231.63, 185, 'Dual glucagon and GLP-1 receptor agonist (BI 456906).', { cls: PEP }),
  T('glp-1', 'Mazdutide', '', '', 4563.06, 185, 'Oxyntomodulin analogue, dual GLP-1 and glucagon receptor agonist.', { cls: PEP }),
  T('glp-1', 'Liraglutide', '204656-20-2', 'C172H265N43O51', 3751.20, 165, 'Palmitoylated GLP-1(7–37) analogue.', { cls: PEP }),

  // ---- Healing & recovery ----
  T('healing-recovery', 'BPC-157', '137525-51-0', 'C62H98N16O22', 1419.53, 115, 'Synthetic pentadecapeptide, acetate salt.', { cls: PEP }),
  T('healing-recovery', 'BPC-157 Arginate', '', 'C62H98N16O22', 1419.53, 125, 'Arginine salt form of BPC-157; counter-ion confirmed.', { cls: PEP, aka: 'Arg-BPC-157' }),
  T('healing-recovery', 'TB-500', '77591-33-4', 'C212H350N56O78S', 4963.44, 145, 'Thymosin β4, 43 residues; the 17–23 fragment is reported if that is what the vial contains.', { cls: PEP, aka: 'Thymosin beta-4, TB4' }),
  T('healing-recovery', 'BPC-157 + TB-500', '', '', null, 215, 'Two-peptide blend: each component identified and quantified.', { kind: 'blend', cls: PEP }),
  T('healing-recovery', 'Glow Blend', '', '', null, 265, 'GHK-Cu, TB-500 and BPC-157 in one vial, quantified individually.', { kind: 'blend', cls: PEP, aka: 'GHK-Cu + TB-500 + BPC-157' }),
  T('healing-recovery', 'Klow Blend', '', '', null, 295, 'GHK-Cu, TB-500, BPC-157 and KPV in one vial, quantified individually.', { kind: 'blend', cls: PEP, aka: 'GHK-Cu + TB-500 + BPC-157 + KPV' }),
  T('healing-recovery', 'KPV', '67727-97-3', 'C16H30N4O4', 342.43, 105, 'C-terminal tripeptide of α-MSH.', { cls: PEP }),
  T('healing-recovery', 'LL-37', '154947-66-7', 'C205H340N60O53', 4493.33, 150, 'Human cathelicidin antimicrobial peptide, 37 residues.', { cls: PEP }),
  T('healing-recovery', 'Thymosin Alpha-1', '62304-98-7', 'C129H215N33O55', 3108.28, 140, 'N-acetylated 28-residue thymic peptide.', { cls: PEP }),
  T('healing-recovery', 'Thymosin Alpha-1 / Thymalin / Thymulin', '', '', null, 280, 'Thymic peptide blend: components identified and quantified.', { kind: 'blend', cls: PEP }),
  T('healing-recovery', 'ARA-290', '1208243-50-8', 'C51H84N16O21', 1257.31, 125, 'Erythropoietin-derived undecapeptide (cibinetide).', { cls: PEP }),
  T('healing-recovery', 'VIP', '40077-57-4', 'C147H238N44O42S', 3325.80, 145, 'Vasoactive intestinal peptide, 28 residues.', { cls: PEP, aka: 'Aviptadil' }),

  // ---- Growth hormone axis ----
  T('growth-hormone-axis', 'Ipamorelin', '170851-70-4', 'C38H49N9O5', 711.85, 105, 'Selective pentapeptide ghrelin-receptor agonist.', { cls: PEP }),
  T('growth-hormone-axis', 'CJC-1295 with DAC', '863288-34-0', 'C165H269N47O46', 3647.19, 145, 'Tetrasubstituted GHRH(1–29) with a maleimido drug-affinity complex.', { cls: PEP }),
  T('growth-hormone-axis', 'CJC-1295 without DAC', '', 'C152H252N44O42', 3367.90, 135, 'Mod GRF 1-29, tetrasubstituted GHRH(1–29).', { cls: PEP, aka: 'Mod GRF 1-29' }),
  T('growth-hormone-axis', 'CJC-1295 DAC + Ipamorelin', '', '', null, 225, 'Two-peptide blend: each component identified and quantified.', { kind: 'blend', cls: PEP }),
  T('growth-hormone-axis', 'CJC-1295 no DAC + Ipamorelin', '', '', null, 215, 'Two-peptide blend: each component identified and quantified.', { kind: 'blend', cls: PEP }),
  T('growth-hormone-axis', 'Tesamorelin', '218949-48-5', 'C221H366N72O67S', 5135.86, 155, 'trans-3-Hexenoyl GHRH(1–44) amide.', { cls: PEP }),
  T('growth-hormone-axis', 'Tesamorelin + Ipamorelin', '', '', null, 235, 'Two-peptide blend: each component identified and quantified.', { kind: 'blend', cls: PEP }),
  T('growth-hormone-axis', 'Sermorelin', '86168-78-7', 'C149H246N44O42S', 3357.88, 135, 'GHRH(1–29) amide.', { cls: PEP }),
  T('growth-hormone-axis', 'AOD-9604', '221231-10-3', 'C78H123N23O23S2', 1815.08, 120, 'Modified hGH fragment 177–191; the unmodified 176–191 fragment is distinguished by mass.', { cls: PEP, aka: 'rHGH fragment 176-191' }),
  T('growth-hormone-axis', 'MGF', '', 'C121H200N42O39', 2867.14, 140, 'Mechano growth factor E-domain peptide, 24 residues.', { cls: PEP }),
  T('growth-hormone-axis', 'Human Growth Hormone', '12629-01-5', 'C990H1528N262O300S7', 22124.0, 240, 'Recombinant somatropin, 191 residues: intact mass, dimer and aggregate content, IU per vial.', { cls: PROT, aka: 'HGH, Somatropin' }),
  T('growth-hormone-axis', 'MK-677', '159634-47-6', 'C27H36N4O5S', 528.66, 110, 'Ibutamoren, non-peptide ghrelin-receptor agonist.', { cls: SM, aka: 'Ibutamoren' }),

  // ---- Cognition & neuro ----
  T('cognition', 'Semax', '80714-61-0', 'C37H51N9O10S', 813.92, 105, 'Heptapeptide analogue of ACTH(4–10).', { cls: PEP }),
  T('cognition', 'N-Acetyl Semax Amidate', '', 'C39H54N10O10S', 854.97, 115, 'Terminally capped Semax; capping confirmed by mass.', { cls: PEP }),
  T('cognition', 'Selank', '129954-34-3', 'C33H57N11O9', 751.87, 105, 'Heptapeptide analogue of tuftsin.', { cls: PEP }),
  T('cognition', 'N-Acetyl Selank Amidate', '', 'C35H60N12O9', 792.92, 115, 'Terminally capped Selank; capping confirmed by mass.', { cls: PEP }),
  T('cognition', 'P-21', '', '', null, 135, 'Adamantane-modified CNTF-derived tetrapeptide (P021).', { cls: PEP, aka: 'P021' }),
  T('cognition', 'DSIP', '62568-57-4', 'C35H48N10O15', 848.81, 105, 'Delta sleep-inducing nonapeptide.', { cls: PEP }),
  T('cognition', 'PE-22-28', '', 'C35H55N11O9', 773.89, 115, 'Seven-residue spadin analogue.', { cls: PEP }),
  T('cognition', 'Dihexa', '1401708-83-5', 'C27H44N4O5', 504.66, 115, 'Angiotensin IV-derived oligopeptide.', { cls: PEP }),

  // ---- Bioregulators ----
  T('bioregulators', 'Epithalon', '307297-39-8', 'C14H22N4O9', 390.35, 100, 'Tetrapeptide Ala-Glu-Asp-Gly.', { cls: PEP, aka: 'Epitalon' }),
  T('bioregulators', 'N-Acetyl Epithalon Amidate', '', 'C16H25N5O9', 431.40, 110, 'Terminally capped Epithalon; capping confirmed by mass.', { cls: PEP }),
  T('bioregulators', 'Pinealon', '', 'C15H26N6O8', 418.40, 100, 'Tripeptide Glu-Asp-Arg.', { cls: PEP }),
  T('bioregulators', 'Cortagen', '', 'C17H26N4O9', 430.41, 100, 'Tetrapeptide Ala-Glu-Asp-Pro.', { cls: PEP }),
  T('bioregulators', 'Crystagen', '', 'C14H21N3O8', 359.33, 100, 'Tripeptide Glu-Asp-Pro.', { cls: PEP }),
  T('bioregulators', 'Chonluten', '', 'C11H17N3O8', 319.27, 100, 'Tripeptide Glu-Asp-Gly.', { cls: PEP }),
  T('bioregulators', 'Pancragen', '', 'C26H36N6O9', 576.60, 100, 'Tetrapeptide Lys-Glu-Asp-Trp.', { cls: PEP }),
  T('bioregulators', 'Testagen', '', 'C17H29N5O9', 447.44, 100, 'Tetrapeptide Lys-Glu-Asp-Gly.', { cls: PEP }),

  // ---- Skin & melanocortins ----
  T('skin-sexual-health', 'GHK-Cu', '89030-95-5', 'C14H22CuN6O4', 401.91, 110, 'Copper(II) complex of Gly-His-Lys; peptide and copper content reported.', { cls: PEP }),
  T('skin-sexual-health', 'Melanotan I', '75921-69-6', 'C78H111N21O19', 1646.85, 120, 'Linear α-MSH analogue (afamelanotide).', { cls: PEP, aka: 'Melanotan-1, Afamelanotide' }),
  T('skin-sexual-health', 'Melanotan II', '121062-08-6', 'C50H69N15O9', 1024.18, 115, 'Cyclic melanocortin agonist.', { cls: PEP, aka: 'Melanotan-2' }),
  T('skin-sexual-health', 'PT-141', '189691-06-3', 'C50H68N14O10', 1025.18, 115, 'Bremelanotide; distinguished from Melanotan II by 1 Da and retention time.', { cls: PEP, aka: 'Bremelanotide' }),
  T('skin-sexual-health', 'Kisspeptin-10', '374675-21-5', 'C63H83N17O14', 1302.44, 120, 'C-terminal decapeptide of kisspeptin.', { cls: PEP, aka: 'Kisspeptin' }),
  T('skin-sexual-health', 'Oxytocin', '50-56-6', 'C43H66N12O12S2', 1007.19, 110, 'Cyclic nonapeptide; reduced and dimeric forms are reported if present.', { cls: PEP }),

  // ---- Metabolic & longevity ----
  T('metabolic-longevity', 'MOTS-c', '1627580-64-6', 'C101H152N28O22S2', 2174.62, 135, 'Mitochondrial-derived 16-residue peptide.', { cls: PEP }),
  T('metabolic-longevity', 'NAD+', '53-84-9', 'C21H27N7O14P2', 663.43, 105, 'β-Nicotinamide adenine dinucleotide; NADH and nicotinamide reported as degradation products.', { cls: SM }),
  T('metabolic-longevity', 'Glutathione', '70-18-8', 'C10H17N3O6S', 307.32, 100, 'Reduced L-glutathione; oxidised GSSG content reported.', { cls: SM }),
  T('metabolic-longevity', 'L-Carnitine', '541-15-1', 'C7H15NO3', 161.20, 95, 'Quaternary ammonium compound; concentration in mg/mL for liquids.', { cls: SM }),
  T('metabolic-longevity', '5-Amino-1MQ', '42464-96-0', 'C10H11N2', 159.21, 110, '5-Amino-1-methylquinolinium, NNMT inhibitor; counter-ion stated.', { cls: SM }),
  T('metabolic-longevity', 'SLU-PP-332', '303760-60-3', 'C18H14N2O2', 290.32, 115, 'Pan-ERR agonist research compound.', { cls: SM }),
  T('metabolic-longevity', 'BAM-15', '210302-17-3', 'C16H10F2N6O', 340.29, 115, 'Mitochondrial protonophore uncoupler.', { cls: SM }),
  T('metabolic-longevity', 'O-304', '', '', null, 125, 'Pan-AMPK activator research compound.', { cls: SM }),

  // ---- SARMs & related ----
  T('sarms', 'GW-501516', '317318-70-0', 'C21H18F3NO3S2', 453.50, 110, 'Cardarine, PPARδ agonist.', { cls: SM, aka: 'Cardarine' }),
  T('sarms', 'GW-0742', '317318-84-6', 'C21H17F4NO3S2', 471.49, 115, 'Fluorinated PPARδ agonist related to GW-501516.', { cls: SM }),
  T('sarms', 'LGD-3033', '', '', null, 120, 'Non-steroidal selective androgen receptor modulator.', { cls: SM }),
  T('sarms', 'RAD-150', '', 'C27H20ClN5O3', 497.93, 120, 'Benzoate ester of RAD-140 (TLB-150); free RAD-140 reported if present.', { cls: SM, aka: 'TLB-150' }),
  T('sarms', 'SR-9011', '1379686-29-9', 'C23H31ClN4O3S', 479.04, 115, 'Synthetic REV-ERB agonist.', { cls: SM }),
  T('sarms', 'RU-58841', '154992-24-2', 'C17H18F3N3O3', 369.34, 110, 'Non-steroidal topical antiandrogen.', { cls: SM }),

  // ---- Pharmaceutical actives ----
  T('pharmaceutical', 'Tadalafil', '171596-29-5', 'C22H19N3O4', 389.40, 100, 'PDE5 inhibitor; mg per tablet, capsule or mL.', { cls: SM }),
  T('pharmaceutical', 'Sildenafil', '139755-83-2', 'C22H30N6O4S', 474.58, 100, 'PDE5 inhibitor; reported as base, citrate stated.', { cls: SM }),
  T('pharmaceutical', 'Sildenafil + Tadalafil', '', '', null, 150, 'Combination product: both actives quantified.', { kind: 'blend', cls: SM }),
  T('pharmaceutical', 'Cabergoline', '81409-90-7', 'C26H37N5O2', 451.60, 115, 'Ergoline dopamine D2 agonist; low-dose tablets quantified by LC-MS.', { cls: SM }),
  T('pharmaceutical', 'Clomiphene', '911-45-5', 'C26H28ClNO', 405.96, 105, 'SERM; ratio of zuclomiphene to enclomiphene reported.', { cls: SM }),
  T('pharmaceutical', 'Enclomiphene', '15690-57-0', 'C26H28ClNO', 405.96, 115, 'trans-Isomer of clomiphene; isomeric purity reported.', { cls: SM }),
  T('pharmaceutical', 'Dutasteride', '164656-23-9', 'C27H30F6N2O2', 528.53, 110, 'Dual 5α-reductase inhibitor.', { cls: SM }),
  T('pharmaceutical', 'T3 (Liothyronine)', '6893-02-3', 'C15H12I3NO4', 650.97, 120, 'Triiodothyronine; microgram-level quantification by LC-MS.', { cls: SM, slug: 't3-liothyronine' }),
  T('pharmaceutical', 'T4 (Levothyroxine)', '51-48-9', 'C15H11I4NO4', 776.87, 120, 'Thyroxine; microgram-level quantification by LC-MS.', { cls: SM, slug: 't4-levothyroxine' }),
  T('pharmaceutical', 'HMG', '61489-71-2', '', null, 260, 'Human menopausal gonadotropin: FSH and LH activity by immunoassay.', { cls: PROT, aka: 'Menotropin' }),

  // ---- Anabolic steroids ----
  T('anabolic-steroids', 'Trestolone Enanthate', '', 'C26H40O3', 400.59, 110, 'MENT enanthate: identity and mg/mL in oil.', { cls: OIL, aka: 'MENT enanthate' }),
  T('anabolic-steroids', 'Trestolone Decanoate', '', 'C29H46O3', 442.67, 110, 'MENT decanoate: identity and mg/mL in oil.', { cls: OIL, aka: 'MENT decanoate' }),
  T('anabolic-steroids', 'Mibolerone', '3704-09-4', 'C20H30O2', 302.45, 115, '7α,17α-Dimethyl-19-nortestosterone; low-dose quantification.', { cls: OIL }),

  // ---- Blind screenings ----
  T('blind-screening', 'GLP-1 Blind Test', '', '', null, 190, 'Identifies whether a vial contains semaglutide, tirzepatide or retatrutide, then quantifies it.', { kind: 'blind', cls: PEP }),
  T('blind-screening', 'Blind Peptide Screening', '', '', null, 350, 'Unknown peptide: intact mass matched against the library of all peptides in this catalog.', { kind: 'blind', cls: PEP }),
  T('blind-screening', 'Blind Steroid Screening: Oil', '', '', null, 180, 'Unlabelled injectable oil: every steroid ester identified and quantified in mg/mL.', { kind: 'blind', cls: OIL, slug: 'blind-steroid-screening-oil' }),
  T('blind-screening', 'Blind Steroid Screening: Oral', '', '', null, 165, 'Unlabelled tablet or capsule: active identified and quantified per unit.', { kind: 'blind', cls: OIL, slug: 'blind-steroid-screening-oral' }),
  T('blind-screening', 'Blind Steroid Screening: Raw', '', '', null, 165, 'Unlabelled raw powder: identity and purity by HPLC against reference standards.', { kind: 'blind', cls: OIL, slug: 'blind-steroid-screening-raw' }),
  T('blind-screening', 'Blind Steroid Screening: ID Only', '', '', null, 95, 'Qualitative identification of the steroid present, without quantification.', { kind: 'blind', cls: OIL, slug: 'blind-steroid-screening-id-only' }),
  T('blind-screening', 'Blind SARMs Screening', '', '', null, 220, 'Unknown SARM product: compounds identified by LC-MS and quantified.', { kind: 'blind', cls: SM }),
  T('blind-screening', 'Estradiol Blind Screening', '', '', null, 140, 'Identifies the estradiol ester present and its concentration.', { kind: 'blind', cls: OIL }),
];

// Per-class method texts. {name} and {mw} are filled in per test.
const METHODS = {
  [PEP]: {
    method: 'HPLC-UV at 220 nm for purity and content; LC-MS (ESI+) for intact-mass identity',
    lod: 'Related impurities quantified from 0.05 % area. Mass accuracy ±1 Da on the deconvoluted average mass.',
    sample: '1 unopened vial, or at least 5 mg of lyophilised powder.',
    body: (t) => `${t.summary} Identity is confirmed by LC-MS: the measured intact mass is compared with the expected ${t.mw ? t.mw.toFixed(2) + ' Da' : 'mass of the declared compound'} across several charge states. Purity is reported as the main peak's share of the total UV signal at 220 nm, and content per vial is quantified against an external reference standard of known concentration.`,
  },
  [SM]: {
    method: 'HPLC-UV with diode-array detection for purity and content; LC-MS for identity',
    lod: 'Impurities quantified from 0.05 % area. Content reported to ±2 % relative.',
    sample: '30 mg of powder, 2 tablets or capsules, or 1 mL of solution.',
    body: (t) => `${t.summary} The compound is identified by its retention time and UV spectrum against a reference standard and by its mass${t.mw ? ` (expected ${t.mw.toFixed(2)} g/mol)` : ''} on LC-MS. Purity is reported as area % and content as milligrams per unit or per millilitre, quantified against an external standard.`,
  },
  [PROT]: {
    method: 'RP-HPLC and size-exclusion HPLC; LC-MS intact mass; immunoassay where activity is reported',
    lod: 'Dimer and high-molecular-weight aggregates quantified from 0.1 %.',
    sample: '1 unopened vial. Ship cold where possible; do not reconstitute.',
    body: (t) => `${t.summary} Because proteins degrade and aggregate, the report separates monomer, dimer and higher aggregates by size-exclusion chromatography in addition to reversed-phase purity, and states the measured content per vial.`,
  },
  [OIL]: {
    method: 'HPLC-UV against certified reference standards; GC-MS or LC-MS for identity',
    lod: 'Concentration reported to ±2 % relative; secondary steroids reported from 0.1 mg/mL.',
    sample: '1 mL of oil, 2 tablets or capsules, or 30 mg of raw powder.',
    body: (t) => `${t.summary} The steroid and its ester are identified by retention time and mass spectrum against reference standards. Concentration is reported in mg/mL for oils, mg per unit for orals and % purity for raw powders, together with any other steroids detected.`,
  },
};
// An identification-only screening names the compound and reports no amount.
const ID_ONLY = /id only/i;
const ID_LOD = 'Identification by retention time and mass spectrum against reference standards; no amount is reported.';
const BLEND_BODY = (t) => `${t.summary} Each declared component is separated chromatographically, confirmed by its intact mass and quantified against its own reference standard, so the report shows the actual ratio in the vial and not only a combined total.`;
const BLIND_BODY = (t) => `${t.summary} Nothing needs to be declared: the sample is screened first, the compounds found are identified by mass and retention time against reference standards${ID_ONLY.test(t.name) ? '' : ', and only then quantified'}. Anything unexpected in the sample is reported as well.`;

function describe(t) {
  const m = METHODS[t.cls] || METHODS[PEP];
  return {
    description: t.kind === 'blind' ? BLIND_BODY(t) : t.kind === 'blend' ? BLEND_BODY(t) : m.body(t),
    method: m.method, detection_limit: ID_ONLY.test(t.name) ? ID_LOD : m.lod, sample_requirement: m.sample,
    turnaround_days: t.cls === PROT || t.kind === 'blind' ? 7 : 5,
  };
}

const addons = [
  ['endotoxin', 'Endotoxin (LAL)', 'Bacterial endotoxin by kinetic chromogenic LAL, reported in EU/mg and EU/vial. Assay range 0.005–50 EU/mL.', 90],
  ['lcms-contamination', 'LC-MS contamination screening', 'Identifies impurities by their mass shift (oxidation, deamidation, truncations) and reports MS purity alongside UV purity.', 180],
  ['tfa', 'TFA analysis', 'Residual trifluoroacetate counter-ion quantified by ion chromatography, in % w/w.', 60],
  ['fentanyl', 'Fentanyl screening', 'Targeted LC-MS/MS screen for fentanyl and common analogues. Detection limit 1 ng per sample.', 45],
  ['sterility', 'Sterility testing', 'Membrane filtration and 14-day incubation in two media. Adds 14 days to the turnaround.', 150],
  ['heavy-metals', 'Heavy metals (As / Cd / Pb / Hg)', 'Arsenic, cadmium, lead and mercury by ICP-MS, reported in ppm.', 130],
  ['ph', 'pH measurement', 'pH of the reconstituted sample or of the supplied solution.', 25],
  ['variance', 'Variance testing', 'A second vial from the same lot is analysed to show vial-to-vial variation in content. Send two vials.', 95],
  ['chns', 'CHNS mass report', 'Elemental analysis for carbon, hydrogen, nitrogen and sulfur, used to determine net peptide content.', 140],
  ['mm-purity', 'Mass/mass purity format', 'Purity additionally stated as m/m against the weighed sample, not only as chromatographic area %.', 35],
  ['raw-data', 'Raw data', 'The instrument data files and integration report for your sample, as a download.', 30],
  ['rush', 'Rush (48 h)', 'Analysis starts the day the sample arrives; results within 48 hours of receipt. Not available with sterility testing.', 120],
].map(([slug, name, description, price], i) => ({ slug, name, description, price: price * 100, sort: i }));

module.exports = { categories, tests, addons, describe };
