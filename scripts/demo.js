#!/usr/bin/env node
'use strict';
// Usage: npm run demo
// Adds the example order (an order that went through every step, with a signed sample report) to an
// existing install, when there is none. "Purge sample reports" on the admin dashboard removes it again.
const config = require('../src/config');
const seed = require('../src/seed');

if (seed.exampleExists()) {
  console.log('The example order exists already. Nothing was changed.');
} else {
  const made = seed.seedExampleOrder();
  if (!made) {
    console.log('No example order was created: none of the tests it uses (semaglutide, tirzepatide, retatrutide, BPC-157) is active in the catalog. On a new install, start the server once first so the catalog exists.');
    process.exitCode = 1;
  } else {
    console.log(`Example order ${made.orderNo} created, with sample report ${made.publicId}.`);
    console.log(`  Order   ${config.BASE_URL}/order/${made.orderNo}`);
    console.log(`  Report  ${config.BASE_URL}/verify/${made.publicId}`);
    console.log(`  Admin   ${config.BASE_URL}/admin/orders/${made.orderNo}`);
  }
}
