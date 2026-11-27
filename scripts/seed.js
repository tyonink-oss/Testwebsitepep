#!/usr/bin/env node
'use strict';
// Usage: npm run seed [-- --no-samples] [-- --placeholder-wallets]
// Optionally creates the admin account from ADMIN_EMAIL / ADMIN_PASSWORD.
const seed = require('../src/seed');
const args = process.argv.slice(2);
const res = seed.seedAll({ samples: !args.includes('--no-samples'), wallets: args.includes('--placeholder-wallets') });
const admin = seed.ensureAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
console.log(`Catalog: ${res.tests} tests, ${res.addons} add-ons. Sample certificates created: ${res.sampleCertificates}.${admin ? ' Admin account created.' : ''}`);
