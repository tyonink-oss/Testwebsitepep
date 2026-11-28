'use strict';
// Line icons (Lucide), inlined as SVG so pages need no icon font and no extra requests.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'node_modules', 'lucide-static', 'icons');
const cache = new Map();

function icon(name, cls = '') {
  const key = `${name}|${cls}`;
  if (cache.has(key)) return cache.get(key);
  let svg = '';
  try {
    svg = fs.readFileSync(path.join(DIR, `${String(name).replace(/[^a-z0-9-]/g, '')}.svg`), 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '').replace(/\s+class="[^"]*"/, '').replace(/\s*\n\s*/g, ' ').trim()
      .replace('<svg', `<svg class="ico${cls ? ' ' + cls.replace(/[^a-z0-9 _-]/gi, '') : ''}" aria-hidden="true"`);
  } catch { /* unknown icon name: render nothing */ }
  cache.set(key, svg);
  return svg;
}

module.exports = { icon };
