# Daltonproof

Website of an independent analytical testing laboratory. Customers order an analysis, send in a sample,
follow the order by its ID and receive a signed certificate of analysis that anyone can verify.
The laboratory sells analyses, not substances.

- **Public site**: test catalog (89 analyses, 12 add-ons), order flow, payment (crypto with a unique exact
  amount per order, Stripe card checkout, bank transfer), shipping instructions, order tracking by order ID,
  certificate verification, public results.
- **Certificates**: rendered live from the database, signed with Ed25519, append-only revisions, interactive
  chromatogram, PDF with QR code.
- **Admin**: one account with optional 2FA; orders, tests, certificates, settings, outbox, audit log.

Stack: Node.js 22 (built-in SQLite), Express, Nunjucks, PDFKit. No build step, no external services required.

---

## 1. Run it locally

```bash
npm install
npm run dev          # http://localhost:8090
```

On the first start the catalog and 12 sample certificates are created in `./data` (not in git).
The log prints the URL and, as long as no admin exists, the one-time setup token for `/admin/setup`.

Useful while developing:

```bash
npm run seed -- --placeholder-wallets     # adds dummy wallet addresses so the crypto checkout can be walked through
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm run seed   # creates the admin from the shell
npm test                                   # end-to-end checks, see section 9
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
in the environment and run `npm start` behind any reverse proxy that terminates TLS.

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

Emails go out when an order is placed and at every status change, but only for orders that gave an address.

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
   *Sample received*. The date goes on the tracking page and, later, on the certificate.
4. **In analysis / Analysis complete.** Set these as the work progresses.
5. **Certificate.** On the order, choose *Create certificate* for the sample, enter the results
   (purity, masses, peak table, impurities, optional endotoxin; optionally the instrument trace as CSV and the
   instrument report as PDF), check the preview and issue. The certificate is signed, the PDF exists
   immediately, and once every sample of the order has a certificate the order becomes "Certificate issued".
6. **Afterwards.** Mark a certificate public to list it under Public results. If a value was wrong, *Revise*
   adds a new signed revision with a note; *Revoke* withdraws a certificate with a stated reason.
   Neither removes anything: earlier revisions stay visible.

The catalog (tests, categories, add-ons, prices, texts) is edited under **Tests**.

## 8. Certificates: how they work, and what they do not prove

- A certificate has an ID of the form `DP-XXXXXX-XXXX` (prefix configurable) and lives at `/verify/<ID>`.
- When issued, the record is serialised to canonical JSON, hashed with SHA-256 and signed with Ed25519.
  The private key is created on the first start in `data/keys/certificate-signing-key.pem`. **Back it up.**
- Each revision stores the hash of the previous one. Database triggers reject any UPDATE or DELETE on issued
  revisions. The page re-checks hash, signature and chain on every load and shows the result.
- Anyone can repeat the check: `/verify/<ID>.json` returns the signed bytes and the signature,
  `/verify/public-key.pem` the public key.
- The chromatogram is drawn from the exported instrument trace when one is attached, and otherwise from the
  integrated peak table. The certificate states which of the two it is.

A signature proves that a record has not changed since it was issued and that it was issued by the holder of
the key. **It does not make a measurement true.** The values on a certificate are whatever was entered.

**Sample records.** The 12 seeded certificates, and anything created with "Fill with example values", contain
generated example data. They are marked "Sample record: not an analytical result" on the page, in lists and as
a watermark on the PDF, and that marking cannot be switched off. Remove them before opening the service:
Admin > Dashboard > *Purge sample certificates*. Start without them by setting `SEED_SAMPLE_CERTIFICATES=false`.

## 9. Tests

```bash
npm test
```

Starts a throw-away instance with its own data directory and checks, over HTTP: all public pages, a complete
order with add-ons, the uniqueness of crypto amounts, tracking by order ID, the status emails through a local
SMTP sink, certificate issue, signature verification with an independent Ed25519 check, tamper detection,
that the QR codes on the page and inside the PDF decode to the right `/verify` address, and the admin login.

## 10. Images

See `images.md` for the image slots and `image-prompts.md` for a ready-made prompt that generates all six
photographs in one style. Put a file with the listed name in `public/img/site/` and it is used; delete it and
the site falls back to its drawings.

## 11. Backups

Everything worth keeping is in the data directory (`labdata` volume):

```bash
docker compose exec app node -e "require('node:sqlite');const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/lab.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker compose cp app:/data ./backup-$(date +%F)
```

Keep `keys/certificate-signing-key.pem` somewhere safe and private. Whoever holds it can sign certificates.

## 12. Layout of the code

```
server.js               Express app, security headers, sessions, first-boot seed
src/config.js           environment (.env)
src/db.js               SQLite schema and helpers, settings, audit log
src/catalog.js          seed catalog: tests, categories, add-ons
src/seed.js             seeding and purging of sample data
src/certs.js            certificate payload, signing, revisions, verification
src/chromatogram.js     chromatogram geometry shared by page and PDF
src/pdf.js              PDF certificate
src/orders.js           order life cycle and status history
src/payments.js         crypto quotes, Stripe, bank transfer
src/mail.js             email templates and outbox
src/routes/             site.js, checkout.js, verify.js, admin.js
src/views/              Nunjucks templates
public/                 css, js, images
tests/run.mjs           end-to-end checks
```

## 13. Before opening the service

- **Legal review.** `/terms` and `/privacy` are working templates. Have them reviewed for your jurisdiction.
- **Handling of samples.** Receiving, storing and analysing some of the substances in the catalog (anabolic
  steroids, prescription medicines, anything that turns out to be a controlled drug) requires licences in most
  countries. Remove from the catalog what the laboratory is not licensed to handle.
- **Claims.** The site says the laboratory is independent and sells no substances, and describes specific
  methods and detection limits. Make sure each statement is true for the actual laboratory, and edit the texts
  under Tests and in `src/views/pages/` where it is not.
- **Reviews.** There is no review section; none were invented.
