/* Page geometry for the document scanner: find a page's corners in a photo, straighten
 * it, and clean it up. Plain JS on RGBA images ({ data, width, height }), so the same
 * code runs on the phone and in Node tests. */
(function (root) {
  'use strict';

  function makeImage(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }

  // Area-average downscale to a luminance plane, longest side `max`.
  function grayDown(img, max) {
    var k = Math.min(1, max / Math.max(img.width, img.height));
    var w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
    var out = new Float32Array(w * h), cnt = new Float32Array(w * h), d = img.data;
    for (var y = 0; y < img.height; y++) {
      var oy = Math.min(h - 1, Math.floor(y * k));
      for (var x = 0; x < img.width; x++) {
        var i = (y * img.width + x) * 4, o = oy * w + Math.min(w - 1, Math.floor(x * k));
        out[o] += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        cnt[o]++;
      }
    }
    for (var j = 0; j < out.length; j++) out[j] /= cnt[j] || 1;
    return { g: out, w: w, h: h, k: k };
  }

  function boxBlur(src, w, h, r) {
    var tmp = new Float32Array(src.length), out = new Float32Array(src.length), x, y, s, n;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        s = 0; n = 0;
        for (var dx = -r; dx <= r; dx++) { var xx = x + dx; if (xx >= 0 && xx < w) { s += src[y * w + xx]; n++; } }
        tmp[y * w + x] = s / n;
      }
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        s = 0; n = 0;
        for (var dy = -r; dy <= r; dy++) { var yy = y + dy; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; n++; } }
        out[y * w + x] = s / n;
      }
    }
    return out;
  }

  /* ---------------- finding the page ---------------- */

  // Edges vote for straight lines (a Hough transform restricted to each edge's own
  // direction); the best-supported quadrilateral of two near-horizontal and two
  // near-vertical lines is the page. Returns corners TL, TR, BR, BL in image pixels, or
  // null when nothing page-like stands out.
  function detectQuad(img) {
    var s = grayDown(img, 320), w = s.w, h = s.h;
    var g = boxBlur(boxBlur(s.g, w, h, 1), w, h, 1);
    var mag = new Float32Array(w * h), ang = new Float32Array(w * h), x, y, i;
    for (y = 1; y < h - 1; y++) {
      for (x = 1; x < w - 1; x++) {
        i = y * w + x;
        var gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
        var gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
        mag[i] = Math.hypot(gx, gy);
        ang[i] = Math.atan2(gy, gx);
      }
    }
    // Strong edges only: the top 12 % of gradient, thinned to local maxima across the edge.
    var sorted = Array.prototype.slice.call(mag).sort(function (a, b) { return a - b; });
    var thr = Math.max(24, sorted[Math.floor(sorted.length * 0.88)]);
    var edge = new Uint8Array(w * h), pts = [];
    for (y = 2; y < h - 2; y++) {
      for (x = 2; x < w - 2; x++) {
        i = y * w + x;
        if (mag[i] < thr) continue;
        var dx = Math.round(Math.cos(ang[i])), dy = Math.round(Math.sin(ang[i]));
        if (mag[i] < mag[i + dy * w + dx] || mag[i] < mag[i - dy * w - dx]) continue;
        edge[i] = 1;
        pts.push(x, y, ang[i]);
      }
    }
    if (pts.length < 60) return null;

    var D = Math.ceil(Math.hypot(w, h)), NT = 180, acc = new Float32Array(NT * (2 * D + 1));
    var COS = new Float32Array(NT), SIN = new Float32Array(NT);
    for (var t = 0; t < NT; t++) { COS[t] = Math.cos(t * Math.PI / NT); SIN[t] = Math.sin(t * Math.PI / NT); }
    for (i = 0; i < pts.length; i += 3) {
      var a = pts[i + 2]; if (a < 0) a += Math.PI;      // line normal, 0..π
      var t0 = Math.round(a * NT / Math.PI);
      for (var dt = -8; dt <= 8; dt++) {
        var tt = ((t0 + dt) % NT + NT) % NT;
        var r = Math.round(pts[i] * COS[tt] + pts[i + 1] * SIN[tt]);
        acc[tt * (2 * D + 1) + r + D] += 1;
      }
    }
    // Peaks, suppressing neighbours, best first.
    var lines = [];
    for (var round = 0; round < 24; round++) {
      var best = 0, bi = -1;
      for (i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; bi = i; }
      if (bi < 0 || best < Math.min(w, h) * 0.12) break;
      var bt = Math.floor(bi / (2 * D + 1)), br = bi % (2 * D + 1) - D;
      lines.push({ t: bt * Math.PI / NT, r: br, votes: best });
      for (dt = -6; dt <= 6; dt++) {
        var t2 = ((bt + dt) % NT + NT) % NT, flip = (bt + dt < 0 || bt + dt >= NT) ? -1 : 1;
        for (var dr = -6; dr <= 6; dr++) {
          var rr = flip * br + dr;
          if (rr >= -D && rr <= D) acc[t2 * (2 * D + 1) + rr + D] = 0;
        }
      }
    }
    var horiz = [], vert = [];
    lines.forEach(function (l) {
      var deg = l.t * 180 / Math.PI;                    // normal angle
      if (Math.abs(deg - 90) < 35) horiz.push(l);
      else if (deg < 35 || deg > 145) vert.push(l);
    });
    if (horiz.length < 2 || vert.length < 2) return null;

    function cross(p, q) {
      var c1 = Math.cos(p.t), s1 = Math.sin(p.t), c2 = Math.cos(q.t), s2 = Math.sin(q.t);
      var det = c1 * s2 - s1 * c2;
      if (Math.abs(det) < 1e-6) return null;
      return { x: (p.r * s2 - q.r * s1) / det, y: (c1 * q.r - c2 * p.r) / det };
    }
    function support(p, q) {           // share of a side backed by edge pixels
      var n = Math.max(12, Math.round(Math.hypot(q.x - p.x, q.y - p.y) / 2)), hit = 0;
      for (var k = 1; k < n; k++) {
        var px = Math.round(p.x + (q.x - p.x) * k / n), py = Math.round(p.y + (q.y - p.y) * k / n), on = 0;
        for (var oy = -1; oy <= 1 && !on; oy++) for (var ox = -1; ox <= 1 && !on; ox++) {
          var xx = px + ox, yy = py + oy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h && edge[yy * w + xx]) on = 1;
        }
        hit += on;
      }
      return hit / (n - 1);
    }
    var area0 = w * h, bestQ = null, bestScore = 0;
    for (var a1 = 0; a1 < horiz.length; a1++) for (var a2 = a1 + 1; a2 < horiz.length; a2++) {
      for (var b1 = 0; b1 < vert.length; b1++) for (var b2 = b1 + 1; b2 < vert.length; b2++) {
        var H1 = horiz[a1], H2 = horiz[a2], V1 = vert[b1], V2 = vert[b2];
        var c = [cross(H1, V1), cross(H1, V2), cross(H2, V2), cross(H2, V1)];
        if (c.some(function (p) { return !p || p.x < -w * 0.08 || p.y < -h * 0.08 || p.x > w * 1.08 || p.y > h * 1.08; })) continue;
        var q = order(c);
        var ar = polyArea(q);
        if (ar < area0 * 0.12 || !convex(q)) continue;
        var sides = [support(q[0], q[1]), support(q[1], q[2]), support(q[2], q[3]), support(q[3], q[0])];
        var weakest = Math.min.apply(null, sides);
        if (weakest < 0.18) continue;
        var score = (sides[0] + sides[1] + sides[2] + sides[3]) / 4 * (0.75 + 0.25 * Math.sqrt(ar / area0)) * (0.7 + 0.3 * weakest);
        if (score > bestScore) { bestScore = score; bestQ = q; }
      }
    }
    if (!bestQ || bestScore < 0.32) return null;
    return { corners: bestQ.map(function (p) { return { x: p.x / s.k, y: p.y / s.k }; }), score: bestScore };
  }

  function polyArea(q) {
    var a = 0;
    for (var i = 0; i < q.length; i++) { var p = q[i], n = q[(i + 1) % q.length]; a += p.x * n.y - n.x * p.y; }
    return Math.abs(a) / 2;
  }

  function convex(q) {
    var sign = 0;
    for (var i = 0; i < 4; i++) {
      var a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      var z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(z) < 1e-9) return false;
      if (sign && Math.sign(z) !== sign) return false;
      sign = Math.sign(z);
    }
    return true;
  }

  // Corners in TL, TR, BR, BL order whatever order they came in.
  function order(pts) {
    var cx = 0, cy = 0;
    pts.forEach(function (p) { cx += p.x / 4; cy += p.y / 4; });
    var s = pts.slice().sort(function (a, b) { return Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx); });
    // From -π: TL comes first when sorted by angle around the centre.
    var tl = 0, best = Infinity;
    s.forEach(function (p, i) { var v = p.x + p.y; if (v < best) { best = v; tl = i; } });
    return [s[tl], s[(tl + 1) % 4], s[(tl + 2) % 4], s[(tl + 3) % 4]];
  }

  // A frame-filling default for when no page was found: 4 % in from each edge.
  function defaultQuad(w, h) {
    var m = 0.04;
    return [{ x: w * m, y: h * m }, { x: w * (1 - m), y: h * m }, { x: w * (1 - m), y: h * (1 - m) }, { x: w * m, y: h * (1 - m) }];
  }

  /* ---------------- straightening ---------------- */

  // 3×3 homography taking the unit-rectangle corners (0,0)…(W,H) to the quad corners.
  function homography(W, H, q) {
    var src = [[0, 0], [W, 0], [W, H], [0, H]], A = [], b = [];
    for (var i = 0; i < 4; i++) {
      var x = src[i][0], y = src[i][1], u = q[i].x, v = q[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    for (var c = 0; c < 8; c++) {                     // Gaussian elimination, partial pivot
      var p = c;
      for (var r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      var tmp = A[c]; A[c] = A[p]; A[p] = tmp; var tb = b[c]; b[c] = b[p]; b[p] = tb;
      for (r = 0; r < 8; r++) {
        if (r === c) continue;
        var f = A[r][c] / A[c][c];
        for (var k = c; k < 8; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    var h = b.map(function (v, i) { return v / A[i][i]; });
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  // The page's true width ÷ height. Perspective shortens the far edge, so side lengths
  // alone squash the page; with the photo's size known, the camera's focal length can be
  // recovered from the four corners and the real proportions with it (Zhang & He,
  // "Whiteboard scanning and image enhancement"). Falls back to the side lengths when
  // the view is nearly square-on and that estimate is unstable.
  function trueAspect(q, imgW, imgH) {
    var d = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y); };
    var naive = (d(q[0], q[1]) + d(q[3], q[2])) / (d(q[0], q[3]) + d(q[1], q[2]));
    if (!imgW || !imgH) return naive;
    var u0 = imgW / 2, v0 = imgH / 2;
    var m1 = [q[0].x, q[0].y, 1], m2 = [q[1].x, q[1].y, 1], m3 = [q[3].x, q[3].y, 1], m4 = [q[2].x, q[2].y, 1];
    var cross = function (a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; };
    var dot = function (a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
    var k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
    var k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    var n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1];
    var n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1];
    var L = Math.max(imgW, imgH), f = 0;
    if (Math.abs(n2[2] * n3[2]) > 1e-9) {
      var f2 = -((n2[0] * n3[0] - (n2[0] * n3[2] + n2[2] * n3[0]) * u0 + n2[2] * n3[2] * u0 * u0) +
                 (n2[1] * n3[1] - (n2[1] * n3[2] + n2[2] * n3[1]) * v0 + n2[2] * n3[2] * v0 * v0)) / (n2[2] * n3[2]);
      f = f2 > 0 ? Math.sqrt(f2) : 0;
      // Phone cameras: focal length roughly 0.5–3× the long side; anything else is noise.
      if (f < L * 0.4 || f > L * 5) f = 0;
    }
    // Tilted one way only (one pair of edges still parallel), the corners cannot reveal
    // the focal length: assume a typical phone main camera (26 mm equivalent).
    if (!f) f = L * 0.75;
    var norm = function (n) {
      var a = (n[0] - u0 * n[2]) / f, b = (n[1] - v0 * n[2]) / f;
      return a * a + b * b + n[2] * n[2];
    };
    var r = Math.sqrt(norm(n2) / norm(n3));
    return isFinite(r) && r > 0.2 && r < 5 ? r : naive;
  }

  // Output size for a quad: true proportions, the longest side capped at maxSide and
  // never more pixels than the photo actually has there.
  function quadSize(q, maxSide, imgW, imgH) {
    var d = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y); };
    var aspect = trueAspect(q, imgW, imgH);
    var span = Math.max(d(q[0], q[1]), d(q[3], q[2]), d(q[0], q[3]), d(q[1], q[2]));
    var long = Math.min(maxSide || 2200, span * 1.15);
    return aspect >= 1 ? { w: Math.round(long), h: Math.max(1, Math.round(long / aspect)) }
                       : { w: Math.max(1, Math.round(long * aspect)), h: Math.round(long) };
  }

  function warp(img, q, W, H) {
    var m = homography(W, H, q), out = makeImage(W, H), s = img.data, d = out.data;
    var iw = img.width, ih = img.height;
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var z = m[6] * x + m[7] * y + 1;
        var u = (m[0] * x + m[1] * y + m[2]) / z, v = (m[3] * x + m[4] * y + m[5]) / z;
        var o = (y * W + x) * 4;
        if (u < 0) u = 0; if (v < 0) v = 0; if (u > iw - 1.001) u = iw - 1.001; if (v > ih - 1.001) v = ih - 1.001;
        var x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
        var i00 = (y0 * iw + x0) * 4, i10 = i00 + 4, i01 = i00 + iw * 4, i11 = i01 + 4;
        for (var c = 0; c < 3; c++) {
          d[o + c] = (s[i00 + c] * (1 - fx) + s[i10 + c] * fx) * (1 - fy) + (s[i01 + c] * (1 - fx) + s[i11 + c] * fx) * fy;
        }
        d[o + 3] = 255;
      }
    }
    return out;
  }

  function rotate90(img, turns) {
    turns = ((turns % 4) + 4) % 4;
    if (!turns) return img;
    var w = img.width, h = img.height, W = turns % 2 ? h : w, H = turns % 2 ? w : h;
    var out = makeImage(W, H), s = img.data, d = out.data;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var nx, ny;
        if (turns === 1) { nx = h - 1 - y; ny = x; }
        else if (turns === 2) { nx = w - 1 - x; ny = h - 1 - y; }
        else { nx = y; ny = w - 1 - x; }
        var i = (y * w + x) * 4, o = (ny * W + nx) * 4;
        d[o] = s[i]; d[o + 1] = s[i + 1]; d[o + 2] = s[i + 2]; d[o + 3] = 255;
      }
    }
    return out;
  }

  /* ---------------- clean-up filters ---------------- */

  // Paper brightness across the page, so shadows and uneven light can be divided out.
  // Taken per 32-px block as a bright percentile. Only blocks that look like paper —
  // bright and colourless — count; the level under pictures and dark areas is filled in
  // from the paper around them, so a photo is not mistaken for shadow and bleached.
  function paperLevel(img) {
    var B = 32, gw = Math.ceil(img.width / B), gh = Math.ceil(img.height / B), d = img.data;
    var grid = new Float32Array(gw * gh * 3);
    var hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (var by = 0; by < gh; by++) {
      for (var bx = 0; bx < gw; bx++) {
        hist[0].fill(0); hist[1].fill(0); hist[2].fill(0);
        var n = 0;
        for (var y = by * B; y < Math.min(img.height, by * B + B); y += 2) {
          for (var x = bx * B; x < Math.min(img.width, bx * B + B); x += 2) {
            var i = (y * img.width + x) * 4;
            hist[0][d[i]]++; hist[1][d[i + 1]]++; hist[2][d[i + 2]]++; n++;
          }
        }
        for (var c = 0; c < 3; c++) {
          var want = n * 0.9, acc = 0, v = 0;
          for (; v < 255; v++) { acc += hist[c][v]; if (acc >= want) break; }
          grid[(by * gw + bx) * 3 + c] = v;
        }
      }
    }
    var nb = gw * gh, lum = new Float32Array(nb), ok = new Uint8Array(nb), k;
    for (k = 0; k < nb; k++) lum[k] = grid[k * 3] * 0.299 + grid[k * 3 + 1] * 0.587 + grid[k * 3 + 2] * 0.114;
    var ref = Array.prototype.slice.call(lum).sort(function (a, b) { return a - b; })[Math.floor(nb * 0.8)];
    var have = 0;
    for (k = 0; k < nb; k++) {
      var r = grid[k * 3], g = grid[k * 3 + 1], b = grid[k * 3 + 2];
      var chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum[k] >= ref * 0.72 && chroma <= 32) { ok[k] = 1; have++; }
    }
    if (!have) {                       // nothing paper-like: one level for the whole page
      for (k = 0; k < nb; k++) { grid[k * 3] = grid[k * 3 + 1] = grid[k * 3 + 2] = Math.max(40, ref); ok[k] = 1; }
    }
    // Fill the rest from paper neighbours, ring by ring.
    for (var pass = 0; pass < gw + gh && have < nb; pass++) {
      var next = ok.slice();
      for (by = 0; by < gh; by++) for (bx = 0; bx < gw; bx++) {
        k = by * gw + bx;
        if (ok[k]) continue;
        var sum = [0, 0, 0], cnt = 0;
        for (var yy = by - 1; yy <= by + 1; yy++) for (var xx = bx - 1; xx <= bx + 1; xx++) {
          if (yy < 0 || xx < 0 || yy >= gh || xx >= gw || !ok[yy * gw + xx]) continue;
          var j = yy * gw + xx;
          sum[0] += grid[j * 3]; sum[1] += grid[j * 3 + 1]; sum[2] += grid[j * 3 + 2]; cnt++;
        }
        if (cnt) { grid[k * 3] = sum[0] / cnt; grid[k * 3 + 1] = sum[1] / cnt; grid[k * 3 + 2] = sum[2] / cnt; next[k] = 1; have++; }
      }
      ok = next;
    }
    // A light 3×3 smoothing so block edges never show.
    var out = new Float32Array(grid.length);
    for (by = 0; by < gh; by++) for (bx = 0; bx < gw; bx++) for (c = 0; c < 3; c++) {
      var s = 0, n2 = 0;
      for (yy = Math.max(0, by - 1); yy <= Math.min(gh - 1, by + 1); yy++) {
        for (xx = Math.max(0, bx - 1); xx <= Math.min(gw - 1, bx + 1); xx++) { s += grid[(yy * gw + xx) * 3 + c]; n2++; }
      }
      out[(by * gw + bx) * 3 + c] = Math.max(40, s / n2);
    }
    return { grid: out, gw: gw, gh: gh, B: B };
  }

  function paperAt(p, x, y, c) {
    var gx = Math.min(p.gw - 1, Math.max(0, x / p.B - 0.5)), gy = Math.min(p.gh - 1, Math.max(0, y / p.B - 0.5));
    var x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(p.gw - 1, x0 + 1), y1 = Math.min(p.gh - 1, y0 + 1);
    var fx = gx - x0, fy = gy - y0, g = p.grid;
    return (g[(y0 * p.gw + x0) * 3 + c] * (1 - fx) + g[(y0 * p.gw + x1) * 3 + c] * fx) * (1 - fy) +
           (g[(y1 * p.gw + x0) * 3 + c] * (1 - fx) + g[(y1 * p.gw + x1) * 3 + c] * fx) * fy;
  }

  // mode: 'auto' (even, white paper, colours kept), 'gray', 'bw' (crisp black text on
  // white) or 'original'.
  function enhance(img, mode) {
    if (mode === 'original') return img;
    var p = paperLevel(img), out = makeImage(img.width, img.height), s = img.data, d = out.data;
    var w = img.width, h = img.height;
    // Paper level is smooth, so it is looked up every 4 px and reused.
    for (var y = 0; y < h; y++) {
      var lv = null, lx = -99;
      for (var x = 0; x < w; x++) {
        if (x - lx >= 4) { lv = [paperAt(p, x, y, 0), paperAt(p, x, y, 1), paperAt(p, x, y, 2)]; lx = x; }
        var i = (y * w + x) * 4, r = s[i] / lv[0], g = s[i + 1] / lv[1], b = s[i + 2] / lv[2];
        // Lift the paper to white and deepen the ink a little.
        r = curve(r); g = curve(g); b = curve(b);
        if (mode === 'auto') { d[i] = r * 255; d[i + 1] = g * 255; d[i + 2] = b * 255; }
        else {
          var l = 0.299 * r + 0.587 * g + 0.114 * b;
          if (mode === 'bw') l = l < 0.55 ? 0 : l > 0.8 ? 1 : (l - 0.55) / 0.25;
          d[i] = d[i + 1] = d[i + 2] = l * 255;
        }
        d[i + 3] = 255;
      }
    }
    return out;
  }

  function curve(v) {
    if (v >= 0.9) return 1;
    v = v / 0.9;
    return v < 0 ? 0 : Math.pow(v, 1.25);
  }

  var api = { detectQuad: detectQuad, defaultQuad: defaultQuad, order: order, quadSize: quadSize, trueAspect: trueAspect,
              homography: homography, warp: warp, rotate90: rotate90, enhance: enhance };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DocGeom = api;
})(typeof self !== 'undefined' ? self : this);
