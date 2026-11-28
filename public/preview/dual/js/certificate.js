// Certificate page: the chromatogram viewer, its link to the peak table, the running head,
// and the signature check that is repeated in the visitor's browser.
import './site.js';
import { createChrom, drawWhenSeen } from './chromatogram.js';
import { ms, reducedMotion } from './motion.js';
import { verifyRecord } from './verify.js';

const data = JSON.parse(document.getElementById('chrom-data').textContent);

// ---------- chromatogram ----------
const win = document.querySelector('.trace [data-chrom-window]');
const root = win.querySelector('.chrom');
const chrom = createChrom(root, data, { readout: { rt: win.querySelector('[data-read="rt"]'), signal: win.querySelector('[data-read="signal"]'), peak: win.querySelector('[data-read="peak"]') } });
const rows = [...document.querySelectorAll('[data-peaks] tr[data-peak]')];

chrom.onRead(({ peak }) => { for (const tr of rows) tr.classList.toggle('is-marked', !!peak && Number(tr.dataset.peak) === peak.rt); });
drawWhenSeen(root, chrom).then(() => chrom.readMain('auto'));
if (reducedMotion()) chrom.readMain('auto');

for (const btn of win.querySelectorAll('[data-scale-to]')) {
  btn.addEventListener('click', () => {
    chrom.setScale(Number(btn.dataset.scaleTo));
    for (const other of win.querySelectorAll('[data-scale-to]')) other.setAttribute('aria-pressed', String(other === btn));
  });
}

// table row -> plot
for (const tr of rows) {
  const rt = Number(tr.dataset.peak);
  const btn = tr.querySelector('[data-peak-btn]');
  tr.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') chrom.readPeak(rt, 'table'); });
  btn.addEventListener('focus', () => chrom.readPeak(rt, 'table'));
  btn.addEventListener('click', () => {
    chrom.readPeak(rt, 'table');
    const r = root.getBoundingClientRect();
    if (r.top < 60 || r.bottom > window.innerHeight) root.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
  });
}

// ---------- running head ----------
const headEl = document.querySelector('[data-cert-head]');
const running = document.querySelector('[data-running]');
if (headEl && running && 'IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => {
    const gone = !entry.isIntersecting && entry.boundingClientRect.bottom < 0;
    running.classList.toggle('is-shown', gone);
    running.setAttribute('aria-hidden', String(!gone));
  }).observe(headEl);
}

// ---------- the check, repeated here ----------
const box = document.querySelector('[data-verify]');
if (box && window.crypto && crypto.subtle) {
  const line = box.querySelector('[data-verify-line]');
  const toggle = box.querySelector('[data-verify-toggle]');
  const list = box.querySelector('[data-verify-steps]');
  const shown = [...document.querySelectorAll('[data-signed]')].map((el) => [el.dataset.signed, Number(el.dataset.value)]);
  const clock = () => new Date().toLocaleTimeString('en-GB', { hour12: false });
  let busy = false;

  const run = async () => {
    if (busy) return;
    busy = true;
    list.innerHTML = '';
    let ok = true, unknown = false, n = 0;
    try {
      for await (const step of verifyRecord(box.dataset.record, shown)) {
        n += 1;
        if (step.ok === false) ok = false;
        if (step.ok === null) unknown = true;
        const li = document.createElement('li');
        li.className = 'is-new';
        li.style.animationDelay = `${(n - 1) * ms('--stagger')}ms`;
        li.innerHTML = `<i class="tick${step.ok ? '' : ' tick--bad'}"></i><span${step.ok === false ? ' class="is-bad"' : ''}></span><span class="detail"></span>`;
        li.children[1].textContent = step.label + (step.ok === false ? ': it does not' : '');
        li.children[2].textContent = step.detail;
        list.appendChild(li);
      }
      line.classList.toggle('is-bad', !ok);
      line.textContent = !ok ? `Checked in this browser at ${clock()}: the record does not match. Do not rely on this page.`
        : unknown ? `Checked in this browser at ${clock()}: the hash matches. This browser cannot check the signature itself.`
          : `Checked again in this browser at ${clock()}: hash, key and signature match.`;
    } catch (e) {
      line.textContent = 'The check could not be repeated in this browser. The statement above is the laboratory server’s own check.';
    }
    const again = document.createElement('li');
    again.innerHTML = '<span></span><span class="run"><button class="textbtn" type="button">Run the check again</button></span>';
    again.querySelector('button').addEventListener('click', run);
    list.appendChild(again);
    line.hidden = false;
    line.classList.remove('is-new'); void line.offsetWidth; line.classList.add('is-new');
    toggle.hidden = false;
    busy = false;
  };
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Hide the check' : 'Show the check';
    list.hidden = !open;
  });
  run();
}
