'use strict';
// Customer accounts: sign up, sign in, and an overview of the customer's orders and reports.
const express = require('express');
const router = express.Router();

router.get('/account', (req, res) => {
  if (!req.user) return res.redirect('/signin');
  res.render('account/overview', { title: 'My account' });
});

module.exports = router;
