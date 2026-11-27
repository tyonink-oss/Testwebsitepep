'use strict';
// Placeholder router; replaced by the full admin in the next step.
const router = require('express').Router();
router.get('/', (req, res) => res.render('error', { title: 'Admin', code: 503, message: 'The admin area is being set up.' }));
module.exports = router;
