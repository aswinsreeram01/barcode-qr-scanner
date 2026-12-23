/* Guesses the font of scanned text. The words are known (they were just read), so each
 * candidate font draws the same words and the closest match in width, shape and weight
 * wins. Word's own fonts cannot be shipped, so freely licensed look-alikes with the same
 * proportions stand in for them; the Word file names the real font. Browser only. */
(function (root) {
  'use strict';

  var FAMILIES = [
    { word: 'Arial', file: 'arimo' },
    { word: 'Times New Roman', file: 'tinos' },
    { word: 'Courier New', file: 'cousine' },
    { word: 'Calibri', file: 'carlito' },
    { word: 'Cambria', file: 'caladea' },
    { word: 'Georgia', file: 'gelasio' },
    { word: 'Comic Sans MS', file: 'comic-neue' }
  ];
  var WEIGHTS = [400, 700];
  var ROWS = 28;          // comparison grid height
  var DRAW = 64;          // px size candidates are drawn at

  var loading = null, canvas = null, ctx = null;

  function load(base) {
    if (loading) return loading;
    var all = [];
    FAMILIES.forEach(function (f) {
      WEIGHTS.forEach(function (w) {
        var face = new FontFace('Scan ' + f.file, 'url(' + base + f.file + '-latin-' + w + '-normal.woff2)', { weight: String(w) });
        document.fonts.add(face);
        all.push(face.load());
      });
    });
    loading = Promise.all(all);
    loading.catch(function () { loading = null; });
    return loading;
  }

  // Ink coverage (0..1) of a grey plane, cropped to the ink and shrunk to ROWS high.
  function normalise(gray, w, h, paper, ink) {
    var x0 = w, y0 = h, x1 = -1, y1 = -1, span = Math.max(1, paper - ink), cov = new Float32Array(w * h);
    var rows = new Uint32Array(h);
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var c = (paper - gray[y * w + x]) / span;
      c = c < 0 ? 0 : c > 1 ? 1 : c;
      cov[y * w + x] = c;
      if (c > 0.5) rows[y]++;
    }
    // Only this line's own band of ink: from its densest row out to the first empty rows,
    // so a neighbouring line's descenders or capitals poking into the crop are left out.
    var peak = 0;
    for (y = 1; y < h; y++) if (rows[y] > rows[peak]) peak = y;
    if (!rows[peak]) return null;
    var top = peak, bottom = peak;
    while (top > 0 && (rows[top - 1] || (top > 1 && rows[top - 2]))) top--;
    while (bottom < h - 1 && (rows[bottom + 1] || (bottom < h - 2 && rows[bottom + 2]))) bottom++;
    for (y = top; y <= bottom; y++) for (x = 0; x < w; x++) {
      if (cov[y * w + x] > 0.5) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < x0 || y1 - y0 < 4) return null;
    var bw = x1 - x0 + 1, bh = y1 - y0 + 1, cols = Math.max(8, Math.round(ROWS * bw / bh));
    var out = new Float32Array(cols * ROWS), cnt = new Float32Array(cols * ROWS), dens = 0;
    for (y = y0; y <= y1; y++) for (x = x0; x <= x1; x++) {
      var gy = Math.min(ROWS - 1, Math.floor((y - y0) * ROWS / bh)), gx = Math.min(cols - 1, Math.floor((x - x0) * cols / bw));
      out[gy * cols + gx] += cov[y * w + x]; cnt[gy * cols + gx]++;
      if (cov[y * w + x] > 0.5) dens++;     // hard-edged ink: blur must not pass for bold
    }
    for (var i = 0; i < out.length; i++) out[i] /= cnt[i] || 1;
    return { grid: out, cols: cols, aspect: bw / bh, h: bh, density: dens / (bw * bh) };
  }

  // The scanned line, from the page image: grey, with paper and ink levels from its own
  // histogram so lighting and print darkness do not matter.
  function scanned(img, box) {
    var x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
    var x1 = Math.min(img.width, Math.ceil(box.x1)), y1 = Math.min(img.height, Math.ceil(box.y1));
    var w = x1 - x0, h = y1 - y0;
    if (w < 8 || h < 6) return null;
    var g = new Float32Array(w * h), d = img.data, hist = new Uint32Array(256);
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var i = ((y + y0) * img.width + x + x0) * 4, v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      g[y * w + x] = v; hist[v | 0]++;
    }
    var n = w * h, acc = 0, ink = 0, paper = 255;
    for (var v2 = 0; v2 < 256; v2++) { acc += hist[v2]; if (acc >= n * 0.03) { ink = v2; break; } }
    acc = 0;
    for (v2 = 255; v2 >= 0; v2--) { acc += hist[v2]; if (acc >= n * 0.3) { paper = v2; break; } }
    return normalise(g, w, h, paper, ink);
  }

  function drawn(text, family, weight) {
    if (!canvas) { canvas = document.createElement('canvas'); ctx = canvas.getContext('2d', { willReadFrequently: true }); }
    ctx.font = weight + ' ' + DRAW + 'px "Scan ' + family.file + '"';
    var w = Math.ceil(ctx.measureText(text).width) + 16, h = Math.ceil(DRAW * 1.6);
    if (canvas.width < w) canvas.width = w;
    if (canvas.height < h) canvas.height = h;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#000';
    ctx.font = weight + ' ' + DRAW + 'px "Scan ' + family.file + '"';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, 8, DRAW * 1.2);
    var d = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) g[i] = d[i * 4];
    return normalise(g, w, h, 255, 0);
  }

  // Shape similarity of two coverage grids, the second stretched to the first's width.
  function similarity(a, b) {
    var num = 0, den = 0;
    for (var y = 0; y < ROWS; y++) for (var x = 0; x < a.cols; x++) {
      var bx = Math.min(b.cols - 1, Math.floor(x * b.cols / a.cols));
      var p = a.grid[y * a.cols + x], q = b.grid[y * b.cols + bx];
      num += 2 * p * q; den += p * p + q * q;
    }
    return den ? num / den : 0;
  }

  // A line's extent without its inline pictures.
  function textBox(l) {
    if (!l.pieces || !l.pieces.length) return l.box;
    return l.pieces.reduce(function (b, p) {
      return { x0: Math.min(b.x0, p.box.x0), y0: Math.min(b.y0, p.box.y0), x1: Math.max(b.x1, p.box.x1), y1: Math.max(b.y1, p.box.y1) };
    }, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  }

  /* lines: [{ text, box }] from one paragraph (the longest first); img: the page.
   * Returns { family (Word's name), bold, sizePx, score } or null. */
  function match(lines, img) {
    var totals = {}, sizes = {}, used = 0;
    lines.forEach(function (l) {
      var text = l.text.trim();
      if (text.replace(/\s/g, '').length < 3) return;
      var s = scanned(img, textBox(l));
      if (!s) return;
      used++;
      FAMILIES.forEach(function (f) {
        WEIGHTS.forEach(function (w) {
          var r = drawn(text, f, w);
          if (!r) return;
          var key = f.word + '|' + w;
          var widthFit = Math.exp(-5 * Math.abs(Math.log(r.aspect / s.aspect)));
          var weightFit = Math.exp(-6 * Math.abs(r.density - s.density));
          var score = similarity(s, r) * widthFit * weightFit;
          totals[key] = (totals[key] || 0) + score;
          (sizes[key] = sizes[key] || []).push(DRAW * s.h / r.h);
        });
      });
    });
    if (!used) return null;
    var best = null, bestScore = -1;
    Object.keys(totals).forEach(function (k) { if (totals[k] > bestScore) { bestScore = totals[k]; best = k; } });
    var parts = best.split('|'), sz = sizes[best].slice().sort(function (a, b) { return a - b; });
    return { family: parts[0], bold: parts[1] === '700', sizePx: sz[Math.floor(sz.length / 2)], score: bestScore / used };
  }

  var api = { load: load, match: match, FAMILIES: FAMILIES };
  root.FontMatch = api;
})(typeof self !== 'undefined' ? self : this);
