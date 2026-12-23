/* Writes a .zip with every entry stored uncompressed: enough for the Office formats
 * (.xlsx, .docx), which are zips of XML parts plus media. */
(function (root) {
  'use strict';

  var CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // files: [[name, text or Uint8Array], ...]
  function build(files, when) {
    when = when || new Date();
    var enc = new TextEncoder();
    var time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
    var date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
    var entries = files.map(function (f) {
      var name = enc.encode(f[0]), data = typeof f[1] === 'string' ? enc.encode(f[1]) : f[1];
      return { name: name, data: data, crc: crc32(data) };
    });
    var size = 22;
    entries.forEach(function (e) { size += 30 + 46 + 2 * e.name.length + e.data.length; });
    var out = new Uint8Array(size), v = new DataView(out.buffer), p = 0;
    function u16(x) { v.setUint16(p, x, true); p += 2; }
    function u32(x) { v.setUint32(p, x, true); p += 4; }
    function common(e) {           // version needed … name length, shared by both headers
      u16(20); u16(0x0800); u16(0); u16(time); u16(date);
      u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.name.length); u16(0);
    }
    entries.forEach(function (e) {
      e.offset = p;
      u32(0x04034b50);
      common(e);
      out.set(e.name, p); p += e.name.length;
      out.set(e.data, p); p += e.data.length;
    });
    var dir = p;
    entries.forEach(function (e) {
      u32(0x02014b50);
      u16(20);
      common(e);
      u16(0); u16(0); u16(0); u32(0);
      u32(e.offset);
      out.set(e.name, p); p += e.name.length;
    });
    var dirSize = p - dir;
    u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length);
    u32(dirSize); u32(dir); u16(0);
    return out;
  }

  var api = { build: build, crc32: crc32 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Zip = api;
})(typeof self !== 'undefined' ? self : this);
