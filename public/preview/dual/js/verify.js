// The check a certificate page runs in the visitor's own browser. Nothing here is staged:
// each step is reported when its promise settles, with what was actually computed.
//   1 fetch the signed record (the JSON the laboratory serves for this certificate)
//   2 SHA-256 over the signed bytes, compared with the hash printed on the certificate
//   3 the published key, identified by the SHA-256 of its encoding
//   4 the Ed25519 signature over the same bytes
//   5 the results shown on the page, compared with the values inside the signed record

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (s) => Uint8Array.from(atob(s.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
const pemBody = (pem) => pem.replace(/-----[A-Z ]+-----/g, '');
const at = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

export async function* verifyRecord(url, shown) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`The record could not be fetched (${response.status}).`);
  const rec = await response.json();
  const bytes = new TextEncoder().encode(rec.signed_payload);
  yield { label: 'Signed record fetched', ok: true, detail: `${bytes.length} bytes, revision ${rec.revision}` };

  const digest = hex(await crypto.subtle.digest('SHA-256', bytes));
  yield { label: 'SHA-256 of those bytes equals the certificate hash', ok: digest === rec.sha256, detail: digest };

  const der = b64(pemBody(rec.public_key_pem));
  const keyId = hex(await crypto.subtle.digest('SHA-256', der)).slice(0, 16);
  yield { label: 'Public key is the published key', ok: keyId === rec.key_id, detail: `key ${keyId}` };

  let signatureOk = null, why = '';
  try {
    const key = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']);
    signatureOk = await crypto.subtle.verify({ name: 'Ed25519' }, key, b64(rec.signature_base64), bytes);
  } catch (e) { why = 'This browser cannot check Ed25519 signatures.'; }
  yield { label: 'Ed25519 signature fits these bytes', ok: signatureOk, detail: why || `${rec.signature_base64.slice(0, 28)}…` };

  const record = JSON.parse(rec.signed_payload);
  let same = 0;
  for (const [path, value] of shown) if (at(record, path) === value) same += 1;
  yield { label: 'Results on this page equal the signed values', ok: same === shown.length, detail: `${same} of ${shown.length} values compared` };
}
