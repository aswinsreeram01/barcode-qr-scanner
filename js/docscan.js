/* Document scanner tab: capture pages (camera with page detection and auto capture, or
 * photos from the gallery), straighten and clean them up, and save them as a PDF or an
 * editable Word file. Pages are kept on the device until a new document is started.
 * Text reading is shared with the barcode side (window.ScanApp.ocrPage). */
/* global DocGeom, Pdf, Docx, Layout, FontMatch */
(function () {
  'use strict';

  var DETECT_MS = 180;            // live page detection cadence
  var STEADY_MS = 1100;           // a page this still is captured automatically
  var PHOTO_MAX = 3200;           // decode captured photos at most this big
  var PAGE_MAX = 2600;            // straightened page, longest side
  var SETTINGS_KEY = 'scan.settings.v1';
  var AUTO_KEY = 'scan.doc.auto.v1';
  var FILTERS = [['auto', 'Auto'], ['gray', 'Grey'], ['bw', 'B&W'], ['original', 'Original']];

  function $(id) { return document.getElementById(id); }
  var el = {
    stage: $('dstage'), video: $('dvideo'), quad: $('dquad'), idle: $('didle'), review: $('dreview'),
    page: $('dpage'), busy: $('dbusy'), busyText: $('dbusyText'), status: $('dstatus'),
    camControls: $('dcamControls'), importBtn: $('dimport'), shutter: $('dshutter'), shutterLabel: $('dshutterLabel'),
    auto: $('dauto'), torch: $('dtorch'), tools: $('dtools'), cropBtn: $('dcropBtn'), rotate: $('drotate'),
    filters: $('dfilters'), left: $('dleft'), right: $('dright'), del: $('ddelete'), cropTools: $('dcropTools'),
    cropDetect: $('dcropDetect'), cropReset: $('dcropReset'), cropDone: $('dcropDone'),
    count: $('dcount'), strip: $('dstrip'), newDoc: $('dnew'), add: $('dadd'), pdf: $('dpdf'), word: $('dword'),
    file: $('dfile'), gear: $('settingsBtn'), settings: $('settings'), searchable: $('setSearchable')
  };

  var state = {
    active: false, view: 'camera', stream: null, track: null, detTimer: null,
    live: null, steadySince: 0, armed: true, torchOn: false, auto: true,
    pages: [], current: -1, crop: null, cache: {}, ocr: {}, busy: false
  };

  var settings = { wordLayout: 'flow', searchablePdf: true };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (e) {}
  try { state.auto = localStorage.getItem(AUTO_KEY) !== '0'; } catch (e) {}

  /* ---------------- storage ---------------- */

  function db() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('scan-docs', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('pages', { keyPath: 'id' }); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function store(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction('pages', mode), out;
        var r = fn(t.objectStore('pages'));
        if (r) r.onsuccess = function () { out = r.result; };
        t.oncomplete = function () { d.close(); resolve(out); };
        t.onerror = t.onabort = function () { d.close(); reject(t.error); };
      });
    });
  }
  function savePage(p) {
    p.order = state.pages.indexOf(p);
    return store('readwrite', function (s) {
      return s.put({ id: p.id, order: p.order, photo: p.photo, quad: p.quad, rot: p.rot, filter: p.filter });
    }).catch(function () {});
  }
  function saveOrder() { state.pages.forEach(savePage); }

  /* ---------------- camera ---------------- */

  function startCamera() {
    if (state.stream || !navigator.mediaDevices) return;
    status('Starting the camera…');
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false
    }).then(function (stream) {
      if (!state.active || state.view !== 'camera') { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      state.stream = stream;
      state.track = stream.getVideoTracks()[0];
      el.video.srcObject = stream;
      var p = el.video.play(); if (p && p.catch) p.catch(function () {});
      try {
        var caps = state.track.getCapabilities ? state.track.getCapabilities() : {};
        if (caps.focusMode && caps.focusMode.indexOf('continuous') >= 0) state.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(function () {});
        el.torch.disabled = !caps.torch;
      } catch (e) {}
      el.stage.classList.add('live');
      state.armed = true;
      state.steadySince = 0;
      render();
      detectLoop();
    }).catch(function (err) {
      status(err && err.name === 'NotAllowedError'
        ? 'Camera permission was blocked. Allow it in the browser settings, or import photos instead.'
        : 'Could not start the camera. You can still import photos.', 'warn');
    });
  }

  function stopCamera() {
    window.clearTimeout(state.detTimer);
    if (state.stream) state.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
    state.stream = null; state.track = null; state.live = null; state.torchOn = false;
    try { el.video.srcObject = null; } catch (e) {}
    el.stage.classList.remove('live');
    drawLive();
  }

  var small = document.createElement('canvas'), smallCtx = small.getContext('2d', { willReadFrequently: true });

  function detectLoop() {
    window.clearTimeout(state.detTimer);
    if (!state.stream || state.view !== 'camera') return;
    var v = el.video;
    if (v.readyState >= 2 && v.videoWidth) {
      var k = 480 / Math.max(v.videoWidth, v.videoHeight);
      small.width = Math.round(v.videoWidth * k); small.height = Math.round(v.videoHeight * k);
      smallCtx.drawImage(v, 0, 0, small.width, small.height);
      var img = smallCtx.getImageData(0, 0, small.width, small.height);
      var q = DocGeom.detectQuad(img);
      var norm = q ? q.corners.map(function (c) { return { x: c.x / small.width, y: c.y / small.height }; }) : null;
      track(norm);
    }
    state.detTimer = window.setTimeout(detectLoop, DETECT_MS);
  }

  // Auto capture once the page has held still; then wait for it to change before the next.
  function track(norm) {
    var prev = state.live, now = Date.now();
    state.live = norm;
    if (!norm) {
      state.steadySince = 0;
      if (prev === null) state.armed = true;
      status(state.auto ? 'Looking for a page…' : 'Tap the shutter to capture.');
    } else {
      var moved = prev ? Math.max.apply(null, norm.map(function (c, i) { return Math.hypot(c.x - prev[i].x, c.y - prev[i].y); })) : 1;
      if (moved > 0.15) state.armed = true;
      if (moved > 0.02 || !state.steadySince) state.steadySince = now;
      if (state.auto && state.armed && !state.busy && now - state.steadySince >= STEADY_MS) {
        state.armed = false;
        capture();
      } else if (!state.busy) {
        status(!state.auto ? 'Page found. Tap the shutter to capture.'
          : state.armed ? 'Hold still…' : 'Captured. Turn to the next page.');
      }
    }
    drawLive();
  }

  // Page outline over the live picture (the video is object-fit: cover).
  function drawLive() {
    var c = el.quad, r = el.stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    var g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    var v = el.video;
    if (!state.live || !v.videoWidth || state.view !== 'camera') return;
    var s = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
    var ox = (r.width - v.videoWidth * s) / 2, oy = (r.height - v.videoHeight * s) / 2;
    g.beginPath();
    state.live.forEach(function (p, i) {
      var x = (ox + p.x * v.videoWidth * s) * dpr, y = (oy + p.y * v.videoHeight * s) * dpr;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    });
    g.closePath();
    g.fillStyle = 'rgba(88, 245, 200, .16)'; g.fill();
    g.lineWidth = 3 * dpr; g.strokeStyle = '#58f5c8'; g.stroke();
  }

  function grabPhoto() {
    var t = state.track;
    if (t && window.ImageCapture) {
      try {
        return new window.ImageCapture(t).takePhoto().catch(grabFrame);
      } catch (e) {}
    }
    return grabFrame();
  }
  function grabFrame() {
    var v = el.video, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return toBlob(c, 'image/jpeg', 0.92);
  }

  function capture() {
    if (state.busy || !state.stream) return;
    var hint = state.live;
    flash();
    busy('Capturing…');
    grabPhoto().then(function (blob) { return addPage(blob, hint); }).then(function (p) {
      done();
      status('Captured page ' + (state.pages.indexOf(p) + 1) + '. ' + (state.auto ? 'Turn to the next page.' : ''));
      renderStrip();
    }).catch(function (e) { done(); status('Could not capture: ' + e.message, 'warn'); });
  }

  /* ---------------- pages ---------------- */

  function decode(blob) {
    var opts = { imageOrientation: 'from-image' };
    var bmp = window.createImageBitmap ? createImageBitmap(blob, opts).catch(function () { return viaImage(blob); }) : viaImage(blob);
    return bmp.then(function (b) {
      var k = Math.min(1, PHOTO_MAX / Math.max(b.width, b.height));
      var c = document.createElement('canvas');
      c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
      c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
      return c;
    });
  }
  function viaImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob), im = new Image();
      im.onload = function () { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That image could not be opened.')); };
      im.src = url;
    });
  }

  function findQuad(canvas, hint) {
    var k = 480 / Math.max(canvas.width, canvas.height), c = document.createElement('canvas');
    c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    var q = DocGeom.detectQuad(c.getContext('2d').getImageData(0, 0, c.width, c.height));
    if (q) return q.corners.map(function (p) { return { x: p.x / c.width, y: p.y / c.height }; });
    if (hint) return hint;
    return DocGeom.defaultQuad(1, 1);
  }

  function addPage(blob, hint) {
    return decode(blob).then(function (canvas) {
      var p = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), photo: blob,
                quad: findQuad(canvas, hint), rot: 0, filter: 'auto', version: 0 };
      state.pages.push(p);
      savePage(p);
      return p;
    });
  }

  // The straightened, cleaned-up page as a canvas, cached until the page is edited.
  function processed(p) {
    var hit = state.cache[p.id];
    if (hit && hit.version === p.version) return Promise.resolve(hit.canvas);
    return decode(p.photo).then(function (src) {
      var g = src.getContext('2d'), img = g.getImageData(0, 0, src.width, src.height);
      var q = p.quad.map(function (c) { return { x: c.x * src.width, y: c.y * src.height }; });
      var size = DocGeom.quadSize(q, PAGE_MAX, src.width, src.height);
      var out = DocGeom.enhance(DocGeom.rotate90(DocGeom.warp(img, q, size.w, size.h), p.rot), p.filter);
      var c = document.createElement('canvas');
      c.width = out.width; c.height = out.height;
      c.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
      state.cache[p.id] = { version: p.version, canvas: c };
      return c;
    });
  }

  function edited(p) {
    p.version++;
    delete state.ocr[p.id];
    savePage(p);
  }

  /* ---------------- review and crop ---------------- */

  function openReview(i) {
    if (i < 0 || i >= state.pages.length) return;
    state.current = i;
    setView('review');
    showCurrent();
  }

  function showCurrent() {
    var p = state.pages[state.current];
    if (!p) { setView('camera'); return; }
    busy('Straightening…');
    processed(p).then(function (c) {
      done();
      el.page.width = c.width; el.page.height = c.height;
      el.page.getContext('2d').drawImage(c, 0, 0);
      status('Page ' + (state.current + 1) + ' of ' + state.pages.length + '.');
      render();
      renderStrip();
    }).catch(function (e) { done(); status('Could not process this page: ' + e.message, 'warn'); });
  }

  function openCrop() {
    var p = state.pages[state.current];
    if (!p) return;
    busy('Loading…');
    decode(p.photo).then(function (src) {
      done();
      state.crop = { src: src, quad: p.quad.map(function (c) { return { x: c.x, y: c.y }; }), drag: -1 };
      setView('crop');
      drawCrop();
      status('Drag the corners to the page edges.');
    });
  }

  function drawCrop() {
    var c = state.crop, k = Math.min(1, 1600 / Math.max(c.src.width, c.src.height));
    el.page.width = Math.round(c.src.width * k); el.page.height = Math.round(c.src.height * k);
    var g = el.page.getContext('2d'), W = el.page.width, H = el.page.height;
    g.drawImage(c.src, 0, 0, W, H);
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, W, H);
    g.save();
    g.beginPath();
    c.quad.forEach(function (p, i) { if (i) g.lineTo(p.x * W, p.y * H); else g.moveTo(p.x * W, p.y * H); });
    g.closePath(); g.clip();
    g.drawImage(c.src, 0, 0, W, H);
    g.restore();
    g.beginPath();
    c.quad.forEach(function (p, i) { if (i) g.lineTo(p.x * W, p.y * H); else g.moveTo(p.x * W, p.y * H); });
    g.closePath();
    var lw = Math.max(2, W / 300);
    g.lineWidth = lw; g.strokeStyle = '#58f5c8'; g.stroke();
    c.quad.forEach(function (p) {
      g.beginPath(); g.arc(p.x * W, p.y * H, lw * 7, 0, Math.PI * 2);
      g.fillStyle = 'rgba(88,245,200,.25)'; g.fill(); g.lineWidth = lw; g.stroke();
    });
  }

  function cropPoint(ev) {
    var r = el.page.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) };
  }

  el.page.addEventListener('pointerdown', function (ev) {
    if (state.view !== 'crop') return;
    var pt = cropPoint(ev), r = el.page.getBoundingClientRect(), best = -1, bestD = 1e9;
    state.crop.quad.forEach(function (c, i) {
      var d = Math.hypot((c.x - pt.x) * r.width, (c.y - pt.y) * r.height);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (bestD > 60) return;
    state.crop.drag = best;
    el.page.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  el.page.addEventListener('pointermove', function (ev) {
    if (state.view !== 'crop' || state.crop.drag < 0) return;
    state.crop.quad[state.crop.drag] = cropPoint(ev);
    drawCrop();
  });
  el.page.addEventListener('pointerup', function () { if (state.crop) state.crop.drag = -1; });

  function finishCrop(apply) {
    var p = state.pages[state.current];
    if (apply && state.crop) {
      p.quad = DocGeom.order(state.crop.quad.map(function (c) { return { x: c.x, y: c.y }; }));
      edited(p);
    }
    state.crop = null;
    setView('review');
    showCurrent();
  }

  /* ---------------- saving ---------------- */

  function stamp() {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + '.' + p(d.getMinutes());
  }

  function toBlob(canvas, type, q) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error('Could not encode the page.')); }, type, q);
    });
  }
  function bytes(blob) { return blob.arrayBuffer().then(function (b) { return new Uint8Array(b); }); }

  function download(data, type, name) {
    var url = URL.createObjectURL(new Blob([data], { type: type })), a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    window.setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 2000);
  }

  // Text and positions on a page, read once per version of the page.
  function readPage(p, canvas, i, n) {
    var hit = state.ocr[p.id];
    if (hit && hit.version === p.version) return Promise.resolve(hit.pieces);
    busy('Reading page ' + (i + 1) + ' of ' + n + '…');
    var img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return window.ScanApp.ocrPage(img, 1600).then(function (res) {
      state.ocr[p.id] = { version: p.version, pieces: res.pieces || [] };
      return res.pieces || [];
    });
  }

  var measureCtx = document.createElement('canvas').getContext('2d');
  function helveticaWidth(text) {
    measureCtx.font = '100px Helvetica, Arial, sans-serif';
    return measureCtx.measureText(text).width / 100;
  }

  function savePdf() {
    if (!state.pages.length || state.busy) return;
    var out = [], n = state.pages.length;
    var chain = Promise.resolve();
    state.pages.forEach(function (p, i) {
      chain = chain.then(function () {
        busy('Preparing page ' + (i + 1) + ' of ' + n + '…');
        return processed(p);
      }).then(function (c) {
        var text = settings.searchablePdf ? readPage(p, c, i, n) : Promise.resolve(null);
        return Promise.all([toBlob(c, 'image/jpeg', 0.85).then(bytes), text]).then(function (r) {
          var size = Pdf.pageSize(c.width, c.height);
          out.push({ jpeg: r[0], width: c.width, height: c.height, widthPt: size.w, heightPt: size.h,
                     lines: (r[1] || []).map(function (s) { return { text: s.text, x: s.box.x0, y: s.box.y0, w: s.box.x1 - s.box.x0, h: s.box.y1 - s.box.y0 }; }) });
        });
      });
    });
    chain.then(function () {
      var name = 'Scan ' + stamp();
      download(Pdf.build(out, helveticaWidth, { title: name }), 'application/pdf', name + '.pdf');
      done();
      status('Saved ' + name + '.pdf' + (settings.searchablePdf ? ', with searchable text.' : '.'));
    }).catch(function (e) { done(); status('Could not save the PDF: ' + e.message, 'warn'); });
  }

  function cropPng(canvas, box) {
    var x = Math.max(0, Math.floor(box.x0)), y = Math.max(0, Math.floor(box.y0));
    var w = Math.min(canvas.width - x, Math.ceil(box.x1) - x), h = Math.min(canvas.height - y, Math.ceil(box.y1) - y);
    var c = document.createElement('canvas');
    c.width = Math.max(1, w); c.height = Math.max(1, h);
    c.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, c.width, c.height);
    return toBlob(c, 'image/png').then(bytes);
  }

  function saveWord() {
    if (!state.pages.length || state.busy) return;
    var pages = [], n = state.pages.length;
    busy('Loading fonts…');
    var chain = FontMatch.load('vendor/fonts/').catch(function () { return null; });
    state.pages.forEach(function (p, i) {
      var canvas;
      chain = chain.then(function (fontsOk) {
        busy('Preparing page ' + (i + 1) + ' of ' + n + '…');
        return processed(p).then(function (c) { canvas = c; return readPage(p, c, i, n); }).then(function (pieces) {
          busy('Laying out page ' + (i + 1) + ' of ' + n + '…');
          var img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
          var page = Layout.analyze(img, pieces, {
            widthPt: Pdf.pageSize(canvas.width, canvas.height).w,
            match: fontsOk !== null ? FontMatch.match : null
          });
          var crops = [];
          page.blocks.forEach(function (b) {
            if (b.type === 'image') crops.push(cropPng(canvas, b.box).then(function (png) { b.png = png; }));
            else b.lines.forEach(function (l) {
              l.inline.forEach(function (pic) { crops.push(cropPng(canvas, pic.box).then(function (png) { pic.png = png; })); });
            });
          });
          return Promise.all(crops).then(function () { pages.push(page); return fontsOk; });
        });
      });
    });
    chain.then(function () {
      var name = 'Scan ' + stamp();
      download(Docx.build(pages, { mode: settings.wordLayout, title: name }), Docx.MIME, name + '.docx');
      done();
      status('Saved ' + name + '.docx (' + (settings.wordLayout === 'positioned' ? 'positioned like the page' : 'flowing text') + ').');
    }).catch(function (e) { done(); status('Could not make the Word file: ' + e.message, 'warn'); });
  }

  /* ---------------- rendering ---------------- */

  function status(text, kind) {
    el.status.textContent = text || '';
    el.status.className = 'dstatus' + (kind ? ' ' + kind : '');
  }
  function busy(text) { state.busy = true; el.busy.hidden = false; el.busyText.textContent = text; }
  function done() { state.busy = false; el.busy.hidden = true; }
  function flash() {
    el.stage.classList.remove('snap'); void el.stage.offsetWidth; el.stage.classList.add('snap');
    if (navigator.vibrate) { try { navigator.vibrate(30); } catch (e) {} }
  }

  function setView(v) {
    state.view = v;
    if (v === 'camera') startCamera(); else stopCamera();
    render();
  }

  function render() {
    var cam = state.view === 'camera', n = state.pages.length;
    el.video.hidden = !cam;
    el.quad.hidden = !cam;
    el.idle.hidden = !cam || !!state.stream;
    el.review.hidden = cam;
    el.camControls.hidden = !cam;
    el.tools.hidden = state.view !== 'review';
    el.cropTools.hidden = state.view !== 'crop';
    el.shutterLabel.textContent = state.stream ? 'Capture' : 'Start camera';
    el.auto.classList.toggle('active', state.auto);
    el.auto.setAttribute('aria-pressed', String(state.auto));
    el.torch.classList.toggle('active', state.torchOn);
    el.add.hidden = cam;
    el.pdf.disabled = el.word.disabled = !n;
    el.newDoc.hidden = !n;
    el.count.textContent = String(n);
    var p = state.pages[state.current];
    Array.prototype.forEach.call(el.filters.children, function (b) {
      var on = !!p && b.dataset.filter === p.filter;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    el.left.disabled = state.current <= 0;
    el.right.disabled = state.current >= n - 1;
  }

  function renderStrip() {
    while (el.strip.firstChild) el.strip.removeChild(el.strip.firstChild);
    state.pages.forEach(function (p, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'dthumb' + (state.view !== 'camera' && i === state.current ? ' is-on' : '');
      b.setAttribute('aria-label', 'Page ' + (i + 1));
      var c = document.createElement('canvas');
      c.width = 72; c.height = 100;
      b.appendChild(c);
      var num = document.createElement('span');
      num.textContent = String(i + 1);
      b.appendChild(num);
      b.addEventListener('click', function () { openReview(i); });
      el.strip.appendChild(b);
      thumb(p, c);
    });
    render();
  }

  function thumb(p, c) {
    var hit = state.cache[p.id];
    var draw = function (src) {
      var g = c.getContext('2d'), k = Math.min(c.width / src.width, c.height / src.height);
      g.fillStyle = '#1a212c'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(src, (c.width - src.width * k) / 2, (c.height - src.height * k) / 2, src.width * k, src.height * k);
    };
    if (hit && hit.version === p.version) { draw(hit.canvas); return; }
    // Until it has been processed, show the photo.
    decode(p.photo).then(draw).catch(function () {});
  }

  /* ---------------- wiring ---------------- */

  el.shutter.addEventListener('click', function () { if (state.stream) capture(); else startCamera(); });
  el.auto.addEventListener('click', function () {
    state.auto = !state.auto;
    try { localStorage.setItem(AUTO_KEY, state.auto ? '1' : '0'); } catch (e) {}
    render();
  });
  el.torch.addEventListener('click', function () {
    if (!state.track) return;
    var next = !state.torchOn;
    state.track.applyConstraints({ advanced: [{ torch: next }] }).then(function () { state.torchOn = next; render(); }).catch(function () {});
  });
  el.importBtn.addEventListener('click', function () { el.file.value = ''; el.file.click(); });
  el.file.addEventListener('change', function () {
    var files = Array.prototype.slice.call(el.file.files || []);
    if (!files.length) return;
    var chain = Promise.resolve();
    files.forEach(function (f, i) {
      chain = chain.then(function () { busy('Adding photo ' + (i + 1) + ' of ' + files.length + '…'); return addPage(f, null); });
    });
    chain.then(function () { done(); renderStrip(); openReview(state.pages.length - files.length); })
      .catch(function (e) { done(); status(e.message, 'warn'); });
  });
  el.add.addEventListener('click', function () { setView('camera'); renderStrip(); });
  el.rotate.addEventListener('click', function () { var p = state.pages[state.current]; p.rot = (p.rot + 1) % 4; edited(p); showCurrent(); });
  el.filters.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-filter]'), p = state.pages[state.current];
    if (!b || !p || p.filter === b.dataset.filter) return;
    p.filter = b.dataset.filter; edited(p); showCurrent();
  });
  el.left.addEventListener('click', function () { move(-1); });
  el.right.addEventListener('click', function () { move(1); });
  el.del.addEventListener('click', function () {
    var p = state.pages[state.current];
    if (!p || !window.confirm('Delete page ' + (state.current + 1) + '?')) return;
    state.pages.splice(state.current, 1);
    delete state.cache[p.id]; delete state.ocr[p.id];
    store('readwrite', function (s) { return s.delete(p.id); }).catch(function () {});
    saveOrder();
    if (!state.pages.length) { setView('camera'); renderStrip(); return; }
    state.current = Math.min(state.current, state.pages.length - 1);
    showCurrent();
  });
  el.cropBtn.addEventListener('click', openCrop);
  el.cropDone.addEventListener('click', function () { finishCrop(true); });
  el.cropReset.addEventListener('click', function () { state.crop.quad = DocGeom.defaultQuad(1, 1); drawCrop(); });
  el.cropDetect.addEventListener('click', function () { state.crop.quad = findQuad(state.crop.src, null); drawCrop(); });
  el.newDoc.addEventListener('click', function () {
    if (!window.confirm('Start a new document? The ' + state.pages.length + ' scanned pages will be removed from this phone.')) return;
    state.pages = []; state.cache = {}; state.ocr = {}; state.current = -1;
    store('readwrite', function (s) { return s.clear(); }).catch(function () {});
    setView('camera');
    renderStrip();
  });
  el.pdf.addEventListener('click', savePdf);
  el.word.addEventListener('click', saveWord);

  function move(d) {
    var i = state.current, j = i + d;
    if (j < 0 || j >= state.pages.length) return;
    var t = state.pages[i]; state.pages[i] = state.pages[j]; state.pages[j] = t;
    state.current = j;
    saveOrder();
    renderStrip();
    status('Page moved to position ' + (j + 1) + '.');
  }

  // Settings: how Word files are laid out, and whether PDFs carry searchable text.
  el.gear.addEventListener('click', function () {
    var radios = el.settings.querySelectorAll('input[name="wordLayout"]');
    Array.prototype.forEach.call(radios, function (r) { r.checked = r.value === settings.wordLayout; });
    el.searchable.checked = !!settings.searchablePdf;
    el.settings.showModal();
  });
  el.settings.addEventListener('change', function () {
    var r = el.settings.querySelector('input[name="wordLayout"]:checked');
    if (r) settings.wordLayout = r.value;
    settings.searchablePdf = el.searchable.checked;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
  });

  // The camera is released while the page is in the background, and comes back with it.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { state.wasStreaming = !!state.stream; stopCamera(); render(); }
    else if (state.active && state.view === 'camera' && state.wasStreaming) startCamera();
  });
  window.addEventListener('resize', drawLive);

  // Called by the tab switch in app.js.
  window.DocScan = {
    enter: function () {
      state.active = true;
      if (state.view === 'camera') startCamera();
      render();
      renderStrip();
    },
    leave: function () { state.active = false; stopCamera(); render(); }
  };

  store('readonly', function (s) { return s.getAll(); }).then(function (rows) {
    state.pages = (rows || []).sort(function (a, b) { return a.order - b.order; })
      .map(function (r) { return { id: r.id, photo: r.photo, quad: r.quad, rot: r.rot || 0, filter: r.filter || 'auto', version: 0 }; });
    renderStrip();
  }).catch(function () {});
  render();
})();
