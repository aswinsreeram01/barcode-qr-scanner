/* Writes an .xlsx file: a zip of a few XML parts, stored uncompressed.
 * Strings stay text, so barcodes keep their leading zeros in Excel. */
(function (root) {
  'use strict';

  var Zip = typeof module !== 'undefined' && module.exports ? require('./zip.js') : root.Zip;
  var STYLE_HEADER = 1, STYLE_MONEY = 2;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function colName(i) {
    var s = '';
    for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s;
    return s;
  }

  // sheet: { name, columns: [{ title, width, money }], rows: [[cell, ...], ...] }
  function sheetXml(sheet) {
    var cols = sheet.columns.map(function (c, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + c.width + '" customWidth="1"/>';
    }).join('');
    var head = sheet.columns.map(function (c, i) {
      return '<c r="' + colName(i) + '1" s="' + STYLE_HEADER + '" t="inlineStr"><is><t>' + esc(c.title) + '</t></is></c>';
    }).join('');
    var rows = sheet.rows.map(function (row, r) {
      var cells = row.map(function (v, i) {
        var ref = colName(i) + (r + 2);
        if (v == null || v === '') return '';
        if (typeof v === 'number') {
          return '<c r="' + ref + '"' + (sheet.columns[i].money ? ' s="' + STYLE_MONEY + '"' : '') + '><v>' + v + '</v></c>';
        }
        return '<c r="' + ref + '" t="inlineStr"><is><t>' + esc(v) + '</t></is></c>';
      }).join('');
      return '<row r="' + (r + 2) + '">' + cells + '</row>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<cols>' + cols + '</cols><sheetData><row r="1">' + head + '</row>' + rows + '</sheetData></worksheet>';
  }

  function parts(sheets) {
    var main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    var rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    return [
      ['[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets.map(function (s, i) {
          return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
        }).join('') +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>'],
      ['_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', head + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
        sheets.map(function (s, i) {
          return '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
        }).join('') + '</sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map(function (s, i) {
          return '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
        }).join('') +
        '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>'],
      ['xl/styles.xml', head + '<styleSheet xmlns="' + main + '">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
        '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
        '</styleSheet>']
    ].concat(sheets.map(function (s, i) {
      return ['xl/worksheets/sheet' + (i + 1) + '.xml', sheetXml(s)];
    }));
  }

  function build(sheets, when) { return Zip.build(parts(sheets), when); }

  var api = { build: build, MIME: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Xlsx = api;
})(typeof self !== 'undefined' ? self : this);
