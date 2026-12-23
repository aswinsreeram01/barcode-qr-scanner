/* Writes a PDF of scanned pages: each page is its JPEG, optionally with the text read
 * off it laid invisibly on top so the PDF can be searched and its text selected. */
(function (root) {
  'use strict';

  // Windows-1252 bytes for the few common characters outside Latin-1; anything else
  // becomes "?" in the hidden text layer (the page image is unaffected).
  var CP1252 = { 0x20AC: 0x80, 0x2026: 0x85, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94,
                 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2122: 0x99 };

  function pdfString(text) {
    var out = '(';
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i), b = c < 256 ? c : (CP1252[c] || 63);
      if (b === 40 || b === 41 || b === 92) out += '\\' + String.fromCharCode(b);
      else if (b < 32 || b > 126) out += '\\' + ('00' + b.toString(8)).slice(-3);
      else out += String.fromCharCode(b);
    }
    return out + ')';
  }

  function num(v) { return (Math.round(v * 100) / 100).toString(); }

  /* pages: [{ jpeg: Uint8Array, width, height (image px), widthPt, heightPt,
   *           lines: [{ text, x, y, w, h }] (image px, optional) }]
   * measure(text) → width of the text in Helvetica at 1 pt, so each hidden line can be
   * stretched to cover the words it belongs to. */
  function build(pages, measure, info) {
    var enc = new TextEncoder(), chunks = [], offsets = [], size = 0;
    function put(x) { var b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); size += b.length; }
    function obj(n, body) { offsets[n] = size; put(n + ' 0 obj\n'); body(); put('\nendobj\n'); }

    var FONT = 3, first = 4, per = 3;        // 1 catalog, 2 pages, 3 font, then 3 per page
    put('%PDF-1.4\n');
    put(new Uint8Array([37, 226, 227, 207, 211, 10]));   // binary marker comment

    var kids = pages.map(function (p, i) { return (first + i * per) + ' 0 R'; }).join(' ');
    obj(1, function () { put('<< /Type /Catalog /Pages 2 0 R >>'); });
    obj(2, function () { put('<< /Type /Pages /Kids [' + kids + '] /Count ' + pages.length + ' >>'); });
    obj(FONT, function () { put('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); });

    pages.forEach(function (p, i) {
      var n = first + i * per, W = p.widthPt, H = p.heightPt, sx = W / p.width, sy = H / p.height;
      var cs = 'q ' + num(W) + ' 0 0 ' + num(H) + ' 0 0 cm /Im0 Do Q\n';
      if (p.lines && p.lines.length) {
        cs += 'BT 3 Tr\n';                     // render mode 3: text is invisible
        p.lines.forEach(function (l) {
          if (!l.text || !l.text.trim()) return;
          var fs = Math.max(1, l.h * sy * 0.82), natural = measure ? measure(l.text) * fs : l.text.length * fs * 0.5;
          var scale = natural > 0 ? Math.max(10, Math.min(400, 100 * (l.w * sx) / natural)) : 100;
          var baseY = H - (l.y + l.h * 0.8) * sy;
          cs += '/F1 ' + num(fs) + ' Tf ' + num(scale) + ' Tz 1 0 0 1 ' + num(l.x * sx) + ' ' + num(baseY) + ' Tm ' + pdfString(l.text) + ' Tj\n';
        });
        cs += 'ET\n';
      }
      var content = enc.encode(cs);
      obj(n, function () {
        put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + num(W) + ' ' + num(H) + '] ' +
            '/Resources << /XObject << /Im0 ' + (n + 2) + ' 0 R >> /Font << /F1 ' + FONT + ' 0 R >> >> ' +
            '/Contents ' + (n + 1) + ' 0 R >>');
      });
      obj(n + 1, function () {
        put('<< /Length ' + content.length + ' >>\nstream\n'); put(content); put('\nendstream');
      });
      obj(n + 2, function () {
        put('<< /Type /XObject /Subtype /Image /Width ' + p.width + ' /Height ' + p.height +
            ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.jpeg.length + ' >>\nstream\n');
        put(p.jpeg); put('\nendstream');
      });
    });

    var infoN = first + pages.length * per;
    obj(infoN, function () {
      put('<< /Producer ' + pdfString('Scan') + (info && info.title ? ' /Title ' + pdfString(info.title) : '') + ' >>');
    });
    var xref = size, total = infoN + 1;
    put('xref\n0 ' + total + '\n0000000000 65535 f \n');
    for (var k = 1; k < total; k++) put(('0000000000' + offsets[k]).slice(-10) + ' 00000 n \n');
    put('trailer\n<< /Size ' + total + ' /Root 1 0 R /Info ' + infoN + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');

    var out = new Uint8Array(size), at = 0;
    chunks.forEach(function (c) { out.set(c, at); at += c.length; });
    return out;
  }

  // Page size in points for a scan of w × h pixels: A4 or US Letter when the shape is
  // close to one of them, otherwise A4 width with the scan's own proportions.
  function pageSize(w, h) {
    var portrait = h >= w, r = Math.max(w, h) / Math.min(w, h);
    var a4 = [595.28, 841.89], letter = [612, 792], s;
    if (Math.abs(r - 841.89 / 595.28) < 0.06) s = a4;
    else if (Math.abs(r - 792 / 612) < 0.05) s = letter;
    else s = [595.28, 595.28 * r];
    return portrait ? { w: s[0], h: s[1] } : { w: s[1], h: s[0] };
  }

  var api = { build: build, pageSize: pageSize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Pdf = api;
})(typeof self !== 'undefined' ? self : this);
