'use strict';
// Resolves a site image by base name. A photo (jpg/webp/png) in data/uploads/site or public/img/site wins;
// otherwise an SVG of the same name is used; otherwise the caller gets '' and falls back to its drawing.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const DIRS = [
  { dir: path.join(config.DATA_DIR, 'uploads', 'site'), url: '/media/site' },
  { dir: path.join(config.ROOT, 'public', 'img', 'site'), url: '/static/img/site' },
];
const EXTS = ['.jpg', '.jpeg', '.webp', '.png', '.svg'];
const cache = new Map();

function siteImage(name) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < 15000) return hit.url;
  let url = '';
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

module.exports = { siteImage, clearCache, DIRS, EXTS };
