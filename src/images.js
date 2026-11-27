'use strict';
// Resolves a product image by base name. A photo (jpg/webp/png) always wins over the SVG placeholder,
// and an upload in data/uploads/products wins over a file shipped in public/img/products.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const DIRS = [
  { dir: path.join(config.DATA_DIR, 'uploads', 'products'), url: '/media/products' },
  { dir: path.join(config.ROOT, 'public', 'img', 'products'), url: '/static/img/products' },
];
const EXTS = ['.jpg', '.jpeg', '.webp', '.png', '.svg'];
const cache = new Map();

function productImage(base, n = 1) {
  const name = n > 1 ? `${base}-${n}` : base;
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < 15000) return hit.url;
  let url = '/static/img/site/placeholder.svg';
  outer: for (const { dir, url: prefix } of DIRS) {
    for (const ext of EXTS) {
      const file = path.join(dir, name + ext);
      if (fs.existsSync(file)) { url = `${prefix}/${name}${ext}?v=${Math.floor(fs.statSync(file).mtimeMs / 1000).toString(36)}`; break outer; }
    }
  }
  cache.set(name, { url, at: Date.now() });
  return url;
}
const clearCache = () => cache.clear();

module.exports = { productImage, clearCache, DIRS, EXTS };
