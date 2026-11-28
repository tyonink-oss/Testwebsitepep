// Regression checks for the visual QA fixes: `node --disable-warning=ExperimentalWarning tests/visual.mjs`.
// Starts the server on a free port with its own data directory. The first part checks markup, stylesheets and
// form states over HTTP; the second part measures the rendered pages in Chromium when Playwright can be loaded
// (it is not a dependency of the site; without it those checks are skipped and say so).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-visual-'));
const ENV = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, BASE_URL: BASE, NODE_ENV: 'test', DOMAIN: '',
  ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-password-123', SEED_PLACEHOLDER_WALLETS: 'true', SMTP_HOST: '',
};

let passed = 0, failed = 0, skipped = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; results.push(`  ok    ${name}`); } else { failed++; results.push(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- colour helpers -------------------------------------------------------------------------
const hex = (h) => { h = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const rgb = (s) => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
const lastVar = (css, name) => { const all = [...css.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`, 'g'))]; return all.length ? all[all.length - 1][1] : ''; };

class Jar {
  constructor() { this.cookies = new Map(); }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async get(url) { const res = await fetch(BASE + url, { headers: { cookie: this.header() }, redirect: 'manual' }); this.store(res); return res; }
  async post(url, form = {}) {
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', origin: BASE }, body: new URLSearchParams(form), redirect: 'manual' });
    this.store(res); return res;
  }
}

// ---- start the app ------------------------------------------------------------------------
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }

let browser = null;
try {
  // ---- 1. stylesheets and tokens ----------------------------------------------------------
  const site = readFileSync(path.join(ROOT, 'public/css/site.css'), 'utf8');
  const theme = readFileSync(path.join(ROOT, 'public/css/theme.css'), 'utf8');
  const rule = (css, sel) => { const i = css.indexOf(sel + ' {'); return i < 0 ? '' : css.slice(i, css.indexOf('}', i) + 1); };
  check('visual-01: the sticky header has a solid paper background and a hairline at every width', /background: var\(--bg\)/.test(rule(site, '.top')) && /border-bottom: 1px solid var\(--line\)/.test(rule(site, '.top')) && !/color-mix\(in srgb, var\(--bg\) 88%/.test(site), rule(site, '.top'));
  check('visual-05: the focus ring does not change the corner radius', !/border-radius/.test(rule(site, ':focus-visible')), rule(site, ':focus-visible'));
  check('visual-03: dark surfaces switch the ring to the light tint', /\.foot, \.sum, \.paycard, \.howb, \.b\.dark, \.blindbar[^{]*\{ --ring: var\(--lime\); \}/.test(site) && /outline: 2px solid var\(--ring, var\(--ink\)\)/.test(site));
  check('visual-06: anchored sections and focused elements keep clear of the sticky header', /main > section\[id\][^{]*\{ scroll-margin-top: 96px; \}/.test(site));
  check('visual-09 / acc-09: the error flash uses the theme red', /\.flash\.error \{ background: var\(--red\); \}/.test(site) && !/\.flash\.error \{ background: #/.test(site));
  check('visual-14: the buy panel is only sticky on screens tall enough for it', !/position: sticky/.test(rule(site, '.buy')) && /@media \(min-height: 1600px\) \{ \.buy \{ position: sticky; top: 100px; \} \}/.test(site));
  check('visual-15: Geist Mono is declared at 600 and 700', /geist-mono-latin-600-normal\.woff2[^}]*font-weight: 600/.test(site) && /geist-mono-latin-700-normal\.woff2[^}]*font-weight: 700/.test(site));
  for (const w of [600, 700]) check(`visual-15: the Geist Mono ${w} file is served`, (await fetch(`${BASE}/fonts/geist-mono/geist-mono-latin-${w}-normal.woff2`)).status === 200);
  check('visual-18: callout labels let their mark wrap below them up to 1180px', /@media \(max-width: 1180px\) \{ \.call small \{ flex-wrap: wrap;/.test(site));
  const accent = lastVar(theme, '--accent'), strong = lastVar(theme, '--accent-strong'), muted = lastVar(site, '--muted');
  check('visual-12: the approved accent is unchanged', accent.toLowerCase() === '#3d8957', accent);
  check('visual-12: white labels on filled green buttons reach 4.5:1', strong && ratio([255, 255, 255], hex(strong)) >= 4.5 && /\.btn\.lime \{ background: var\(--accent-strong\);/.test(theme), `${strong} ${strong && ratio([255, 255, 255], hex(strong)).toFixed(2)}`);
  const bg = lastVar(site, '--bg'), soft = lastVar(site, '--soft');
  check('visual-12: muted grey reaches 4.5:1 on paper, soft grey and white', [bg, soft, '#ffffff'].every((b) => ratio(hex(muted), hex(b)) >= 4.5), [bg, soft, '#ffffff'].map((b) => `${muted} on ${b} ${ratio(hex(muted), hex(b)).toFixed(2)}`).join(', '));
  check('visual-08: the home step chips use the light tint on the dark section', /\.step \.out \{ color: var\(--lime\); \}/.test(theme));

  // ---- 2. markup ------------------------------------------------------------------------------
  const home = await (await fetch(BASE + '/')).text();
  check('stylesheet and script versions are bumped on the site', /site\.css\?v=51/.test(home) && /theme\.css\?v=50/.test(home) && /site\.js\?v=51/.test(home));
  const report = await (await fetch(BASE + '/verify/VD-DEMO-2025')).text();
  check('the report page loads the new theme.css', /theme\.css\?v=50/.test(report));
  const adminLogin = await (await fetch(BASE + '/admin/login')).text();
  check('the admin loads the new theme.css', /theme\.css\?v=50/.test(adminLogin));
  const signinPage = await (await fetch(BASE + '/signin')).text();
  check('the account pages load the new account.css and account.js', /account\.css\?v=51/.test(signinPage) && /account\.js\?v=51/.test(signinPage));
  check('visual-02: the menu button carries a menu and a close icon', /data-menu>[^<]*<svg class="ico ico-menu"[\s\S]*?<svg class="ico ico-x"/.test(home));
  const testsPage = await (await fetch(BASE + '/tests')).text();
  const mnav = (html) => (html.match(/<nav class="mnav"[\s\S]*?<\/nav>/) || [''])[0];
  check('visual-02: the mobile menu marks the current page', /<a href="\/tests" aria-current="page">Tests<\/a>/.test(mnav(testsPage)) && !/aria-current/.test(mnav(home)));
  check('visual-16 / guest-15: the hero search has a short placeholder for narrow fields', /data-ph-short="Search \d+ tests or CAS"/.test(home));
  check('visual-17: the home chart repeats the main peak as text for phones', /<div class="chart-pk" aria-hidden="true">Main peak [\d.]+ min · [\d.]+ %<\/div>/.test(home));
  const typeNav = (testsPage.match(/<nav class="fchips" aria-label="Type">[\s\S]*?<\/nav>/) || [''])[0];
  check('guest-10: the catalog offers the type filter as chips for phones', ['type=substance', 'type=blend', 'type=blind'].every((t) => typeNav.includes(t)), typeNav.slice(0, 200));
  const blend = await (await fetch(BASE + '/tests?type=blend')).text();
  const blendNav = (blend.match(/<nav class="fchips" aria-label="Type">[\s\S]*?<\/nav>/) || [''])[0];
  check('guest-10: the active type chip is marked and removes the filter', /<a class="on" aria-current="true" href="\/tests">Blend/.test(blendNav), blendNav.slice(0, 300));

  // ---- 3. contact form states --------------------------------------------------------------------
  const jar = new Jar();
  // hidden fields of the form (a CSRF token, if the server adds one) go along with every post
  const contactForm = (await (await jar.get('/contact')).text()).match(/<form class="card2" method="post" action="\/contact">[\s\S]*?<\/form>/);
  const hidden = Object.fromEntries([...((contactForm || [''])[0]).matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map((m) => [(m[0].match(/name="([^"]+)"/) || [])[1], (m[0].match(/value="([^"]*)"/) || [])[1] || '']).filter(([k]) => k));
  let r = await jar.post('/contact', { ...hidden, name: '', email: 'bad', message: 'short', order_no: '' });
  const bad = await r.text();
  check('visual-13: an invalid contact message is refused with 422', r.status === 422, String(r.status));
  check('visual-13: each wrong field is marked like on checkout and sign-up', (bad.match(/class="fld bad"/g) || []).length === 3 && (bad.match(/aria-invalid="true"/g) || []).length === 3);
  check('visual-13: each wrong field says what is wrong under it', /Enter a name or alias\.<\/span><\/label>/.test(bad) && /so we can reply\.<\/span><\/label>/.test(bad) && /at least 10 characters\.<\/span><\/label>/.test(bad));
  check('visual-13: the summary still lists the problems', /The message was not sent\.[\s\S]*<li>Enter a name or alias\.<\/li>/.test(bad));
  check('visual-13: the entered values are kept', /value="bad"/.test(bad) && />short<\/textarea>/.test(bad));
  r = await jar.post('/contact', { ...hidden, name: 'Test', email: 'person@example.test', message: 'A question about a sample.', order_no: '' });
  check('visual-13: a valid message is still sent', r.status === 302 && (r.headers.get('location') || '') === '/contact?sent=1', `${r.status} ${r.headers.get('location')}`);

  // ---- 4. the rendered pages -----------------------------------------------------------------------
  let chromium = null;
  try { ({ chromium } = require('playwright')); } catch { /* optional */ }
  if (!chromium) {
    skipped++; results.push('  skip  browser checks: Playwright is not installed');
  } else {
    browser = await chromium.launch();
    const open = async (w, h) => { const ctx = await browser.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage(); return { ctx, p }; };
    const LIME = 'rgb(207, 232, 214)', INK = 'rgb(13, 15, 14)';

    // visual-01: solid header at every width
    for (const [w, h] of [[390, 844], [1024, 768], [1440, 900]]) {
      const { ctx, p } = await open(w, h);
      await p.goto(BASE + '/terms');
      const c = await p.evaluate(() => ({ head: getComputedStyle(document.querySelector('header.top')).backgroundColor, body: getComputedStyle(document.body).backgroundColor }));
      check(`visual-01: header background is solid paper at ${w}px`, c.head === c.body && !/rgba?\(.*,\s*0(\.\d+)?\)$/.test(c.head), JSON.stringify(c));
      await ctx.close();
    }

    // visual-02: the menu closes after a same-page link and a tap outside; visual-06: anchors clear the header
    for (const [w, h] of [[390, 844], [1024, 768]]) {
      const { ctx, p } = await open(w, h);
      await p.goto(BASE + '/');
      const state = () => p.evaluate(() => ({ hidden: document.querySelector('#mnav').hidden, exp: document.querySelector('[data-menu]').getAttribute('aria-expanded') }));
      await p.click('[data-menu]');
      check(`visual-02: the close icon shows while the menu is open (${w}px)`, await p.evaluate(() => { const x = document.querySelector('[data-menu] .ico-x'), m = document.querySelector('[data-menu] .ico-menu'); return !!x && !!m && getComputedStyle(x).display !== 'none' && getComputedStyle(m).display === 'none'; }));
      await p.click('#mnav a[href="/#how"]'); await sleep(600);
      const s1 = await state();
      const pos = await p.evaluate(() => ({ how: document.getElementById('how').getBoundingClientRect().top, hb: document.querySelector('header.top').getBoundingClientRect().bottom }));
      check(`visual-02: a same-page link closes the menu (${w}px)`, s1.hidden && s1.exp === 'false', JSON.stringify(s1));
      check(`visual-06: the section lands below the header (${w}px)`, pos.how >= pos.hb, JSON.stringify(pos));
      await p.click('[data-menu]');
      const box = await p.locator('#mnav').boundingBox();
      await p.mouse.click(box.x + box.width - 4, box.y + 3);
      check(`visual-02: a tap inside the menu but off its links keeps it open (${w}px)`, !(await state()).hidden);
      await p.mouse.click(Math.round(w / 2), h - 30);
      const s2 = await state();
      check(`visual-02: a tap outside closes the menu (${w}px)`, s2.hidden && s2.exp === 'false', JSON.stringify(s2));
      await p.click('[data-menu]'); await p.keyboard.press('Escape');
      check(`visual-02: Escape still closes the menu and returns focus (${w}px)`, await p.evaluate(() => document.querySelector('#mnav').hidden && document.activeElement.hasAttribute('data-menu')));
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const p = await ctx.newPage();
      await p.goto(BASE + '/tests');
      await p.tap('[data-menu]');
      const opened = await p.evaluate(() => !document.querySelector('#mnav').hidden);
      const spot = await p.evaluate(() => { const nb = document.querySelector('header.top').getBoundingClientRect().bottom; const el = Array.from(document.querySelectorAll('main h1, main p')).find((e) => { const r = e.getBoundingClientRect(); return r.top > nb + 4 && r.bottom < innerHeight && !e.querySelector('a'); }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) }; });
      await p.touchscreen.tap(spot.x, spot.y); await sleep(100);
      check('visual-02: a touch outside the menu closes it', opened && await p.evaluate(() => document.querySelector('#mnav').hidden));
      await ctx.close();
    }
    for (const [w, h] of [[390, 844], [1440, 900]]) {
      const { ctx, p } = await open(w, h);
      for (const id of ['how', 'report', 'lab', 'faq']) {
        await p.goto(`${BASE}/#${id}`); await sleep(300);
        const pos = await p.evaluate((id) => ({ top: document.getElementById(id).getBoundingClientRect().top, hb: document.querySelector('header.top').getBoundingClientRect().bottom }), id);
        check(`visual-06: /#${id} starts below the sticky header at ${w}px`, pos.top >= pos.hb, JSON.stringify(pos));
      }
      await ctx.close();
    }

    // visual-03 and visual-05: rings on dark surfaces, radius kept
    {
      const { ctx, p } = await open(1440, 900);
      await p.goto(BASE + '/test/retatrutide');
      await p.keyboard.press('Tab');
      await p.focus('form[data-test-form] button[type=submit]');
      const add = await p.evaluate(() => { const b = document.activeElement; return { fv: b.matches(':focus-visible'), radius: getComputedStyle(b).borderRadius }; });
      check('visual-05: a focused button keeps its 14px corners', add.fv && add.radius === '14px', JSON.stringify(add));
      await p.click('form[data-test-form] button[type=submit]'); await p.waitForLoadState();
      await p.goto(BASE + '/checkout');
      await p.keyboard.press('Tab');
      await p.focus('aside.sum button[type=submit]');
      const place = await p.evaluate(() => { const b = document.activeElement; const cs = getComputedStyle(b); return { fv: b.matches(':focus-visible'), color: cs.outlineColor, style: cs.outlineStyle, radius: cs.borderRadius }; });
      check('visual-03: "Place order" on the dark summary gets a light ring', place.fv && place.style === 'solid' && place.color === LIME, JSON.stringify(place));
      check('visual-05: "Place order" keeps its corners when focused', place.radius === '14px', place.radius);
      await p.goto(BASE + '/');
      await p.keyboard.press('Tab');
      await p.focus('.foot a[href="/terms"]');
      const foot = await p.evaluate(() => getComputedStyle(document.activeElement).outlineColor);
      check('visual-03: footer links get a light ring', foot === LIME, foot);
      await p.focus('header.top .btn.sm');
      const head = await p.evaluate(() => getComputedStyle(document.activeElement).outlineColor);
      check('visual-03: rings on light surfaces stay ink', head === INK, head);
      check('visual-03: the light ring reaches 3:1 on ink', ratio(rgb(LIME), rgb(INK)) >= 3);
      await p.goto(BASE + '/signin');
      const fields = await p.evaluate(() => ({ email: getComputedStyle(document.querySelector('input[name=email]')).borderRadius, pw: getComputedStyle(document.querySelector('input[name=password]')).borderRadius, focused: document.activeElement.name }));
      check('visual-05: the autofocused sign-in field keeps the soft corners of the others', fields.focused === 'email' && fields.email === fields.pw && fields.email === '12px', JSON.stringify(fields));
      // focus moving upwards is never hidden under the solid header
      await p.goto(BASE + '/faq');
      await p.evaluate(() => { window.scrollTo(0, document.body.scrollHeight); document.querySelector('.foot a[href="/privacy"]').focus(); });
      let hidden = [];
      for (let i = 0; i < 40; i++) {
        await p.keyboard.press('Shift+Tab');
        const f = await p.evaluate(() => { const a = document.activeElement; return { inHeader: !!a.closest('header'), top: a.getBoundingClientRect().top, hb: document.querySelector('header.top').getBoundingClientRect().bottom, t: (a.textContent || '').trim().slice(0, 20) }; });
        if (f.inHeader) break;
        if (f.top < f.hb - 1) hidden.push(f.t);
      }
      check('keyboard focus is not hidden under the sticky header', hidden.length === 0, hidden.join(' | '));
      await ctx.close();
    }

    // visual-08, visual-12, visual-15, visual-17, visual-18 on the home page and the catalog
    {
      const { ctx, p } = await open(1440, 900);
      await p.goto(BASE + '/');
      const chips = await p.evaluate(() => Array.from(document.querySelectorAll('.step .out')).map((e) => getComputedStyle(e).color));
      check('visual-08: the step chips are light green on the dark section', chips.length === 4 && chips.every((c) => c === LIME), chips.join(', '));
      const btn = await p.evaluate(() => { const cs = getComputedStyle(document.querySelector('.finder .btn.lime')); return { bg: cs.backgroundColor, fg: cs.color }; });
      check('visual-12: "Find my test" reaches 4.5:1', ratio(rgb(btn.fg), rgb(btn.bg)) >= 4.5, JSON.stringify(btn));
      for (const u of ['/results', '/test/retatrutide', '/tests']) {
        await p.goto(BASE + u);
        const low = await p.evaluate(() => {
          const parse = (c) => (c.match(/[\d.]+/g) || []).map(Number);
          const L = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
          const muted = parse(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().replace(/^#(..)(..)(..)$/, (m, a, b, c) => `rgb(${parseInt(a, 16)},${parseInt(b, 16)},${parseInt(c, 16)})`));
          const out = [];
          document.querySelectorAll('body *').forEach((el) => {
            if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return;
            const c = parse(getComputedStyle(el).color); if (c.slice(0, 3).join() !== muted.join()) return;
            let e = el, bg = null;
            while (e) { const b = parse(getComputedStyle(e).backgroundColor); if (b.length && (b.length < 4 || b[3] > 0)) { bg = b; break; } e = e.parentElement; }
            bg = bg || [255, 255, 255];
            const r = (Math.max(L(c), L(bg)) + 0.05) / (Math.min(L(c), L(bg)) + 0.05);
            if (r < 4.5) out.push(r.toFixed(2) + ' ' + el.tagName + ' ' + el.textContent.trim().slice(0, 20));
          });
          return out;
        });
        check(`visual-12: no muted text below 4.5:1 on ${u}`, low.length === 0, low.slice(0, 4).join(' | '));
      }
      await p.goto(BASE + '/tests');
      const mono = await p.evaluate(async () => { await document.fonts.ready; const f = []; document.fonts.forEach((x) => { if (x.family.includes('Geist Mono')) f.push(`${x.weight}:${x.status}`); }); return f; });
      check('visual-15: bold mono text uses the real 700 face', mono.includes('700:loaded') && mono.some((x) => x.startsWith('600:')), mono.join(', '));
      await ctx.close();
    }
    {
      const { ctx, p } = await open(390, 844);
      await p.goto(BASE + '/');
      await p.evaluate(() => document.fonts.ready);
      await sleep(100);
      const ph = await p.evaluate(() => { const i = document.querySelector('.finder input'); const cs = getComputedStyle(i); const c = document.createElement('canvas').getContext('2d'); c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; return { text: i.placeholder, need: c.measureText(i.placeholder).width, room: i.clientWidth, overflow: cs.textOverflow }; });
      check('visual-16 / guest-15: the hero search placeholder fits the field on a phone', ph.need <= ph.room && ph.overflow === 'ellipsis', JSON.stringify(ph));
      const chart = await p.evaluate(() => ({ texts: Array.from(document.querySelectorAll('.chart svg text')).filter((t) => getComputedStyle(t).display !== 'none').length, pk: getComputedStyle(document.querySelector('.chart-pk')).display, size: parseFloat(getComputedStyle(document.querySelector('.chart-pk')).fontSize) }));
      check('visual-17: no unreadable chart labels on a phone, the main peak is written out', chart.texts === 0 && chart.pk !== 'none' && chart.size >= 11, JSON.stringify(chart));
      await p.goto(BASE + '/tests');
      const types = await p.evaluate(() => Array.from(document.querySelectorAll('a[href*="type="]')).filter((a) => a.getBoundingClientRect().width > 0).length);
      check('guest-10: the type filter is visible on a phone', types === 3, String(types));
      await ctx.close();
      const d = await open(1440, 900);
      await d.p.goto(BASE + '/');
      check('visual-17: the chart keeps its labels on desktop', await d.p.evaluate(() => getComputedStyle(document.querySelector('.chart svg text')).display !== 'none' && getComputedStyle(document.querySelector('.chart-pk')).display === 'none'));
      await d.p.goto(BASE + '/tests');
      check('guest-10: desktop keeps the sidebar and hides the phone chips', await d.p.evaluate(() => Array.from(document.querySelectorAll('.fchips')).every((n) => getComputedStyle(n).display === 'none') && getComputedStyle(document.querySelector('.fside')).display !== 'none'));
      await d.ctx.close();
    }
    for (const w of [1024, 1180, 1440]) {
      const { ctx, p } = await open(w, 900);
      await p.goto(BASE + '/');
      const call = await p.evaluate(() => {
        const s = document.querySelector('.calls.l .call small'); const t = [...s.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        const range = document.createRange(); range.selectNodeContents(t);
        const lines = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top))).size;
        return { text: t.textContent.trim(), lines, overflow: s.scrollWidth > s.clientWidth };
      });
      check(`visual-18: "${call.text}" stays on one line at ${w}px`, call.lines === 1 && !call.overflow, JSON.stringify(call));
      await ctx.close();
    }

    // visual-14: the buy panel scrolls with the page
    {
      const { ctx, p } = await open(1440, 900);
      await p.goto(BASE + '/test/retatrutide');
      const pos = await p.evaluate(() => getComputedStyle(document.querySelector('.buy')).position);
      await p.evaluate(() => window.scrollTo(0, 700)); await sleep(100);
      const btn = await p.evaluate(() => { const r = document.querySelector('.buy button[type=submit]').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
      check('visual-14: the buy panel is not sticky on a 900px tall screen', pos === 'static', pos);
      check('visual-14: "Add to order" is in view after scrolling 700px', btn.top >= 0 && btn.bottom <= 900, JSON.stringify(btn));
      await ctx.close();
    }

    // visual-09 / acc-09: the error flash colour
    {
      const { ctx, p } = await open(390, 844);
      await p.goto(BASE + '/test/retatrutide');
      await p.evaluate(() => { document.querySelector('input[name=test_id]').value = '99999'; });
      await p.click('form[data-test-form] button[type=submit]'); await p.waitForLoadState();
      const fl = await p.evaluate(() => { const f = document.querySelector('.flash.error'); return f ? getComputedStyle(f).backgroundColor : 'none'; });
      check('visual-09 / acc-09: the error flash is the theme red', fl === 'rgb(163, 39, 27)', fl);
      await ctx.close();
    }

    // visual-02 (second round): a scroll of the page closes the open menu at every width that shows it; opening it
    // mid-page (the browser shifts the page to keep its place) does not
    for (const [w, h] of [[320, 568], [390, 844], [1024, 768], [1140, 800]]) {
      const { ctx, p } = await open(w, h);
      await p.goto(BASE + '/terms');
      const hidden = () => p.evaluate(() => document.querySelector('#mnav').hidden);
      const reopen = async (y) => { await p.evaluate((y) => { document.querySelector('#mnav').hidden = true; document.querySelector('[data-menu]').setAttribute('aria-expanded', 'false'); window.scrollTo(0, y); }, y); await sleep(150); await p.click('[data-menu]'); await sleep(250); };
      await reopen(1200); await sleep(250);
      const mid = !(await hidden());
      await reopen(0); await p.mouse.move(Math.round(w / 2), h - 60); await p.mouse.wheel(0, 900); await sleep(400);
      const wheel = await hidden();
      await reopen(0); await p.keyboard.press('PageDown'); await sleep(400);
      const key = await p.evaluate(() => ({ hidden: document.querySelector('#mnav').hidden, exp: document.querySelector('[data-menu]').getAttribute('aria-expanded') }));
      check(`visual-02: the menu opened mid-page stays open, and a wheel or PageDown scroll closes it (${w}px)`, mid && wheel && key.hidden && key.exp === 'false', JSON.stringify({ mid, wheel, key }));
      await ctx.close();
    }
    {
      const { ctx, p } = await open(844, 390);
      await p.goto(BASE + '/terms'); await p.click('[data-menu]'); await sleep(250);
      const box = await p.locator('#mnav').boundingBox(); await p.mouse.move(box.x + 40, box.y + 60); await p.mouse.wheel(0, 400); await sleep(400);
      const m = await p.evaluate(() => { const n = document.querySelector('#mnav'), a = n.querySelectorAll('a'), r = a[a.length - 1].getBoundingClientRect(); return { hidden: n.hidden, scrolled: n.scrollTop > 0, lastBottom: r.bottom, vh: innerHeight }; });
      check('visual-02: on a short landscape phone the open menu scrolls inside itself and reaches its last link', !m.hidden && m.scrolled && m.lastBottom <= m.vh, JSON.stringify(m));
      await ctx.close();
    }

    // content-n8: "Skip to content" and in-page targets land below the sticky header
    for (const [w, h] of [[390, 844], [1440, 900]]) {
      const { ctx, p } = await open(w, h);
      for (const u of ['/test/retatrutide', '/terms']) {
        await p.goto(BASE + u);
        await p.keyboard.press('Tab'); await p.keyboard.press('Enter'); await sleep(300);
        const m = await p.evaluate(() => ({ skip: location.hash, main: document.getElementById('main').getBoundingClientRect().top, hb: document.querySelector('header.top').getBoundingClientRect().bottom }));
        check(`content-n8: "Skip to content" leaves the top of the page below the header on ${u} (${w}px)`, m.skip === '#main' && m.main >= m.hb - 0.5, JSON.stringify(m));
      }
      await ctx.close();
    }

    // content-n10: the report ID placeholder fits the /verify field on small phones
    for (const w of [320, 360]) {
      const { ctx, p } = await open(w, 800);
      await p.goto(BASE + '/verify'); await p.evaluate(() => document.fonts.ready); await sleep(100);
      const ph = await p.evaluate(() => { const i = document.querySelector('.vform input'); const cs = getComputedStyle(i); const c = document.createElement('canvas').getContext('2d'); c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; c.letterSpacing = cs.letterSpacing; return { text: i.placeholder, need: c.measureText(i.placeholder).width, room: i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), overflow: cs.textOverflow, size: parseFloat(cs.fontSize) }; });
      check(`content-n10: the /verify placeholder fits at ${w}px`, ph.need <= ph.room && ph.overflow === 'ellipsis' && ph.size >= 16, JSON.stringify(ph));
      await ctx.close();
    }

    // content-n11: the home chart labels come out at 10px or more wherever they are shown
    for (const w of [621, 901, 1024, 1180, 1181, 1440]) {
      const { ctx, p } = await open(w, 900);
      await p.goto(BASE + '/');
      const c = await p.evaluate(() => { const svg = document.querySelector('.chart svg'); const scale = svg.getBoundingClientRect().width / 620; const t = Array.from(svg.querySelectorAll('text')).filter((x) => getComputedStyle(x).display !== 'none'); return { shown: t.length, px: Math.min(...t.map((x) => parseFloat(getComputedStyle(x).fontSize))) * scale }; });
      check(`content-n11: home chart labels are at least 10px on screen at ${w}px`, c.shown > 0 && c.px >= 10, JSON.stringify(c));
      await ctx.close();
    }

    // rv-design-05: a clear ring around the search and ID fields while their input has focus
    {
      const { ctx, p } = await open(1440, 900);
      for (const [u, sel] of [['/', 'form.finder'], ['/tests', 'form.bigsearch'], ['/track', 'form.vform'], ['/verify', 'form.vform'], ['/', 'form.verify']]) {
        await p.goto(BASE + u);
        const rest = await p.evaluate((sel) => getComputedStyle(document.querySelector(sel)).outlineStyle, sel);
        await p.focus(sel + ' input');
        const f = await p.evaluate((sel) => { const cs = getComputedStyle(document.querySelector(sel)); return { style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor, offset: cs.outlineOffset }; }, sel);
        check(`rv-design-05: ${sel} on ${u} gets a 2px ink ring while its field has focus`, rest === 'none' && f.style === 'solid' && f.width === '2px' && f.color === INK && f.offset === '3px', JSON.stringify(f));
      }
      await ctx.close();
    }

    // rv-design-13: the ring of the public-listing switch follows the pill; rv-design-04: the account tab row
    {
      const buyer = new Jar();
      const cartForm = (await (await buyer.get('/test/retatrutide')).text()).match(/<form[^>]*data-test-form[\s\S]*?<\/form>/);
      const fields = Object.fromEntries([...((cartForm || [''])[0]).matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map((m) => [(m[0].match(/name="([^"]+)"/) || [])[1], (m[0].match(/value="([^"]*)"/) || [])[1] || '']).filter(([k]) => k));
      await buyer.post('/cart/add', fields);
      const coForm = (await (await buyer.get('/checkout')).text()).match(/<form[^>]*action="\/checkout"[\s\S]*?<\/form>/);
      const coHidden = Object.fromEntries([...((coForm || [''])[0]).matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map((m) => [(m[0].match(/name="([^"]+)"/) || [])[1], (m[0].match(/value="([^"]*)"/) || [])[1] || '']).filter(([k]) => k));
      const placed = await buyer.post('/checkout', { ...coHidden, email: '', method: 'crypto:USDC', confirm: '1' });
      const orderNo = ((placed.headers.get('location') || '').match(/ORD-[A-Z0-9]{5}/) || [''])[0];
      const { ctx, p } = await open(1440, 900);
      await p.goto(`${BASE}/order/${orderNo}`);
      await p.keyboard.press('Tab'); await p.focus('button.swib');
      const sw = await p.evaluate(() => { const b = document.activeElement, s = b.querySelector('.swi'); const cb = getComputedStyle(b), cs = getComputedStyle(s); return { fv: b.matches(':focus-visible'), button: cb.outlineStyle, pill: `${cs.outlineStyle} ${cs.outlineWidth}`, radius: cs.borderRadius }; });
      check('rv-design-13: the focus ring of the listing switch is drawn on the rounded pill, not on a square box', !!orderNo && sw.fv && sw.button === 'none' && sw.pill === 'solid 2px' && sw.radius === '99px', `${orderNo} ${JSON.stringify(sw)}`);
      await ctx.close();
      const member = new Jar();
      await member.get('/signup');
      await member.post('/signup', { email: 'tabs@example.test', password: 'a long sentence works', name: 'Tabs' });
      const sid = member.cookies.get('lv_session');
      for (const w of [390, 768]) {
        const c2 = await browser.newContext({ viewport: { width: w, height: 1024 } });
        await c2.addCookies([{ name: 'lv_session', value: sid, url: BASE }]);
        const q = await c2.newPage();
        for (const u of ['/account', '/account/details', '/account/security']) {
          await q.goto(BASE + u); await sleep(100);
          const t = await q.evaluate(() => { const nav = document.querySelector('.anav'), on = nav && nav.querySelector('.on'); if (!on) return null; const n = nav.getBoundingClientRect(), r = on.getBoundingClientRect(); return { scroll: nav.scrollLeft, inView: r.left >= n.left && r.right <= n.right }; });
          check(`rv-design-04: the current account tab is fully in view on ${u} at ${w}px${u === '/account' ? ', with the row unscrolled' : ''}`, !!sid && !!t && t.inView && (u !== '/account' || t.scroll === 0), JSON.stringify(t));
        }
        await c2.close();
      }
    }
  }
} catch (e) {
  failed++; results.push('  FAIL  test run aborted  ->  ' + (e.stack || e));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  await sleep(200);
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp dir is cleaned by the OS otherwise */ }
}

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} group skipped` : ''}`);
if (failed) console.log('\nServer log (tail):\n' + log.split('\n').slice(-25).join('\n'));
process.exit(failed ? 1 : 0);
