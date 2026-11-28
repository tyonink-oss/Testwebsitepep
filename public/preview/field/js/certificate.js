/*
 * Certificate page.
 *  - the interactive chromatogram, linked to the integrated-peak table
 *  - "Check again in this browser": the real verification, step by step, with WebCrypto.
 *    Nothing here is staged: each line appears when that step has actually finished.
 */
import { mountChart } from './chart.js';

const $ = (s, r) => (r || document).querySelector(s);

const dataEl = $('#chrom-data'), chartEl = $('[data-chart]');
if (dataEl && chartEl) {
  mountChart(chartEl, JSON.parse(dataEl.textContent), { id: 'cert-chart', rows: document.querySelectorAll('[data-peak-row]') });
}

/* ---------- verification in the browser ---------- */
const box = $('[data-recheck]');
if (box && window.crypto && crypto.subtle && window.fetch) {
  const run = $('[data-recheck-run]', box), list = $('[data-recheck-steps]', box), sum = $('[data-recheck-sum]', box);
  const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  const b64 = (s) => Uint8Array.from(atob(s.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  const paint = () => new Promise((r) => requestAnimationFrame(() => r()));
  const set = (name, cls, text) => {
    const li = $('[data-step="' + name + '"]', list);
    li.className = cls;
    $('[data-res]', li).textContent = text || '';
  };
  run.hidden = false;

  run.addEventListener('click', async () => {
    if (run.getAttribute('aria-busy') === 'true') return;
    run.setAttribute('aria-busy', 'true');
    list.hidden = false;
    sum.hidden = true;
    ['load', 'hash', 'key', 'verify'].forEach((n) => set(n, '', ''));
    const t0 = performance.now();
    let step = 'load', allOk = true;
    try {
      const rec = await (await fetch(box.dataset.record, { cache: 'no-store' })).json();
      const bytes = new TextEncoder().encode(rec.signed_payload);
      set('load', 'is-done', bytes.length.toLocaleString('en-GB') + ' bytes, revision ' + rec.revision);
      await paint();

      step = 'hash';
      const digest = hex(await crypto.subtle.digest('SHA-256', bytes));
      const hashOk = digest === box.dataset.hash;
      set('hash', hashOk ? 'is-done' : 'is-fail', digest.slice(0, 16) + '…' + digest.slice(-8) + (hashOk ? ' equals the hash printed on this certificate' : ' does not equal the hash printed on this certificate'));
      allOk = allOk && hashOk;
      await paint();

      step = 'key';
      const pem = await (await fetch('data/public-key.pem', { cache: 'no-store' })).text();
      const der = b64(pem.replace(/-----[A-Z ]+-----/g, ''));
      const keyId = hex(await crypto.subtle.digest('SHA-256', der)).slice(0, 16);
      const keyOk = keyId === box.dataset.keyId;
      set('key', keyOk ? 'is-done' : 'is-fail', 'Key ' + keyId + (keyOk ? ', the key named on this certificate' : ', not the key named on this certificate'));
      allOk = allOk && keyOk;
      await paint();

      step = 'verify';
      let sigOk;
      try {
        const key = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']);
        sigOk = await crypto.subtle.verify({ name: 'Ed25519' }, key, b64(rec.signature_base64), bytes);
      } catch (e) {
        set('verify', 'is-fail', 'This browser cannot verify Ed25519 signatures. The hash above was still compared.');
        throw Object.assign(new Error('unsupported'), { handled: true });
      }
      set('verify', sigOk ? 'is-done' : 'is-fail', sigOk ? 'Valid: the signature fits these exact bytes' : 'Not valid');
      allOk = allOk && sigOk;

      const now = new Date(), ms = Math.max(1, Math.round(performance.now() - t0));
      const hh = (n) => String(n).padStart(2, '0');
      sum.textContent = (allOk ? 'Signature valid. ' : 'The check failed. ') + 'Checked in this browser at ' + hh(now.getUTCHours()) + ':' + hh(now.getUTCMinutes()) + ':' + hh(now.getUTCSeconds()) + ' UTC, in ' + ms + ' ms.';
      sum.hidden = false;
    } catch (e) {
      if (!e.handled) set(step, 'is-fail', 'Could not be completed (' + (e.message || 'network error') + ').');
    }
    run.removeAttribute('aria-busy');
    run.textContent = 'Check once more';
  });
}
