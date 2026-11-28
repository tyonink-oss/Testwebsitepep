// Certificate page. The chart (pen, reading cursor, scale switch, link to the peak table) and the check
// that runs in the visitor's own browser: fetch the signed record and the public key, hash, verify the
// Ed25519 signature with WebCrypto, compare the figures on the page with the signed ones. Each line of
// the check list turns when its step has really finished; nothing is timed for effect.

import { $, $$ } from './site.js';
import { createChart } from './chart.js';
import { reducedMotion } from './motion.js';

const NNBSP = ' ';
const data = JSON.parse($('#chrom-data').textContent);

// ---- chart ---------------------------------------------------------------------------------------------
(function chartBlock() {
  const fig = $('[data-chart]'); if (!fig) return;
  const plot = $('[data-plot]', fig), out = { t: $('[data-r="t"]', fig), v: $('[data-r="v"]', fig), p: $('[data-r="p"]', fig) };
  const rows = $$('[data-peaks] tbody tr');
  const mark = (i) => rows.forEach((r, k) => r.classList.toggle('is-active', k === i));
  const chart = createChart(plot, data, {
    progress: reducedMotion() ? 1 : 0,
    onRead({ t, v, peak, index, source }) {
      out.t.textContent = t.toFixed(2) + NNBSP + 'min';
      out.v.textContent = v.toFixed(1) + NNBSP + 'mAU';
      out.p.textContent = peak.name + ' ';
      const sm = document.createElement('small'); sm.textContent = peak.area_pct.toFixed(2) + NNBSP + '% area'; out.p.appendChild(sm);
      plot.setAttribute('aria-valuenow', t.toFixed(2));
      plot.setAttribute('aria-valuetext', `${t.toFixed(2)} minutes, ${v.toFixed(1)} mAU, nearest peak ${peak.name} ${peak.area_pct.toFixed(2)} % area`);
      // the table follows the cursor only while the cursor is on a peak
      mark(Math.abs(peak.rt - t) <= 0.3 || source === 'table' ? index : -1);
    },
    onDrawn() { chart.toPeak(chart.mainPeak, 'table'); },
  });
  $$('[data-zoom]', fig).forEach((b) => b.addEventListener('click', () => {
    $$('[data-zoom]', fig).forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    chart.setZoom(+b.dataset.zoom);
  }));
  rows.forEach((r, i) => {
    const go = () => chart.toPeak(i, 'table');
    r.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') go(); });
    r.addEventListener('click', go);
    r.addEventListener('focus', go);
    r.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); plot.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' }); } });
  });
  window.addEventListener('beforeprint', () => chart.setProgress(1));
  if (reducedMotion() || !('IntersectionObserver' in window)) { chart.setProgress(1); chart.toPeak(chart.mainPeak, 'table'); return; }
  const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); chart.play(); } }, { threshold: 0.3 });
  io.observe(plot);
})();

// ---- verification in this browser -------------------------------------------------------------------
(function verifyBlock() {
  const cert = $('[data-cert]'), list = $('[data-checks]'); if (!cert || !list) return;
  const live = $('[data-sig-live]'), when = $('[data-verify-when]'), btn = $('[data-verify]');
  const item = (k) => $(`[data-check="${k}"]`, list);
  const set = (k, state, text) => { const li = item(k); li.classList.remove('is-ok', 'is-bad', 'is-skip'); if (state) li.classList.add('is-' + state); $('.checks__out', li).textContent = text || ''; };
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const dig = (path, obj) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const clock = () => new Date().toISOString().slice(11, 19) + ' UTC';

  async function run() {
    ['fetch', 'hash', 'sig', 'page'].forEach((k) => set(k, null, ''));
    live.classList.remove('is-in'); when.textContent = '';
    btn.setAttribute('aria-busy', 'true');
    let ok = false;
    try {
      // 1. the record, exactly as the laboratory serves it
      const res = await fetch(cert.dataset.record, { cache: 'no-store' });
      if (!res.ok) throw new Error('fetch');
      const rec = await res.json();
      const bytes = new TextEncoder().encode(rec.signed_payload);
      set('fetch', 'ok', `${bytes.length.toLocaleString('en-US').replace(/,/g, NNBSP)} bytes, revision ${rec.revision}`);

      // 2. hash
      const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
      const printed = $('[data-hash]').textContent.trim();
      if (sha !== rec.sha256 || sha !== printed) { set('hash', 'bad', 'The hash of the record differs from the printed hash.'); throw new Error('hash'); }
      set('hash', 'ok', sha.slice(0, 16) + '…' + sha.slice(-8));

      // 3. signature, with the key fetched separately from the record
      const pem = await (await fetch(cert.dataset.key, { cache: 'no-store' })).text();
      const der = b64(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
      const keyId = hex(await crypto.subtle.digest('SHA-256', der)).slice(0, 16);
      let valid;
      try {
        const key = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']);
        valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, b64(rec.signature_base64), bytes);
      } catch (e) {
        set('sig', 'skip', 'This browser has no Ed25519 in WebCrypto. The hash check above still holds; the signature can be verified with the files under Documents.');
        throw new Error('unsupported');
      }
      if (!valid || keyId !== $('[data-keyid]').textContent.trim()) { set('sig', 'bad', 'The signature does not verify.'); throw new Error('sig'); }
      set('sig', 'ok', `key ${keyId}`);

      // 4. what is printed on this page against what was signed
      const payload = JSON.parse(rec.signed_payload);
      const fields = $$('[data-signed]');
      const wrong = fields.filter((n) => Number(dig(n.dataset.signed, payload)).toFixed(+n.dataset.digits) !== n.firstChild.textContent.trim());
      if (wrong.length || payload.id !== cert.dataset.id) { set('page', 'bad', 'A figure on this page differs from the signed record.'); throw new Error('page'); }
      set('page', 'ok', `${fields.length} figures compared`);
      ok = true;
    } catch (e) {
      if (e.message === 'fetch') set('fetch', 'bad', 'The record could not be fetched.');
    }
    btn.removeAttribute('aria-busy');
    const at = clock();
    when.textContent = ok ? `Checked at ${at}.` : `Check not completed, ${at}.`;
    if (ok) { live.textContent = `Checked again in this browser at ${at}: valid.`; live.classList.add('is-in'); }
  }
  btn.addEventListener('click', run);
  run();
})();
