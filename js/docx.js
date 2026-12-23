/* Writes an editable Word (.docx) file from analysed pages (js/layout.js).
 *   flow:       paragraphs in reading order with their fonts, sizes, alignment and
 *               spacing; pictures inline. Edits reflow like any document.
 *   positioned: every line in a frame and every picture anchored where it sat on the
 *               scan, so the page looks like the original. */
(function (root) {
  'use strict';

  var Zip = typeof module !== 'undefined' && module.exports ? require('./zip.js') : root.Zip;

  var NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  }
  var tw = function (pt) { return Math.round(pt * 20); };       // twentieths of a point
  var emu = function (pt) { return Math.round(pt * 12700); };

  function build(pages, opts) {
    opts = opts || {};
    var positioned = opts.mode === 'positioned';
    var media = [], rels = [], nextId = 1;

    function addImage(png) {
      var n = media.length + 1, rid = 'rIdImg' + n;
      media.push(['word/media/image' + n + '.png', png]);
      rels.push('<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image' + n + '.png"/>');
      return rid;
    }

    function graphic(rid, cx, cy, id) {
      return '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="Picture ' + id + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>';
    }

    function inlinePic(png, wPt, hPt) {
      var id = nextId++, cx = emu(wPt), cy = emu(hPt);
      return '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
        '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
        '<wp:docPr id="' + id + '" name="Picture ' + id + '"/><wp:cNvGraphicFramePr/>' +
        graphic(addImage(png), cx, cy, id) + '</wp:inline></w:drawing></w:r>';
    }

    function anchoredPic(png, xPt, yPt, wPt, hPt) {
      var id = nextId++, cx = emu(wPt), cy = emu(hPt);
      return '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="' + id +
        '" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
        '<wp:positionH relativeFrom="page"><wp:posOffset>' + emu(xPt) + '</wp:posOffset></wp:positionH>' +
        '<wp:positionV relativeFrom="page"><wp:posOffset>' + emu(yPt) + '</wp:posOffset></wp:positionV>' +
        '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>' +
        '<wp:docPr id="' + id + '" name="Picture ' + id + '"/><wp:cNvGraphicFramePr/>' +
        graphic(addImage(png), cx, cy, id) + '</wp:anchor></w:drawing></w:r>';
    }

    function runProps(b, ptPerPx) {
      var font = esc(b.family || 'Calibri'), sz = Math.max(2, Math.round(b.sizePx * ptPerPx * 2));
      return '<w:rPr><w:rFonts w:ascii="' + font + '" w:hAnsi="' + font + '" w:cs="' + font + '"/>' +
        (b.bold ? '<w:b/>' : '') + (b.color && b.color !== '000000' ? '<w:color w:val="' + b.color + '"/>' : '') +
        '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr>';
    }

    function textRun(text, rPr) {
      return '<w:r>' + rPr + '<w:t xml:space="preserve">' + esc(text) + '</w:t></w:r>';
    }

    // A line's text and inline pictures as runs, left to right.
    function lineRuns(l, rPr, ptPerPx) {
      var parts = l.pieces.map(function (p) { return { x: p.box.x0, text: p.text }; })
        .concat(l.inline.map(function (pic) { return { x: pic.box.x0, pic: pic }; }))
        .sort(function (a, b) { return a.x - b.x; });
      var out = '', pending = '';
      parts.forEach(function (p, i) {
        if (p.text != null) { pending += (i ? ' ' : '') + p.text; return; }
        if (pending) { out += textRun(pending + ' ', rPr); pending = ''; }
        if (p.pic.png) {
          out += inlinePic(p.pic.png, (p.pic.box.x1 - p.pic.box.x0) * ptPerPx, (p.pic.box.y1 - p.pic.box.y0) * ptPerPx);
        }
      });
      if (pending) out += textRun(pending, rPr);
      return out;
    }

    function sectPr(page, margins) {
      return '<w:sectPr><w:pgSz w:w="' + tw(page.widthPt) + '" w:h="' + tw(page.heightPt) + '"' +
        (page.widthPt > page.heightPt ? ' w:orient="landscape"' : '') + '/>' +
        '<w:pgMar w:top="' + tw(margins.t) + '" w:right="' + tw(margins.r) + '" w:bottom="' + tw(margins.b) +
        '" w:left="' + tw(margins.l) + '" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
    }

    function flowPage(page) {
      var k = page.ptPerPx, c = page.content, xml = '';
      var clamp = function (v) { return Math.max(18, Math.min(108, v)); };
      var m = { l: clamp(c.x0 * k), r: clamp(page.widthPt - c.x1 * k), t: clamp(c.y0 * k), b: clamp(page.heightPt - c.y1 * k) };
      var leftPx = m.l / k, prevBottom = c.y0, contentW = c.x1 - c.x0;
      page.blocks.forEach(function (b) {
        var before = Math.max(0, (b.box.y0 - prevBottom) * k);
        prevBottom = b.box.y1;
        if (b.type === 'image') {
          if (!b.png) return;
          var cx = (b.box.x0 + b.box.x1) / 2, jc = 'left';
          if (Math.abs(cx - (c.x0 + c.x1) / 2) < contentW * 0.05 && b.box.x0 > c.x0 + contentW * 0.1) jc = 'center';
          else if (b.box.x0 > (c.x0 + c.x1) / 2) jc = 'right';
          xml += '<w:p><w:pPr><w:spacing w:before="' + tw(before) + '" w:after="0"/>' +
            (jc === 'left' ? '<w:ind w:left="' + tw(Math.max(0, b.box.x0 - leftPx) * k) + '"/>' : '') +
            '<w:jc w:val="' + jc + '"/></w:pPr>' +
            inlinePic(b.png, (b.box.x1 - b.box.x0) * k, (b.box.y1 - b.box.y0) * k) + '</w:p>';
          return;
        }
        var rPr = runProps(b, k), sizePt = b.sizePx * k;
        var line = b.pitchPx ? Math.max(sizePt * 1.05, b.pitchPx * k) : null;
        var indent = Math.max(0, b.box.x0 - leftPx) * k;
        if (b.lines.length > 1) indent = Math.max(0, (b.indentPx + c.x0 - leftPx) * k);
        var first = b.lines.length > 1 ? b.firstPx * k : 0;
        var runs = '';
        b.lines.forEach(function (l, i) {
          var r = lineRuns(l, rPr, k);
          if (i) {
            // Rejoin a word hyphenated across the line break; otherwise a space.
            if (/[a-z]-<\/w:t><\/w:r>$/.test(runs) && /^[a-z]/.test(l.text)) runs = runs.replace(/-<\/w:t><\/w:r>$/, '</w:t></w:r>');
            else runs += textRun(' ', rPr);
          }
          runs += r;
        });
        xml += '<w:p><w:pPr><w:spacing w:before="' + tw(before) + '" w:after="0"' +
          (line ? ' w:line="' + tw(line) + '" w:lineRule="exact"' : '') + '/>' +
          '<w:ind w:left="' + tw(b.align === 'left' || b.align === 'both' ? indent : 0) + '"' +
          (first > 0 ? ' w:firstLine="' + tw(first) + '"' : first < 0 ? ' w:hanging="' + tw(-first) + '"' : '') + '/>' +
          '<w:jc w:val="' + (b.align || 'left') + '"/>' + rPr + '</w:pPr>' + runs + '</w:p>';
      });
      return { xml: xml, margins: m };
    }

    function positionedPage(page) {
      var k = page.ptPerPx, xml = '', anchors = '';
      page.blocks.forEach(function (b) {
        if (b.type === 'image') {
          if (b.png) anchors += anchoredPic(b.png, b.box.x0 * k, b.box.y0 * k, (b.box.x1 - b.box.x0) * k, (b.box.y1 - b.box.y0) * k);
          return;
        }
        var rPr = runProps(b, k);
        b.lines.forEach(function (l) {
          // Room to spare so a slightly wider stand-in font does not wrap the line.
          var wPt = (l.box.x1 - l.box.x0) * k * 1.25 + 6, jc = b.align === 'right' ? 'right' : b.align === 'center' ? 'center' : 'left';
          var xPt = l.box.x0 * k;
          if (jc === 'right') xPt = l.box.x1 * k - wPt;
          else if (jc === 'center') xPt = (l.box.x0 + l.box.x1) / 2 * k - wPt / 2;
          xml += '<w:p><w:pPr><w:framePr w:w="' + tw(wPt) + '" w:hSpace="0" w:vSpace="0" w:wrap="around" ' +
            'w:vAnchor="page" w:hAnchor="page" w:x="' + tw(Math.max(0, xPt)) + '" w:y="' + tw(l.box.y0 * k) + '"/>' +
            '<w:spacing w:before="0" w:after="0" w:line="' + tw(Math.max(b.sizePx * k * 1.15, (l.box.y1 - l.box.y0) * k)) + '" w:lineRule="exact"/>' +
            '<w:jc w:val="' + jc + '"/>' + rPr + '</w:pPr>' + lineRuns(l, rPr, k) + '</w:p>';
        });
      });
      return { xml: '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>' + anchors + '</w:p>' + xml,
               margins: { l: 18, r: 18, t: 18, b: 18 } };
    }

    var body = '';
    pages.forEach(function (page, i) {
      var p = positioned ? positionedPage(page) : flowPage(page);
      body += p.xml;
      // Each page is its own section, so each keeps its size; the last one's settings
      // go at the end of the body.
      if (i < pages.length - 1) body += '<w:p><w:pPr>' + sectPr(page, p.margins) + '</w:pPr></w:p>';
      else body += sectPr(page, p.margins);
    });

    var doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ' + NS + '><w:body>' + body + '</w:body></w:document>';
    var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>';
    var files = [
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'],
      ['docProps/core.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
        'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' + esc(opts.title || 'Scan') + '</dc:title><dc:creator>Scan</dc:creator></cp:coreProperties>'],
      ['word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' + rels.join('') + '</Relationships>'],
      ['word/styles.xml', styles],
      ['word/document.xml', doc]
    ].concat(media);
    return Zip.build(files, opts.when);
  }

  var api = { build: build, MIME: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Docx = api;
})(typeof self !== 'undefined' ? self : this);
