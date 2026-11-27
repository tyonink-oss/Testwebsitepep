'use strict';
const QRCode = require('qrcode');

// Module matrix, used for crisp vector rendering on screen and in the PDF.
function matrix(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  return { size: qr.modules.size, data: qr.modules.data };
}
function svg(text, { fg = '#14110f', bg = 'none', quiet = 2 } = {}) {
  const { size, data } = matrix(text);
  const dim = size + quiet * 2;
  let d = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!data[r * size + c]) continue;
      let w = 1;
      while (c + w < size && data[r * size + c + w]) w++;
      d += `M${c + quiet} ${r + quiet}h${w}v1h-${w}z`;
      c += w - 1;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QR code">` +
    (bg !== 'none' ? `<rect width="${dim}" height="${dim}" fill="${bg}"/>` : '') + `<path d="${d}" fill="${fg}"/></svg>`;
}
const png = (text, size = 600) => QRCode.toBuffer(text, { errorCorrectionLevel: 'M', margin: 3, width: size, color: { dark: '#14110fff', light: '#ffffffff' } });

module.exports = { matrix, svg, png };
