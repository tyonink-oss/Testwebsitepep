'use strict';
// The company details from Settings > Company, written the same way in the footer, on the legal pages,
// on the contact page, in every email and on every report. Until a legal name is saved, every one of
// those places says "Company details coming soon"; an empty field adds nothing.
const PENDING = 'Company details coming soon';

const companyParts = (S) => (S.company_name
  ? [S.company_name, S.company_address, S.company_country, S.company_reg && `Reg. ${S.company_reg}`, S.company_vat && `VAT ${S.company_vat}`].filter(Boolean)
  : []);
const companyLine = (S) => (S.company_name ? companyParts(S).join(' · ') : PENDING);

module.exports = { PENDING, companyParts, companyLine };
