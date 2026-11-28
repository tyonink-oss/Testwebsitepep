# Vialidated

Website of an independent analytical testing laboratory. Customers order an analysis, send in a sample,
follow the order by its ID and receive a signed test report (certificate of analysis) that anyone can verify.
The laboratory sells analyses, not substances.

- **Public site**: test catalog (89 analyses, 12 add-ons), order flow, payment (crypto with a unique exact
  amount per order; card and bank transfer exist but are switched off), shipping instructions, order tracking
  by order ID, report verification, public results.
- **Customer accounts** (optional): every order also works as a guest with the order ID alone. An account
  keeps orders and reports together; see section 8.
- **Test reports**: one compact sheet (results table, sample details, verification key), signed with Ed25519,
  append-only revisions, chromatogram, and a PDF that fits one A4 page with a QR code.
- **Admin**: one account with optional 2FA; orders, a report editor with live preview, tests, customers,
  settings, outbox, audit log.

Stack: Node.js 22 (built-in SQLite), Express, Nunjucks, PDFKit. No build step, no external services required.

---

## 1. Run it locally

```bash
npm install
npm run dev          # http://localhost:8090
```

On the first start the catalog and 12 sample reports are created in `./data` (not in git).
The log prints the URL and, as long as no admin exists, the one-time setup token for `/admin/setup`.

Useful while developing:

```bash
npm run seed -- --placeholder-wallets     # adds dummy wallet addresses so the crypto checkout can be walked through
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm run seed   # creates the admin from the shell
npm test                                   # end-to-end checks, see section 10
```

To start again from nothing, stop the server and delete the `data` directory.

## 2. Install on a server (Ubuntu 24.04)

```bash
# Docker Engine with the compose plugin: https://docs.docker.com/engine/install/ubuntu/
git clone https://github.com/tyonink-oss/Testwebsitepep.git lab && cd lab
cp .env.example .env
nano .env                       # set DOMAIN, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose up -d --build
docker compose logs -f app      # shows the start-up lines
```

Two containers run: `app` (the site, port 8090, bound to 127.0.0.1 on the host) and `caddy` (TLS on 80/443).
All state is in the Docker volume `labdata`: the SQLite database, the certificate signing key and uploads.

Update to a new version: `git pull && docker compose up -d --build`.

Without Docker: install Node.js 22.13 or newer, `npm ci --omit=dev`, set the variables from `.env.example`
in the environment and run `npm start` behind any reverse proxy that terminates TLS. Install the fonts the
PDF uses for Greek, signs and CJK text as well (`apt install fonts-dejavu-core fonts-wqy-zenhei`, see
section 9). Secure cookies and HSTS switch on when `DOMAIN` or `BASE_URL` is an https address;
`NODE_ENV=production` is still recommended (it turns on static-file caching and stops serving the design
mockups under `/preview`).

The proxy in front must:
- pass the original `Host` header, or `DOMAIN` / `BASE_URL` must name the public address. Every form is
  checked against it: a form whose origin matches neither is refused ("Form not accepted"). nginx:
  `proxy_set_header Host $host;`, Apache: `ProxyPreserveHost On` (Caddy does this by itself).
- set `X-Forwarded-For` (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, Apache and
  Caddy do this by themselves). The app trusts exactly one proxy and counts its rate limits per client address
  from this header, so run it behind one proxy and do not expose port 8090 to the internet directly.

## 3. Domain and SSL

1. Create an `A` record (and `AAAA` if the server has IPv6) for the domain, pointing at the server.
2. Put the domain in `.env` as `DOMAIN=...` and run `docker compose up -d`.
3. Caddy obtains and renews the Let's Encrypt certificate by itself. Ports 80 and 443 must be reachable.

`DOMAIN` is also what links, QR codes and PDFs use. If the public address is not `https://DOMAIN`
(for example behind another proxy or over Tailscale), set `BASE_URL` explicitly.

## 4. First login and settings

Open `/admin`. If `ADMIN_EMAIL` / `ADMIN_PASSWORD` were set in `.env` the account exists; otherwise go to
`/admin/setup` and enter the setup token from the log. Then, under **Settings**:

| Section | What to fill in |
|---|---|
| Company | Name, address, registration and VAT number. Until then pages, emails and PDFs say "Company details coming soon". Everything regenerates as soon as the fields are saved; nothing is cached. |
| Laboratory | The address customers ship samples to. It appears on order pages and in the "payment confirmed" email. |
| Payments | Switch crypto, card and bank transfer on or off individually. Crypto is on by default. |
| Wallets | BTC, USDT and USDC receiving addresses and the network of each stablecoin. An asset is offered at checkout only when its address is filled in. |
| Stripe | Secret key, publishable key and webhook secret (see section 6). |
| Mail | SMTP host, port, user, password, sender (see section 5). |

The dashboard shows a checklist of whatever is still missing. Turn on 2FA under **Security**.

## 5. Email (SMTP)

Enter the SMTP details in Admin > Settings > Mail (or as `SMTP_*` in `.env`) and use "Send test email".
Every message is also stored in the outbox (Admin > Emails), where it can be read and re-sent.
Without SMTP nothing is sent; messages are only stored, and customers rely on their order page.

Emails go out when an order is placed, at every status change and when a report is revoked, but only for orders that gave an address.

## 6. Payments

**Crypto (BTC, USDT, USDC).** Each order asks for a unique exact amount. For stablecoins the total is lowered
by 1 to 99 cents so that no two open orders ask for the same figure (for example $215.37); for BTC the last
satoshi digits carry the offset. The order page shows address, exact amount and a QR code. When the payment
arrives in your wallet, open the order in the admin: it shows the expected amount and address, and
"Mark payment received" moves it on. Matching is manual; the site never touches a wallet or a private key.
BTC uses the live Coinbase spot rate when reachable and otherwise the manual rate from the settings.

**Card (Stripe).** Create a Stripe account, copy the test keys (`sk_test_...`, `pk_test_...`) into the settings
and switch card payments on. For automatic confirmation add a webhook endpoint in the Stripe dashboard:
`https://DOMAIN/webhooks/stripe`, event `checkout.session.completed`, and paste its signing secret.
Without the webhook, orders are still confirmed when the customer returns from the Stripe page.
Replace the test keys with live keys when you are ready.

**Bank transfer.** Fill in the account details and switch it on; the order ID is the payment reference.

## 7. Daily workflow

1. **New order.** It appears under Orders as "Awaiting payment". For crypto, check the wallet for the exact
   amount, then *Mark payment received*. The customer now sees the shipping instructions and sample codes.
2. **Sample in transit.** The customer can mark the order as shipped (tracking number optional).
3. **Sample received.** When the parcel arrives, match the code on the vial to the order and set
   *Sample received*. The date goes on the tracking page and, later, on the report. Each sample now gets its
   laboratory number (`S-XXXXXX`), shown next to its code on the order page; the report prints it as "Sample no.".
4. **In analysis / Analysis complete.** Set these as the work progresses.
5. **Report.** On the order, choose *Write report* for the sample. The editor is prefilled from the order
   and shows the finished sheet next to the form while you type. Fill in the result rows (test, method,
   result, specification, outcome); *Presets* add the usual rows for a peptide, heavy metals, endotoxin or
   sterility. Optionally attach the chromatogram as CSV and the instrument report as PDF. The draft saves
   itself. *Preview PDF* shows the document, *Publish report* opens a check page, and *Sign and publish*
   issues it. The report is signed, the PDF exists immediately, the customer gets an email if they left an
   address, and once every sample of the order has a report the order becomes "Report issued".
6. **Afterwards.** A report is listed under Public results only when the customer allowed it. If a value
   was wrong, *Correct report* adds a new signed revision with a note; *Revoke* withdraws a report with a
   stated reason. Neither removes anything: earlier revisions stay visible.

The catalog (tests, categories, add-ons, prices, texts) is edited under **Tests**.

## 8. Customer accounts

Accounts are optional. A guest orders with nothing but the order ID; an email address is optional too.

- Sign up at `/signup`, sign in at `/signin`. The account area (`/account`) lists orders, reports and
  account details. An order placed with an email address joins the account whose confirmed address is the
  same. An order placed without one can be attached with its order ID until its first report is published.
  The example order belongs to no account.
- Sessions are stored on the server, in the `sessions` table; the cookie holds only a random, signed ID.
  Signing out ends the session for every copy of the cookie. Sessions end after 30 idle days, admin sessions
  after 12 hours. Every session from before this version ended at the update, so people sign in once more.
- Passwords are stored as salted hashes. Changing or resetting a password ends every other session.
- Two-step sign-in (an authenticator app) can be switched on under Security. Eight one-time recovery codes
  are shown once; without them and without the phone there is no way back in, because the admin has no tool
  to reset a customer's two-step sign-in.
- Deleting an account removes the customer record. The orders stay reachable with their order IDs and the
  reports stay verifiable.
- Sign-in, sign-up and reset requests, order pages, `/track` and report look-ups are rate-limited in memory;
  the counters reset when the server restarts. A report look-up is counted at most once per visitor per day.

## 9. Reports: how they work, and what they do not prove

- A report has an ID of the form `VD-XXXXXX-XXXX` (prefix configurable) and lives at `/verify/<ID>`.
- When issued, the record is serialised to canonical JSON, hashed with SHA-256 and signed with Ed25519.
  The private key is created on the first start in `data/keys/certificate-signing-key.pem`. **Back it up.**
- Each revision stores the hash of the previous one. Database triggers reject any UPDATE or DELETE on issued
  revisions. The page re-checks hash, signature and chain on every load and shows the result.
- Anyone can repeat the check: `/verify/<ID>.json` returns the signed bytes and the signature,
  `/verify/public-key.pem` the public key.
- A report never shows the order ID, because the order ID opens the order. The sample is identified on the
  report by a random laboratory number (`S-XXXXXX`, kept with the sample from the moment the order is marked
  received, and shown next to the sample code in the admin), printed as "Sample no." on the page and in the
  PDF. It is taken from the signed sample record, so the editor cannot change it; the editor's Task field
  starts with the same number and is printed only when it says something else.
  Publishing refuses an order ID in any field and in any spelling `/track` accepts: `ORD-7VYK7` or `ORD 7VYK7`
  always, `ORD7VYK7` or the five characters alone when they name an existing order. Ordinary words ("ordinary",
  "ordering", "Ordnance") are not taken for one. Reports issued before this rule keep what they were signed with;
  revoke and reissue them if needed.
- The editor fills in the content specification from the declared amount, in its unit: `10 mg` gives
  `9.0 – 11.0 mg`, `100 mg/mL` gives `90.0 – 110.0 mg/mL`. Other declarations leave it empty.
- The chromatogram is drawn from the exported instrument trace when one is attached, and otherwise from the
  integrated peak table. The report states which of the two it is.
- The PDF is set in Geist. For the scripts Geist lacks it uses system fonts: characters missing from the Geist
  subsets come from the other Geist Mono subsets in `node_modules` (Latin Extended, Cyrillic, Vietnamese), then
  from DejaVu Sans (Greek, arrows, mathematical signs) and Noto Sans CJK or WenQuanYi Zen Hei (Chinese, Japanese,
  Korean). The Docker image installs the Debian packages `fonts-dejavu-core` and `fonts-wqy-zenhei` for this;
  without Docker, install the same packages on the server. Only a character that no installed font has is
  replaced: Greek letters and arrows are written out (`alpha`, `->`), anything else is printed as its code
  (`[U+6F22]`) with a note in the footer, never as "?".

A signature proves that a record has not changed since it was issued and that it was issued by the holder of
the key. **It does not make a measurement true.** The values on a report are whatever was entered.

**Sample reports and the example order.** The 12 seeded reports, the report of the example order and
stand-alone sample reports (Reports > New sample report) contain example data. They carry a "Sample report"
flag and the line "example data, not a real measurement" on the page, in lists and in the PDF, and that
marking cannot be switched off. The first start also creates the example order `ORD-EXAMP`, a guest order
that went through every step (`/order/example` opens it); `npm run demo` adds it to an existing install.
Public figures on the site leave all sample data out. Remove it before opening the service: Admin >
Dashboard > *Remove* under Sample reports. That deletes the sample reports and the example order with its
history and emails, and never changes a real order. Start without sample data by setting
`SEED_SAMPLE_CERTIFICATES=false`.

Sample data created by an older version carries older numbers: the seeded sample reports print only their Task
number (`#S-0001`; their old sample code `SAMPLE-01` is not printed), and the example order's report prints a Task
`#00001` next to its Sample no. To bring the sample data of an existing install up to date, remove it (Admin >
Dashboard > *Remove*) and create it again with `npm run seed` (Docker: `docker compose exec app npm run seed`),
which adds only what is missing. Real reports are not affected.

## 10. Tests

```bash
npm test                 # all suites
npm run test:site        # public site, orders, reports, admin sign-in
npm run test:accounts    # customer accounts
npm run test:security    # sessions, cross-site checks, rate limits, admin sign-in limits
npm run test:report      # report page, PDF (one A4 page), no order ID on reports, print
npm run test:orders      # attaching orders, turnaround, revoked reports, cart editing
npm run test:admin       # purge, mail flashes, admin forms, statistics without sample data
npm run test:visual      # header, menu, focus rings, contrast, palette
npm run test:content     # copy, legal pages, emails, sitemap and meta tags
```

Each suite starts a throw-away instance with its own data directory and checks over HTTP. The site suite
covers all public pages, a complete order with add-ons, the uniqueness of crypto amounts, tracking by order
ID, the status emails through a local SMTP sink, publishing a report, signature verification with an
independent Ed25519 check, tamper detection, that the QR codes on the page and inside the PDF decode to the
right `/verify` address, and the admin login. The accounts suite covers sign-up, sign-in, two-step sign-in,
password reset, email change, attaching orders, isolation between customers and deletion.

## 11. Design and images

The whole palette is in `public/css/theme.css`, loaded last on every page: ink, paper and one green
(`#3d8957`, with a light tint `#e0f0e4`). Red appears only on a failed result. To change the accent, change
it there and in the colour constants at the top of `src/pdf.js` and `src/mail.js` (the account emails use the
layout of `src/mail.js`), and in the three logo files in `public/img/site/`.

The photographs are listed in `images.md`. Replace a file in `public/img/site/` under the same name and the
site uses the new one. The link-preview image (`og.jpg`), the app icons and `public/site.webmanifest` are listed there too.

`/preview` holds the clickable design mockups this build was made from. It is marked as a mockup on every
page, sent with `noindex` and disallowed in `robots.txt`, but it should still be deleted (`public/preview/`)
before opening the service.

## 12. Backups

Everything worth keeping is in the data directory (`labdata` volume):

```bash
docker compose exec app node -e "require('node:sqlite');const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/lab.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker compose cp app:/data ./backup-$(date +%F)
```

Keep `keys/certificate-signing-key.pem` somewhere safe and private. Whoever holds it can sign reports.

## 13. Layout of the code

```
server.js               Express app, security headers, sessions (stored in the sessions table), first-boot seed
src/config.js           environment (.env)
src/db.js               SQLite schema and helpers, settings, audit log
src/catalog.js          seed catalog: tests, categories, add-ons
src/seed.js             seeding and purging of sample data
src/store.js            read models for the public pages
src/certs.js            report content, signing, revisions, verification, drafts
src/chromatogram.js     chromatogram geometry shared by page and PDF
src/pdf.js              the report as a one-page PDF
src/orders.js           order life cycle and status history
src/payments.js         crypto quotes, Stripe, bank transfer
src/accounts.js         customer accounts, two-step sign-in, account emails
src/mail.js             email templates and outbox
src/routes/             site.js, checkout.js, verify.js, account.js, admin.js
src/views/              Nunjucks templates (partials/sheet.njk is the report sheet)
public/css/             site.css, account.css, doc.css (report), admin.css, theme.css (palette)
public/                 js, images, preview (design mockups)
tests/run.mjs           end-to-end checks of the site
tests/accounts.mjs      end-to-end checks of customer accounts
tests/<area>.mjs        regression checks per area (security, report, orders, admin, visual, content)
```

## 14. Before opening the service

- **Sample data and mockups.** Purge the sample reports (section 9) and delete `public/preview/`.
- **Company details.** Pages, emails and PDFs say "Company details coming soon" until the Company section
  under Settings is filled in.

- **Legal review.** `/terms` and `/privacy` are working templates. Have them reviewed for your jurisdiction.
- **Handling of samples.** Receiving, storing and analysing some of the substances in the catalog (anabolic
  steroids, prescription medicines, anything that turns out to be a controlled drug) requires licences in most
  countries. Remove from the catalog what the laboratory is not licensed to handle.
- **Claims.** The site says the laboratory is independent and sells no substances, and describes specific
  methods and detection limits. Make sure each statement is true for the actual laboratory, and edit the texts
  under Tests and in `src/views/pages/` where it is not.
- **Reviews.** There is no review section; none were invented.
