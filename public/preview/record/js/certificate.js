import './site.js';
import { createChromatogram } from './chart.js';
import { reduce, ms } from './motion.js';

const data = JSON.parse(document.getElementById('chrom-data').textContent);

/* ---- chromatogram, linked to the peak table ---- */
const box = document.querySelector('[data-chrom]');
const rows = [...document.querySelectorAll('[data-peaks] tr[data-peak]')];
const light = (k) => rows.forEach((r, i) => r.classList.toggle('is-on', i === k));
if (box) {
  const q = (s) => box.querySelector(s);
  const mainRow = rows[data.peaks.findIndex((p) => p.is_main)];
  const chart = createChromatogram(q('.chrom-plot'), data, {
    reduce,
    readout: { rt: q('[data-read="rt"]'), sig: q('[data-read="sig"]'), peak: q('[data-read="peak"]') },
    onPeak: light,
    // when the pen has finished, the row of the main peak is shown once
    onDrawn: () => { if (mainRow) { mainRow.classList.add('is-on'); setTimeout(() => mainRow.classList.remove('is-on'), ms('--t-6')); } },
  });
  const buttons = [...box.querySelectorAll('.seg button')];
  buttons.forEach((b) => b.addEventListener('click', () => {
    buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    chart.setZoom(+b.dataset.zoom);
  }));
  rows.forEach((r, i) => {
    const on = () => { chart.mark(i); light(i); }, off = () => { chart.mark(-1); light(-1); };
    r.addEventListener('pointerenter', on); r.addEventListener('focus', on);
    r.addEventListener('pointerleave', off); r.addEventListener('blur', off);
  });
}

/* ---- the signature is checked again, here, with the published key ---- */
const cert = document.querySelector('[data-cert]');
const sig = document.querySelector('[data-sig]');
const log = document.querySelector('[data-checklog]');
const triggers = [...document.querySelectorAll('[data-verify]')];
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const two = (n) => String(n).padStart(2, '0');

async function check() {
  const items = [...log.children], state = sig.querySelector('[data-sig-state]'), when = sig.querySelector('[data-sig-when]');
  const label = (i, text) => { items[i].children[1].textContent = text; };
  items.forEach((li) => { li.className = ''; li.querySelector('.ms').textContent = ''; });
  triggers.forEach((b) => b.setAttribute('aria-busy', 'true'));
  sig.classList.remove('is-checked'); sig.classList.add('is-checking');
  let t0 = performance.now(), at = 0;
  const done = (i, text) => { items[i].classList.add('done'); label(i, text); const now = performance.now(); items[i].querySelector('.ms').textContent = `${Math.max(1, Math.round(now - t0))}\u00A0ms`; t0 = now; at = i + 1; };
  try {
    const rec = await (await fetch(cert.dataset.record, { cache: 'no-store' })).json();
    const text = new TextEncoder().encode(rec.signed_payload);
    done(0, `Signed record loaded: ${text.length.toLocaleString('en')} bytes`);
    if (hex(await crypto.subtle.digest('SHA-256', text)) !== rec.sha256) throw new Error('hash');
    done(1, 'SHA-256 of the text equals the published hash');
    const pem = await (await fetch(cert.dataset.key, { cache: 'no-store' })).text();
    const der = b64(pem.replace(/-----[^-]+-----|\s+/g, ''));
    const kid = hex(await crypto.subtle.digest('SHA-256', der)).slice(0, 16);
    if (kid !== rec.key_id) throw new Error('key');
    let key;
    try { key = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']); }
    catch (e) { e.unsupported = true; throw e; }
    done(2, `Public key loaded, key ID ${kid} as stated in the record`);
    if (!(await crypto.subtle.verify({ name: 'Ed25519' }, key, b64(rec.signature_base64), text))) throw new Error('signature');
    done(3, 'Ed25519 signature verifies over the text');
    const d = new Date();
    when.textContent = `Verified in this browser at ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} UTC with the published key ${kid}. The record is unchanged since issue.`;
    sig.classList.remove('is-checking', 'is-invalid'); sig.classList.add('is-checked');
  } catch (e) {
    sig.classList.remove('is-checking');
    if (e.unsupported || !(window.crypto && crypto.subtle)) {
      label(Math.min(at, 3), 'This browser cannot run an Ed25519 check. The check made when the page was produced stands.');
    } else if (['hash', 'key', 'signature'].includes(e.message)) {
      items[at].classList.add('fail');
      label(at, { hash: 'The hash of the record does not equal the published hash', key: 'The key does not match the key ID in the record', signature: 'The signature does not verify' }[e.message]);
      sig.classList.add('is-invalid');
      state.lastChild.textContent = 'Signature invalid';
      when.textContent = 'This record does not match what the laboratory signed. Do not rely on it.';
    } else {
      label(Math.min(at, 3), 'The record or the key could not be loaded just now. The check made when the page was produced stands.');
    }
  }
  triggers.forEach((b) => b.removeAttribute('aria-busy'));
}
if (cert && sig && log && window.crypto && crypto.subtle) {
  triggers.forEach((b) => { b.hidden = false; b.addEventListener('click', check); });
  check();
}
