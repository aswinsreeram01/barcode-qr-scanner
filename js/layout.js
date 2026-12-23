/* Page layout for Word conversion: from a straightened page image and the text pieces
 * read off it, work out lines, paragraphs, alignment, pictures (logos, photos, emoji)
 * and reading order. Plain JS so it runs in Node tests; font matching is passed in. */
(function (root) {
  'use strict';

  function median(a) {
    if (!a.length) return 0;
    var s = a.slice().sort(function (x, y) { return x - y; });
    return s[Math.floor(s.length / 2)];
  }

  function union(a, b) {
    return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
  }

  function overlapArea(a, b) {
    var w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    return w > 0 && h > 0 ? w * h : 0;
  }

  function area(b) { return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0); }

  /* ---------------- pictures ---------------- */

  // Anything on the page that is not paper and not under recognised text — logos,
  // photos, emoji, signatures — grouped into rectangles. Worked at half size.
  function findPictures(img, pieces, lineH) {
    var S = 2, w = Math.ceil(img.width / S), h = Math.ceil(img.height / S), d = img.data, W = img.width;
    var mask = new Uint8Array(w * h);
    var edge = Math.max(3, Math.round(Math.min(w, h) * 0.012));
    for (var y = edge; y < h - edge; y++) {
      for (var x = edge; x < w - edge; x++) {
        var i = ((y * S) * W + x * S) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
        var lum = 0.299 * r + 0.587 * g + 0.114 * b, chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum < 205 || chroma > 45) mask[y * w + x] = 1;
      }
    }
    pieces.forEach(function (p) {
      var b = p.box;
      for (var yy = Math.max(0, Math.floor(b.y0 / S)); yy < Math.min(h, Math.ceil(b.y1 / S)); yy++) {
        for (var xx = Math.max(0, Math.floor(b.x0 / S)); xx < Math.min(w, Math.ceil(b.x1 / S)); xx++) mask[yy * w + xx] = 0;
      }
    });
    // Join the parts of one picture: dilate by about a third of a text line.
    var R = Math.max(2, Math.round(lineH / S / 3)), grown = new Uint8Array(w * h);
    var rowRun = new Uint8Array(w * h);
    for (y = 0; y < h; y++) {
      var last = -1e9;
      for (x = 0; x < w; x++) { if (mask[y * w + x]) last = x; if (x - last <= R) rowRun[y * w + x] = 1; }
      last = 1e9;
      for (x = w - 1; x >= 0; x--) { if (mask[y * w + x]) last = x; if (last - x <= R) rowRun[y * w + x] = 1; }
    }
    for (x = 0; x < w; x++) {
      var lastY = -1e9;
      for (y = 0; y < h; y++) { if (rowRun[y * w + x]) lastY = y; if (y - lastY <= R) grown[y * w + x] = 1; }
      lastY = 1e9;
      for (y = h - 1; y >= 0; y--) { if (rowRun[y * w + x]) lastY = y; if (lastY - y <= R) grown[y * w + x] = 1; }
    }
    var seen = new Uint8Array(w * h), stack = new Int32Array(w * h), pics = [];
    for (var start = 0; start < w * h; start++) {
      if (!grown[start] || seen[start]) continue;
      var top = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, ink = 0;
      stack[top++] = start; seen[start] = 1;
      while (top) {
        var p = stack[--top], px = p % w, py = (p - px) / w;
        if (mask[p]) ink++;
        if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (px > 0 && grown[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
        if (px < w - 1 && grown[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
        if (py > 0 && grown[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[top++] = p - w; }
        if (py < h - 1 && grown[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[top++] = p + w; }
      }
      // The dilation added R on every side; take it back off.
      var box = { x0: (x0 + R) * S, y0: (y0 + R) * S, x1: (x1 - R + 1) * S, y1: (y1 - R + 1) * S };
      var bw = box.x1 - box.x0, bh = box.y1 - box.y0;
      if (bw <= 0 || bh <= 0) continue;
      var small = Math.max(bw, bh) < lineH * 0.45 || ink < 12;
      var rule = Math.min(bw, bh) < Math.max(4, lineH * 0.18);   // lines and borders
      if (!small && !rule) pics.push({ box: box });
    }
    // Pictures that touch or nearly touch are one picture.
    for (var merged = true; merged;) {
      merged = false;
      for (var a = 0; a < pics.length && !merged; a++) for (var c = a + 1; c < pics.length && !merged; c++) {
        var A = pics[a].box, B = pics[c].box, gap = lineH * 0.3;
        if (A.x0 - gap < B.x1 && B.x0 - gap < A.x1 && A.y0 - gap < B.y1 && B.y0 - gap < A.y1) {
          pics[a].box = union(A, B); pics.splice(c, 1); merged = true;
        }
      }
    }
    return pics;
  }

  /* ---------------- lines ---------------- */

  // Pieces on the same row, without a big gap between them, form one line.
  function buildLines(pieces) {
    var sorted = pieces.slice().sort(function (a, b) { return (a.box.y0 + a.box.y1) - (b.box.y0 + b.box.y1); });
    var rows = [];
    sorted.forEach(function (p) {
      var ph = p.box.y1 - p.box.y0, mid = (p.box.y0 + p.box.y1) / 2, row = null;
      for (var i = rows.length - 1; i >= 0 && i >= rows.length - 3; i--) {
        var r = rows[i], rh = r.box.y1 - r.box.y0;
        var ov = Math.min(r.box.y1, p.box.y1) - Math.max(r.box.y0, p.box.y0);
        if (ov > 0.5 * Math.min(ph, rh) && Math.abs(mid - (r.box.y0 + r.box.y1) / 2) < 0.5 * Math.max(ph, rh)) { row = r; break; }
      }
      if (row) { row.pieces.push(p); row.box = union(row.box, p.box); }
      else rows.push({ pieces: [p], box: { x0: p.box.x0, y0: p.box.y0, x1: p.box.x1, y1: p.box.y1 } });
    });
    var lines = [];
    rows.forEach(function (r) {
      r.pieces.sort(function (a, b) { return a.box.x0 - b.box.x0; });
      var h = r.box.y1 - r.box.y0, cur = null;
      r.pieces.forEach(function (p) {
        if (cur && p.box.x0 - cur.box.x1 > 2.2 * h) cur = null;          // a column gap
        if (!cur) { cur = { pieces: [], inline: [], box: { x0: p.box.x0, y0: p.box.y0, x1: p.box.x1, y1: p.box.y1 } }; lines.push(cur); }
        cur.pieces.push(p);
        cur.box = union(cur.box, p.box);
      });
    });
    lines.forEach(function (l) {
      l.text = l.pieces.map(function (p) { return p.text; }).join(' ');
    });
    return lines;
  }

  // Height of the small letters: the band of rows where a line's ink is densest. Steadier
  // than the full ink height, which depends on which capitals and descenders occur.
  function xHeight(img, box) {
    var d = img.data, W = img.width, prof = [];
    var x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(W, Math.ceil(box.x1));
    var y0 = Math.max(0, Math.floor(box.y0)), y1 = Math.min(img.height, Math.ceil(box.y1));
    for (var y = y0; y < y1; y++) {
      var n = 0;
      for (var x = x0; x < x1; x++) { var i = (y * W + x) * 4; if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 150) n++; }
      prof.push(n);
    }
    var max = Math.max.apply(null, prof.concat([0]));
    if (!max) return 0;
    var rows = prof.filter(function (n) { return n >= max * 0.45; }).length;
    return rows;
  }

  // The reader sometimes runs words together ("storemanager"). Where the ink has a gap
  // as wide as a word space between two characters, put the space back.
  function respace(img, p, xh) {
    if (!p.xs || p.xs.length !== p.text.length || p.text.length < 3 || !xh) return p.text;
    var d = img.data, W = img.width, b = p.box, empty = [];
    var x0 = Math.max(0, Math.floor(b.x0)), x1 = Math.min(W, Math.ceil(b.x1));
    var y0 = Math.max(0, Math.floor(b.y0)), y1 = Math.min(img.height, Math.ceil(b.y1));
    for (var x = x0; x < x1; x++) {
      var ink = 0;
      for (var y = y0; y < y1 && !ink; y++) { var i = (y * W + x) * 4; if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 160) ink = 1; }
      empty.push(!ink);
    }
    // Gaps between inked runs; a word space is one clearly wider than the line's usual
    // letter gap (monospaced text has wide letter gaps of its own).
    var runs = [], run = 0, started = false;
    for (x = 0; x <= empty.length; x++) {
      if (x < empty.length && empty[x]) { run++; continue; }
      if (started && run && x < empty.length) runs.push({ w: run, at: x0 + x - run / 2 });
      started = true;
      run = 0;
    }
    var widths = runs.map(function (r) { return r.w; }).sort(function (a, c) { return a - c; });
    var usual = widths.length ? widths[Math.floor(widths.length / 2)] : 0;
    var need = Math.max(xh * 0.42, usual * 2.2);
    var gaps = runs.filter(function (r) { return r.w >= need; }).map(function (r) { return r.at; });
    var out = '', t = p.text;
    for (var k = 0; k < t.length; k++) {
      out += t[k];
      if (k < t.length - 1 && t[k] !== ' ' && t[k + 1] !== ' ' && !/[.,;:!?)\]%]/.test(t[k + 1])) {
        for (var g = 0; g < gaps.length; g++) if (gaps[g] > p.xs[k] && gaps[g] < p.xs[k + 1]) { out += ' '; break; }
      }
    }
    return out;
  }

  // Ink extent of a line, and its colour: the darkest quarter of its pixels.
  function measureInk(img, box) {
    var d = img.data, W = img.width, top = -1, bottom = -1, sum = [0, 0, 0], n = 0;
    var x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(W, Math.ceil(box.x1));
    var y0 = Math.max(0, Math.floor(box.y0)), y1 = Math.min(img.height, Math.ceil(box.y1));
    var lums = [];
    for (var y = y0; y < y1; y++) {
      var rowInk = 0;
      for (var x = x0; x < x1; x += 2) {
        var i = (y * W + x) * 4, l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (l < 150) { rowInk++; lums.push(l, d[i], d[i + 1], d[i + 2]); }
      }
      if (rowInk >= 2) { if (top < 0) top = y; bottom = y; }
    }
    if (top < 0) return { inkH: (y1 - y0) * 0.7, color: '000000' };
    // Colour of the darkest quarter of ink pixels — the solid middle of the strokes.
    var idx = [];
    for (var k = 0; k < lums.length; k += 4) idx.push(k);
    idx.sort(function (a, b) { return lums[a] - lums[b]; });
    idx.slice(0, Math.max(1, Math.floor(idx.length / 4))).forEach(function (k) {
      sum[0] += lums[k + 1]; sum[1] += lums[k + 2]; sum[2] += lums[k + 3]; n++;
    });
    var rgb = sum.map(function (s) { return Math.round(s / n); });
    var chroma = Math.max.apply(null, rgb) - Math.min.apply(null, rgb);
    var color = chroma < 40 && Math.max.apply(null, rgb) < 110 ? '000000'
      : rgb.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('');
    return { inkTop: top, inkBottom: bottom, inkH: bottom - top + 1, color: color };
  }

  /* ---------------- reading order ---------------- */

  // Recursive XY cut: split at the widest empty band across or down the page, so a
  // two-column page reads one column after the other.
  function readingOrder(items, lineH) {
    if (items.length <= 1) return items.slice();
    function gaps(axis) {
      var a0 = axis === 'y' ? 'y0' : 'x0', a1 = axis === 'y' ? 'y1' : 'x1';
      var iv = items.map(function (it) { return [it.box[a0], it.box[a1]]; }).sort(function (p, q) { return p[0] - q[0]; });
      var best = { size: 0, at: 0 }, end = iv[0][1];
      for (var i = 1; i < iv.length; i++) {
        if (iv[i][0] > end && iv[i][0] - end > best.size) best = { size: iv[i][0] - end, at: (iv[i][0] + end) / 2 };
        end = Math.max(end, iv[i][1]);
      }
      return best;
    }
    var gy = gaps('y'), gx = gaps('x');
    // A column gutter has to be clearly wider than the spacing between lines.
    var useX = gx.size > lineH * 1.2 && gx.size / 2 > gy.size;
    var cut = useX ? gx : gy, key = useX ? 'x' : 'y';
    if (cut.size <= 0) {
      return items.slice().sort(function (a, b) { return a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0; });
    }
    var first = [], second = [];
    items.forEach(function (it) { ((it.box[key + '0'] + it.box[key + '1']) / 2 < cut.at ? first : second).push(it); });
    if (!first.length || !second.length) {
      return items.slice().sort(function (a, b) { return a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0; });
    }
    return readingOrder(first, lineH).concat(readingOrder(second, lineH));
  }

  /* ---------------- paragraphs ---------------- */

  var BULLET = /^\s*([•·▪◦‣\-–*]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s/;

  function sameParagraph(a, b, col) {
    var ha = a.box.y1 - a.box.y0, hb = b.box.y1 - b.box.y0;
    if (b.box.y0 - a.box.y1 > 0.9 * Math.min(ha, hb)) return false;       // paragraph gap
    if (b.box.y0 < a.box.y1 - 0.3 * hb) return false;                      // not below it
    if (Math.abs(a.sizePx - b.sizePx) > 0.15 * Math.max(a.sizePx, b.sizePx)) return false;
    var ov = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0);
    if (ov < 0.3 * Math.min(a.box.x1 - a.box.x0, b.box.x1 - b.box.x0)) return false;
    if (BULLET.test(b.text)) return false;
    // A line that stops well short of its column's right edge ended its paragraph, and so
    // did a finished sentence that stops short of it at all.
    var colW = col.x1 - col.x0;
    if (a.box.x1 < col.x1 - 0.15 * colW) return false;
    if (/[.!?:]["'”’)]?$/.test(a.text) && a.box.x1 < col.x1 - 0.03 * colW) return false;
    return true;
  }

  // The column a line sits in: as far left and right as the lines overlapping it reach.
  function column(lines, l) {
    var c = { x0: l.box.x0, x1: l.box.x1 };
    lines.forEach(function (o) {
      if (Math.min(o.box.x1, l.box.x1) - Math.max(o.box.x0, l.box.x0) > 0) {
        c.x0 = Math.min(c.x0, o.box.x0); c.x1 = Math.max(c.x1, o.box.x1);
      }
    });
    return c;
  }

  function alignOf(lines, contentL, contentR) {
    var cw = contentR - contentL, tol = Math.max(6, cw * 0.015);
    var lefts = lines.map(function (l) { return l.box.x0; }), rights = lines.map(function (l) { return l.box.x1; });
    var centres = lines.map(function (l) { return (l.box.x0 + l.box.x1) / 2; });
    var spread = function (a) { return Math.max.apply(null, a) - Math.min.apply(null, a); };
    var mid = (contentL + contentR) / 2;
    if (lines.length === 1) {
      var l = lines[0].box;
      if (Math.abs((l.x0 + l.x1) / 2 - mid) < cw * 0.03 && l.x0 > contentL + cw * 0.08) return 'center';
      if (Math.abs(l.x1 - contentR) < tol && l.x0 > mid) return 'right';
      return 'left';
    }
    var body = lines.slice(1);
    var leftOk = spread(body.map(function (l) { return l.box.x0; })) < tol;
    var rightOk = spread(rights.slice(0, -1)) < tol;
    if (leftOk && rightOk && lines.length >= 3) return 'both';
    if (leftOk) return 'left';
    if (rightOk && spread(rights) < tol) return 'right';
    if (spread(centres) < tol * 2) return 'center';
    return spread(lefts) < tol * 3 ? 'left' : 'left';
  }

  /* ---------------- the page ---------------- */

  /* img: the straightened page (RGBA); pieces: [{ text, box, mean }] from the reader;
   * opts.widthPt: the page's real width in points;
   * opts.match(lines) → { family, bold, sizePx } for a paragraph, or null. */
  function analyze(img, pieces, opts) {
    opts = opts || {};
    var ptPerPx = (opts.widthPt || 595.28) / img.width;
    // Pieces the reader was unsure of, or with nothing readable in them, are left to the
    // picture finder: emoji and decorative marks end up here.
    var text = pieces.filter(function (p) {
      return p.text && p.mean >= 0.6 && /[0-9A-Za-zÀ-ɏ]/.test(p.text);
    });
    var lineH = median(text.map(function (p) { return p.box.y1 - p.box.y0; })) || img.height / 60;
    var pics = findPictures(img, text, lineH);

    // Text that sits inside a picture belongs to it (a logo's wordmark, a caption baked
    // into a photo): keep it as part of the picture.
    text = text.filter(function (p) {
      for (var i = 0; i < pics.length; i++) {
        if (overlapArea(p.box, pics[i].box) > 0.6 * area(p.box) && area(pics[i].box) > 2.5 * area(p.box) &&
            area(pics[i].box) < 0.25 * img.width * img.height) {
          pics[i].box = union(pics[i].box, p.box);
          return false;
        }
      }
      return true;
    });

    text.forEach(function (p) { p.text = respace(img, p, xHeight(img, p.box)); });
    var lines = buildLines(text);
    lines.forEach(function (l) {
      var m = measureInk(img, l.box), xh = xHeight(img, l.box);
      l.inkH = m.inkH;
      l.color = m.color;
      // Small letters are about half an em tall in most text faces.
      l.sizePx = xh ? xh / 0.5 : m.inkH / 0.8;
    });

    // Small pictures level with a line of text are part of it (emoji, icons).
    pics = pics.filter(function (pic) {
      var b = pic.box, bh = b.y1 - b.y0, cy = (b.y0 + b.y1) / 2;
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i], lh = l.box.y1 - l.box.y0;
        if (bh > lh * 1.5 || cy < l.box.y0 - lh * 0.3 || cy > l.box.y1 + lh * 0.3) continue;
        if (b.x0 > l.box.x1 + lh * 4 || b.x1 < l.box.x0 - lh * 4) continue;
        l.inline.push(pic);
        l.box = union(l.box, b);
        return false;
      }
      return true;
    });

    var contentL = Infinity, contentR = -Infinity, contentT = Infinity, contentB = -Infinity;
    lines.concat(pics).forEach(function (it) {
      contentL = Math.min(contentL, it.box.x0); contentR = Math.max(contentR, it.box.x1);
      contentT = Math.min(contentT, it.box.y0); contentB = Math.max(contentB, it.box.y1);
    });
    if (!isFinite(contentL)) { contentL = 0; contentR = img.width; contentT = 0; contentB = img.height; }

    var order = readingOrder(lines.map(function (l) { return { box: l.box, line: l }; })
      .concat(pics.map(function (p) { return { box: p.box, pic: p }; })), lineH);

    var blocks = [], para = null;
    order.forEach(function (it) {
      if (it.pic) { para = null; blocks.push({ type: 'image', box: it.pic.box }); return; }
      var l = it.line, prev = para && para.lines[para.lines.length - 1];
      if (para && sameParagraph(prev, l, column(lines, prev))) { para.lines.push(l); para.box = union(para.box, l.box); }
      else { para = { type: 'para', lines: [l], box: l.box }; blocks.push(para); }
    });

    blocks.forEach(function (b) {
      if (b.type !== 'para') return;
      var ls = b.lines;
      b.align = alignOf(ls, contentL, contentR);
      b.sizePx = median(ls.map(function (l) { return l.sizePx; }));
      b.color = ls[0].color;
      b.family = null;
      b.bold = false;
      if (opts.match) {
        var m = opts.match(ls.slice().sort(function (p, q) { return q.text.length - p.text.length; }).slice(0, 2), img);
        if (m) { b.family = m.family; b.bold = m.bold; if (m.sizePx) b.sizePx = m.sizePx; b.fontScore = m.score; }
      }
      // Line pitch (baseline to baseline) for multi-line paragraphs.
      b.pitchPx = ls.length > 1 ? median(ls.slice(1).map(function (l, i) { return l.box.y0 - ls[i].box.y0; })) : null;
      var bodyLeft = ls.length > 1 ? median(ls.slice(1).map(function (l) { return l.box.x0; })) : ls[0].box.x0;
      b.indentPx = Math.max(0, bodyLeft - contentL);
      b.firstPx = ls[0].box.x0 - bodyLeft;
      b.text = joinLines(ls);
    });

    return {
      widthPt: img.width * ptPerPx, heightPt: img.height * ptPerPx, ptPerPx: ptPerPx,
      content: { x0: contentL, y0: contentT, x1: contentR, y1: contentB },
      lineH: lineH, lines: lines, blocks: blocks
    };
  }

  // A paragraph's text, lines joined; a word broken with a hyphen at a line end is
  // rejoined.
  function joinLines(lines) {
    var out = '';
    lines.forEach(function (l, i) {
      var t = l.text;
      if (!i) { out = t; return; }
      if (/[a-z]-$/.test(out) && /^[a-z]/.test(t)) out = out.slice(0, -1) + t;
      else out += ' ' + t;
    });
    return out;
  }

  var api = { analyze: analyze, readingOrder: readingOrder, joinLines: joinLines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Layout = api;
})(typeof self !== 'undefined' ? self : this);
