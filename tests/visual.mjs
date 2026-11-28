// Regression checks for the visual QA fixes: `node --disable-warning=ExperimentalWarning tests/visual.mjs`.
// Starts the server on a free port with its own data directory. The first part checks markup, stylesheets and
// form states over HTTP; the second part measures the rendered pages in Chromium when Playwright can be loaded
// (it is not a dependency of the site; without it those checks are skipped and say so).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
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

// Runs a step with the application's own modules against the test database.
function lab(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); });`], { cwd: ROOT, env: ENV });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => (status === 0 ? resolve(out.trim()) : reject(new Error('lab step failed: ' + err))));
  });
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
  check('stylesheet and script versions are bumped on the site', /site\.css\?v=54/.test(home) && /theme\.css\?v=52/.test(home) && /site\.js\?v=53/.test(home));
  const report = await (await fetch(BASE + '/verify/VD-DEMO-2025')).text();
  check('the report page loads the new theme.css', /theme\.css\?v=52/.test(report) && /doc\.css\?v=52/.test(report) && /report\.js\?v=53/.test(report));
  const adminLogin = await (await fetch(BASE + '/admin/login')).text();
  check('the admin loads the new theme.css, admin.css and admin.js', /theme\.css\?v=52/.test(adminLogin) && /admin\.css\?v=54/.test(adminLogin) && /admin\.js\?v=54/.test(adminLogin));
  const signinPage = await (await fetch(BASE + '/signin')).text();
  check('the account pages load the new account.css and account.js', /account\.css\?v=52/.test(signinPage) && /account\.js\?v=52/.test(signinPage));
  const versions = readdirSync(path.join(ROOT, 'src/views'), { recursive: true }).filter((f) => f.endsWith('.njk'))
    .flatMap((f) => [...readFileSync(path.join(ROOT, 'src/views', f), 'utf8').matchAll(/([\w-]+\.(?:css|js))\?v=(\d+)/g)].map((m) => ({ f, asset: m[1], v: m[2] })));
  // a file that changed carries 53, the others still 52; whatever it is, one file has one version in every template
  const perAsset = {};
  for (const x of versions) (perAsset[x.asset] = perAsset[x.asset] || new Set()).add(x.v);
  check('every stylesheet and script in the templates carries one version, 52 to 54', versions.length >= 14 && versions.every((x) => ['52', '53', '54'].includes(x.v)) && Object.values(perAsset).every((set) => set.size === 1),
    versions.filter((x) => !['52', '53', '54'].includes(x.v) || perAsset[x.asset].size > 1).map((x) => `${x.f}:${x.asset}:${x.v}`).join(', '));
  check('final: the admin stylesheet and script that changed carry version 54', [...perAsset['admin.css'] || []].join() === '54' && [...perAsset['admin.js'] || []].join() === '54');
  check('f4: site.js and report.js changed and carry version 53, site.css (changed again) 54', ['site.js', 'report.js'].every((a) => perAsset[a] && perAsset[a].size === 1 && perAsset[a].has('53')) && [...perAsset['site.css'] || []].join() === '54');
  // f4-4: the "On this page" nav of a test page holds only in-page links; the example report follows it, marked as another page
  const testPage = await (await fetch(BASE + '/test/retatrutide')).text();
  const tabs = (testPage.match(/<div class="tabs">[\s\S]*?<\/div>/) || [''])[0];
  const onPage = (tabs.match(/<nav aria-label="On this page">([\s\S]*?)<\/nav>/) || ['', ''])[1];
  check('f4-4: the "On this page" nav links only to sections of the page', [...onPage.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).join() === '#what,#method,#sample', tabs.slice(0, 300));
  check('f4-4: the example report link follows that nav, with an arrow that says it opens another page', /<\/nav><a href="\/verify\/[A-Z0-9-]+">Example report <svg class="ico"[^>]*>[\s\S]*?<\/svg><\/a><\/div>$/.test(tabs), tabs.slice(-300));
  // reg-9: a scroll that reaches the end of the menu stays in it; content-n8: the report page keeps targets below its header
  check('reg-9: the height-capped menu contains its own scrolling', /\.mnav \{ max-height: calc\(100vh - 76px\); max-height: calc\(100dvh - 76px\); overflow-y: auto; overscroll-behavior: contain; \}/.test(site));
  {
    // final polish: phone cards wrap long values and keep the state tag beside the first cell; wide tables fade at the
    // edge that hides columns; error-summary links wrap as text; report IDs in the admin history never split
    const adm = readFileSync(path.join(ROOT, 'public/css/admin.css'), 'utf8');
    const ajs = readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
    check('final: a phone card wraps long values and its first cell shares the line with the state tag', /\.tbl\.cards td \{[^}]*overflow-wrap: anywhere;/.test(adm) && /\.tbl\.cards td:first-child \{ order: 1; flex: 1 1 0;/.test(adm));
    check('final: a table wider than its box fades at the edge that hides columns', /\.scrollx\.more-r \{/.test(adm) && /\.scrollx\.more-l \{/.test(adm) && ajs.includes("querySelectorAll('.scrollx')"));
    check('final: error-summary links wrap as text so the bullet stays on the first line', /\.note li a \{ display: inline;/.test(site));
    check('final: report IDs in the admin order history do not break', readFileSync(path.join(ROOT, 'src/views/admin/order.njk'), 'utf8').includes('<a class="lnk mono nowrap" href="/admin/certificates/{{ e.cert }}">'));
    check('final: the order limit is shown on its own, not as a linked field error', readFileSync(path.join(ROOT, 'src/views/checkout.njk'), 'utf8').includes('{% if errors.limit %}<b>{{ errors.limit }}</b> Nothing has been ordered yet.{% else %}'));
  }
  const doc = readFileSync(path.join(ROOT, 'public/css/doc.css'), 'utf8');
  check('content-n8: the report page gives #sheet and in-page targets a scroll margin under its sticky header', /#sheet, :where\(\.rwrap \[id\][^{]*\{ scroll-margin-top: 72px; \}/.test(doc));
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

    // ==== third round ====
    // reg-9: a wheel over the open, height-capped menu scrolls the menu to its end and then stops there
    {
      const { ctx, p } = await open(1024, 420);
      await p.goto(BASE + '/terms'); await p.click('[data-menu]'); await sleep(250);
      const box = await p.locator('#mnav').boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + Math.min(100, box.height - 10));
      const seen = [];
      for (let i = 0; i < 3; i++) { await p.mouse.wheel(0, 100); await sleep(350); seen.push(await p.evaluate(() => ({ open: !document.querySelector('#mnav').hidden, top: document.querySelector('#mnav').scrollTop, y: scrollY }))); }
      check('reg-9: wheeling past the end of the menu (1024 x 420) leaves the menu open and the page where it was', seen.every((x) => x.open && x.y === 0) && seen[seen.length - 1].top > 0, JSON.stringify(seen));
      await ctx.close();
    }
    // content-n8: "Skip to the report" leaves the head of the report sheet below the sticky header of the report page
    for (const [w, h] of [[1440, 800], [1024, 768], [768, 900], [390, 844]]) {
      const { ctx, p } = await open(w, h);
      await p.goto(BASE + '/verify/VD-DEMO-2025'); await p.evaluate(() => document.fonts.ready);
      await p.keyboard.press('Tab'); await p.keyboard.press('Enter'); await sleep(350);
      const m = await p.evaluate(() => { const top = document.querySelector('.rtop'); return { hash: location.hash, sheet: document.getElementById('sheet').getBoundingClientRect().top, hb: getComputedStyle(top).display === 'none' ? 0 : top.getBoundingClientRect().bottom }; });
      check(`content-n8: "Skip to the report" shows the top of the sheet below the header at ${w}px`, m.hash === '#sheet' && m.sheet >= m.hb && m.sheet <= m.hb + 16, JSON.stringify(m));
      await ctx.close();
    }
    // A customer with two finished orders (2 and 3 working days): the account and the home page show "2.5 working days"
    const me = JSON.parse(await lab(`const a = require('./src/accounts'); const o = require('./src/orders'); const c = require('./src/certs'); const { get } = require('./src/db');
      const u = a.createUser({ email: 'turn@example.test', name: 'Turn', password: 'a long sentence works' }); a.confirmEmail(u);
      const test = get("SELECT * FROM tests WHERE slug = 'semaglutide'");
      const day = 86400000, mon = Date.UTC(2026, 10, 16, 9), at = (d) => new Date(mon + d * day).toISOString();
      for (const took of [2, 3]) {
        const order = o.createOrder({ email: 'turn@example.test', notes: '', subtotal: test.price_cents, userId: u.id, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents / 100 - took / 10).toFixed(2), address: 'T-test', network: 'TRC-20' },
          lines: [{ test, addons: [], declared_amount: '5 mg', lot: '', manufacturer: '', line_cents: test.price_cents }] });
        for (const [s, d] of [['paid', -2], ['received', 0], ['in_analysis', 0]]) o.applyStatus(order.id, s, { actor: 'test', at: at(d) });
        c.issueCertificate({ sampleId: o.samplesOf(order.id)[0].id, input: { hplc_purity_pct: 99.3, peaks: [{ rt: 8.2, area_pct: 99.3, name: 'Semaglutide' }] }, issuedAt: at(took) });
        o.applyStatus(order.id, 'certificate_issued', { actor: 'test', at: at(took) });
      }
      console.log(JSON.stringify({ turnaround: require('./src/store').liveStats().turnaround, account: a.overview(u.id).stats.turnaround }));`));
    // reg-8: where the unit wraps below its figure, every caption of the read-out still sits on one line with the others
    for (const w of [1440, 1100, 1024, 901, 390, 320]) {
      const { ctx, p } = await open(w, 900);
      await p.goto(BASE + '/'); await p.evaluate(() => document.fonts.ready);
      const r = await p.evaluate(() => {
        const cells = [...document.querySelectorAll('.readout > div:not(.ttl)')].map((c) => ({ top: c.getBoundingClientRect().top, v: c.querySelector('.v').innerText.replace(/\s+/g, ' '), vTop: c.querySelector('.v').getBoundingClientRect().top, k: c.querySelector('.k').getBoundingClientRect().bottom }));
        const rows = {};
        for (const c of cells) (rows[Math.round(c.top)] = rows[Math.round(c.top)] || []).push(c);
        return { cells: cells.map((c) => c.v), rows: Object.values(rows).map((row) => ({ k: row.map((c) => Math.round(c.k)), v: row.map((c) => Math.round(c.vTop)) })) };
      });
      check(`reg-8: the read-out captions line up, and so do the figures, at ${w}px`, me.turnaround === 2.5 && r.cells.includes('2.5 working days') && r.rows.every((row) => Math.max(...row.k) - Math.min(...row.k) <= 1 && Math.max(...row.v) - Math.min(...row.v) <= 1), JSON.stringify({ me, r }));
      await ctx.close();
    }
    // reg-7: on a 320 to 360 px phone "working days" stays inside its card on the account overview
    {
      const turn = new Jar();
      await turn.get('/signin');
      await turn.post('/signin', { email: 'turn@example.test', password: 'a long sentence works' });
      const sid = turn.cookies.get('lv_session');
      for (const w of [320, 340, 360, 390]) {
        const c2 = await browser.newContext({ viewport: { width: w, height: 900 } });
        await c2.addCookies([{ name: 'lv_session', value: sid, url: BASE }]);
        const q = await c2.newPage();
        await q.goto(BASE + '/account'); await q.evaluate(() => document.fonts.ready);
        const m = await q.evaluate(() => {
          const card = [...document.querySelectorAll('.statc')].find((c) => /turnaround/.test(c.textContent));
          if (!card) return null;
          const num = card.querySelector('.num'), sm = num.querySelector('small'), cs = getComputedStyle(card), range = document.createRange(); range.selectNodeContents(sm);
          const inner = card.getBoundingClientRect().right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
          return { text: num.innerText.replace(/\s+/g, ' '), overflow: num.scrollWidth - num.clientWidth, gap: Math.round(inner - Math.max(...[...range.getClientRects()].map((r) => r.right))), page: document.documentElement.scrollWidth };
        });
        check(`reg-7: "2.5 working days" stays inside the account card at ${w}px`, !!sid && !!m && m.text === '2.5 working days' && m.overflow <= 0 && m.gap >= 0 && m.page <= w, JSON.stringify(m));
        await c2.close();
      }
    }

    // ==== fourth round: the admin on a phone (f4-8, f4-9), the KPI tiles (f4-19), the editor's live verdict (f4-13) ====
    {
      const { devices } = require('playwright');
      // an order whose only report was revoked, and a received sample without a report
      const setup = JSON.parse(await lab(`const { get } = require('./src/db'); const o = require('./src/orders'); const c = require('./src/certs');
        const test = get("SELECT * FROM tests WHERE slug = 'bpc-157'");
        const place = () => o.createOrder({ email: '', notes: '', subtotal: test.price_cents, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents / 100 - Math.random()).toFixed(2), address: 'T-test', network: 'TRC-20' },
          lines: [{ test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents }] });
        const a = place(); for (const s of ['paid', 'received', 'analysis_complete']) o.applyStatus(a.id, s, { actor: 'test' });
        const id = c.issueCertificate({ sampleId: o.samplesOf(a.id)[0].id, input: { hplc_purity_pct: 99.3, peaks: [{ rt: 8.2, area_pct: 99.3, name: 'BPC-157' }] } });
        o.applyStatus(a.id, 'certificate_issued', { actor: 'test' }); c.revokeCertificate(id, 'Sample mix-up at intake');
        const b = place(); for (const s of ['paid', 'received']) o.applyStatus(b.id, s, { actor: 'test' });
        console.log(JSON.stringify({ revoked: a.order_no, fresh: o.samplesOf(b.id)[0].id }));`));
      const adminCtx = async (opts) => {
        const ctx = await browser.newContext(opts); const p = await ctx.newPage();
        await p.goto(BASE + '/admin/login'); await p.fill('input[name=email]', ENV.ADMIN_EMAIL); await p.fill('input[name=password]', ENV.ADMIN_PASSWORD);
        await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]);
        return { ctx, p };
      };
      const tiles = (p) => p.evaluate(() => {
        const rows = {};
        for (const k of document.querySelectorAll('.kps .kp')) { const b = k.querySelector('b').getBoundingClientRect(), s = k.querySelector('span').getBoundingClientRect(); (rows[Math.round(k.getBoundingClientRect().top)] = rows[Math.round(k.getBoundingClientRect().top)] || []).push([b.top, s.top]); }
        return Object.values(rows).map((row) => [Math.max(...row.map((x) => x[0])) - Math.min(...row.map((x) => x[0])), Math.max(...row.map((x) => x[1])) - Math.min(...row.map((x) => x[1]))]);
      });
      for (const [name, opts] of [['iPhone 13', devices['iPhone 13']], ['320 px', { viewport: { width: 320, height: 800 } }]]) {
        const { ctx, p } = await adminCtx(opts);
        for (const [url, needState] of [['/admin', true], ['/admin/emails', true], ['/admin/audit', true], ['/admin/certificates', true], ['/admin/tests', true], [`/admin/orders/${setup.revoked}`, false]]) {
          await p.goto(BASE + url);
          const m = await p.evaluate(() => ({ page: document.documentElement.scrollWidth - innerWidth, tables: [...document.querySelectorAll('.scrollx')].map((s) => s.scrollWidth - s.clientWidth),
            off: [...document.querySelectorAll('td.st')].filter((c) => { const r = c.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > innerWidth); }).length, states: document.querySelectorAll('td.st').length }));
          check(`f4-8: ${url.replace(/ORD-\w+/, 'an order')} on a ${name} screen: no table scrolls sideways and every state tag is in view`, m.page <= 0 && m.tables.every((x) => x <= 0) && m.off === 0 && (!needState || m.states > 0), JSON.stringify(m));
        }
        for (const sec of ['settings', 'emails']) {
          await p.goto(BASE + `/admin/${sec}`);
          const n = await p.evaluate(() => { const nav = document.querySelector('.abar nav'), a = nav.querySelector('a.on').getBoundingClientRect(); return { left: Math.round(a.left), right: Math.round(a.right), vw: innerWidth, cls: nav.className, mask: getComputedStyle(nav).maskImage || getComputedStyle(nav).webkitMaskImage || 'none' }; });
          check(`f4-9: on a ${name} screen the current section (${sec}) is in view in the nav, and its faded edge shows more items`, n.left >= 0 && n.right <= n.vw && /more-l/.test(n.cls) && n.mask !== 'none', JSON.stringify(n));
        }
        await p.goto(BASE + '/admin/orders');
        check(`f4-19: the order tiles line up their figures and labels on a ${name} screen`, (await tiles(p)).every(([b, s]) => b <= 1 && s <= 1), JSON.stringify(await tiles(p)));
        await ctx.close();
      }
      const { ctx, p } = await adminCtx({ viewport: { width: 1440, height: 900 } });
      for (const url of ['/admin', '/admin/orders']) {
        await p.goto(BASE + url);
        check(`f4-19: ${url} at 1440px: figures and labels of the tiles line up, whatever the captions`, (await tiles(p)).every(([b, s]) => b <= 1 && s <= 1), JSON.stringify(await tiles(p)));
      }
      // (Chromium reports flex-start as "flow-start")
      check('f4-19: the tile content is top-aligned', /^(flex-|flow-)?start$/.test(await p.evaluate(() => getComputedStyle(document.querySelector('.kp')).alignItems)));
      // f4-13: the live preview of a fresh draft has no verdict until the first result is typed
      await p.goto(BASE + `/admin/certificates/new?sample=${setup.fresh}`);
      await Promise.all([p.waitForNavigation(), p.click('form[action="/admin/certificates/new"] button')]);
      const live = () => p.evaluate(() => ({ verdict: document.querySelector('.pv [data-b=verdict_title]').textContent, pending: document.querySelector('.pv').classList.contains('pending'), fail: document.querySelector('.pv [data-verdict]').classList.contains('fail'),
        box: getComputedStyle(document.querySelector('.pv .vbox')).backgroundColor, marks: [...document.querySelectorAll('.pv [data-rows] .out')].map((o) => o.textContent).join(','), count: document.getElementById('count').textContent }));
      const l0 = await live();
      check('f4-13: a fresh draft previews "Pending" in a grey box, with no outcome marks', l0.verdict === 'Pending' && l0.pending && !l0.fail && l0.box === 'rgb(236, 238, 233)' && l0.marks === '' && l0.count === 'No results entered yet', JSON.stringify(l0));
      await p.locator('select[name="row_outcome[]"]').nth(0).selectOption('FAIL');
      await p.locator('input[name="row_result[]"]').nth(1).fill('99.20 %');
      const l1 = await live();
      check('f4-13: the first result gives a verdict from the rows that have a result only', l1.verdict === 'PASS' && !l1.pending && !l1.fail && l1.marks === 'PASS' && /^1 of \d+ results entered, 0 fails$/.test(l1.count), JSON.stringify(l1));
      await p.locator('input[name="row_result[]"]').nth(0).fill('Not confirmed');
      const l2 = await live();
      check('f4-13: a FAIL counts once its row has a result', l2.verdict === 'FAIL' && l2.fail && l2.marks === 'FAIL,PASS', JSON.stringify(l2));
      await ctx.close();
    }

    // f4-1: catalog names wrap instead of losing the words that tell variants apart; "Working days" fits its column
    const { devices } = require('playwright');
    for (const [label, opts] of [['1440px', { viewport: { width: 1440, height: 900 } }], ['iPhone 13', devices['iPhone 13']], ['320px', { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }]]) {
      const c2 = await browser.newContext(opts); const q = await c2.newPage();
      for (const u of ['/tests', '/tests/blind-screening']) {
        await q.goto(BASE + u); await q.evaluate(() => document.fonts.ready);
        const m = await q.evaluate(() => ({
          cut: [...document.querySelectorAll('.rname b, .rname small')].filter((b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1).map((b) => b.textContent),
          head: [...new Set([...document.querySelectorAll('.lhead > span')].filter((x) => x.offsetHeight).map((x) => x.offsetHeight))],
          wide: document.documentElement.scrollWidth - innerWidth,
          steroid: [...document.querySelectorAll('.rname b')].filter((b) => /^Blind Steroid Screening/.test(b.textContent)).length,
        }));
        check(`f4-1: every catalog name and alias on ${u} is shown in full at ${label}`, m.cut.length === 0 && m.wide <= 0 && m.head.length <= 1 && (u === '/tests' || m.steroid === 4), JSON.stringify(m));
      }
      await c2.close();
    }

    // f4-2: a checkout sent back with errors focuses its summary, and the summary's link leads to the field
    {
      const c2 = await browser.newContext(devices['iPhone 13']); const q = await c2.newPage();
      await q.goto(BASE + '/test/retatrutide'); await q.click('form[data-test-form] button[type=submit]'); await q.waitForURL('**/cart');
      await q.goto(BASE + '/checkout'); await q.click('aside.sum button[type=submit]'); await q.waitForLoadState('load'); await sleep(200);
      const a = await q.evaluate(() => ({ focus: document.activeElement.id, links: [...document.querySelectorAll('[data-errsum] a')].map((x) => x.getAttribute('href')), y: scrollY }));
      check('f4-2: after a refused checkout the error summary has focus and links the declaration', a.focus === 'co-errors' && a.links.join() === '#co-confirm', JSON.stringify(a));
      await q.click('[data-errsum] a[href="#co-confirm"]'); await sleep(400);
      const b = await q.evaluate(() => { const r = document.getElementById('co-confirm').closest('label').getBoundingClientRect(); return { focus: document.activeElement.id, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight }; });
      check('f4-2: the link focuses the declaration box and brings it into view', b.focus === 'co-confirm' && b.top >= 0 && b.bottom <= b.vh, JSON.stringify(b));
      await q.keyboard.press('Space');
      check('f4-2: the focused box can be ticked at once', await q.isChecked('#co-confirm'));
      await c2.close();
    }

    // f4-3: on a phone the icon-only copy button turns into a check mark, and screen readers hear "Link copied"
    {
      const c2 = await browser.newContext({ ...devices['iPhone 13'], permissions: ['clipboard-read', 'clipboard-write'] }); const q = await c2.newPage();
      await q.goto(BASE + '/verify/VD-DEMO-2025');
      await q.click('a[data-copy]'); await sleep(250);
      const m = await q.evaluate(async () => ({ icon: document.querySelector('a[data-copy] svg').innerHTML, label: getComputedStyle(document.querySelector('[data-copy-label]')).display, said: [...document.querySelectorAll('[role="status"]')].map((x) => x.textContent).join('|'), clip: await navigator.clipboard.readText() }));
      check('f4-3: the copied link is confirmed on the phone by a check icon and a polite status message', m.label === 'none' && m.icon.includes('M20 6 9 17l-5-5') && m.said.includes('Link copied') && m.clip.endsWith('/verify/VD-DEMO-2025'), JSON.stringify(m).slice(0, 300));
      await sleep(2300);
      check('f4-3: the link icon and an empty status come back afterwards', await q.evaluate(() => !document.querySelector('a[data-copy] svg').innerHTML.includes('M20 6 9 17l-5-5') && ![...document.querySelectorAll('[role="status"]')].some((x) => x.textContent === 'Link copied')));
      await c2.close();
    }

    // f4-5: "Edit" in the order opens the test page at its order panel, which says that a sample is being edited
    {
      const c2 = await browser.newContext(devices['iPhone 13']); const q = await c2.newPage();
      for (const amt of ['10 mg', '20 mg']) { await q.goto(BASE + '/test/retatrutide'); await q.fill('input[name=declared_amount]', amt); await q.click('form[data-test-form] button[type=submit]'); await q.waitForURL('**/cart'); }
      await q.locator('a.rm', { hasText: 'Edit' }).nth(1).click(); await q.waitForLoadState('load'); await sleep(300);
      const m = await q.evaluate(() => { const n = document.querySelector('.editnote'); const r = n ? n.getBoundingClientRect() : null; return { text: n ? n.textContent.replace(/\s+/g, ' ').trim() : '', top: r && Math.round(r.top), vh: innerHeight }; });
      check('f4-5: the edit page opens at a note naming the sample being edited', m.text.startsWith('Editing a sample in your order: Retatrutide, declared 20 mg.') && m.top >= 0 && m.top < m.vh / 2, JSON.stringify(m));
      await q.click('.editnote a'); await q.waitForURL('**/cart');
      check('f4-5: its Cancel link goes back to the order, which still holds both samples', (await q.locator('a.rm', { hasText: 'Edit' }).count()) === 2);
      await c2.close();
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
