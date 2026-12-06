// Image sizes from the first bytes of a file (as hex) and from SVG text. Pure: no host, no Node.
const HEX = /^(?:[0-9a-fA-F]{2})*$/;
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

// A reader over the hex text; a read past the end gives -1, never a throw.
function reader(hex) {
  const len = hex.length / 2;
  const u8 = (i) => (i >= 0 && i < len ? parseInt(hex.slice(i * 2, i * 2 + 2), 16) : -1);
  const u16 = (i, le) => {
    const a = u8(i), b = u8(i + 1);
    return a < 0 || b < 0 ? -1 : le ? a | (b << 8) : (a << 8) | b;
  };
  const u24le = (i) => {
    const a = u8(i), b = u8(i + 1), c = u8(i + 2);
    return a < 0 || b < 0 || c < 0 ? -1 : a | (b << 8) | (c << 16);
  };
  const u32 = (i, le) => {
    const a = u16(i, le), b = u16(i + 2, le);
    return a < 0 || b < 0 ? -1 : le ? (a | (b << 16)) >>> 0 : ((a << 16) | b) >>> 0;
  };
  const is = (i, h) => hex.slice(i * 2, i * 2 + h.length).toLowerCase() === h;
  return { len, u8, u16, u24le, u32, is };
}

const valid = (w, h) => w > 0 && h > 0;

function pngSize(r) {
  if (!r.is(12, "49484452")) return null;
  const w = r.u32(16, false), h = r.u32(20, false);
  return valid(w, h) ? { type: "png", w, h, orientation: 1 } : null;
}

function gifSize(r) {
  const w = r.u16(6, true), h = r.u16(8, true);
  return valid(w, h) ? { type: "gif", w, h, orientation: 1 } : null;
}

function webpSize(r) {
  let w = -1, h = -1;
  if (r.is(12, "56503820")) {
    if (!r.is(23, "9d012a")) return null;
    w = r.u16(26, true) & 0x3fff;
    h = r.u16(28, true) & 0x3fff;
  } else if (r.is(12, "5650384c")) {
    if (r.u8(20) !== 0x2f) return null;
    const bits = r.u32(21, true);
    if (bits < 0) return null;
    w = (bits & 0x3fff) + 1;
    h = ((bits >>> 14) & 0x3fff) + 1;
  } else if (r.is(12, "56503858")) {
    const a = r.u24le(24), b = r.u24le(27);
    if (a < 0 || b < 0) return null;
    w = a + 1;
    h = b + 1;
  } else return null;
  return valid(w, h) ? { type: "webp", w, h, orientation: 1 } : null;
}

// The orientation tag (0x0112) of the first IFD of an EXIF block that starts at `at` (the "Exif" text); 1 when absent.
function exifOrientation(r, at, end) {
  if (!r.is(at, "457869660000")) return 1;
  const tiff = at + 6;
  const le = r.is(tiff, "4949");
  if (!le && !r.is(tiff, "4d4d")) return 1;
  const ifd = r.u32(tiff + 4, le);
  if (ifd < 0) return 1;
  const count = r.u16(tiff + ifd, le);
  for (let i = 0; i < count; i++) {
    const e = tiff + ifd + 2 + i * 12;
    if (e + 12 > end) break;
    if (r.u16(e, le) === 0x0112) {
      const v = r.u16(e + 8, le);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

function jpegSize(r) {
  let orientation = 1;
  let i = 2;
  while (i + 4 <= r.len) {
    if (r.u8(i) !== 0xff) return { type: "jpeg", w: null, h: null };
    const m = r.u8(i + 1);
    if (m === 0xff) { i++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    if (m === 0xd9 || m === 0xda) break;
    const seg = r.u16(i + 2, false);
    if (seg < 2) break;
    if (JPEG_SOF.has(m)) {
      const h = r.u16(i + 5, false), w = r.u16(i + 7, false);
      if (!valid(w, h)) break;
      // Herdr rotates EXIF 5 to 8 itself, so the box swaps width and height (ruling R-rot).
      return orientation >= 5 ? { type: "jpeg", w: h, h: w, orientation } : { type: "jpeg", w, h, orientation };
    }
    if (m === 0xe1) orientation = exifOrientation(r, i + 4, Math.min(r.len, i + 2 + seg));
    i += 2 + seg;
  }
  return { type: "jpeg", w: null, h: null };
}

export function imageSize(hex) {
  if (typeof hex !== "string" || hex.length < 8 || !HEX.test(hex)) return null;
  const r = reader(hex);
  if (r.is(0, "89504e470d0a1a0a")) return pngSize(r);
  if (r.is(0, "474946383761") || r.is(0, "474946383961")) return gifSize(r);
  if (r.is(0, "ffd8ff")) return jpegSize(r);
  if (r.is(0, "52494646") && r.is(8, "57454250")) return webpSize(r);
  return null;
}

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, "i").exec(tag);
  return m ? m[2].trim() : null;
};
const px = (v) => {
  const m = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(v ?? "");
  return m ? Math.round(Number(m[1])) : null;
};

export function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(String(text ?? ""))?.[0] ?? "";
  const w = px(attr(tag, "width")), h = px(attr(tag, "height"));
  if (w > 0 && h > 0) return { w, h };
  const vb = (attr(tag, "viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) return { w: Math.round(vb[2]), h: Math.round(vb[3]) };
  return { w: 300, h: 150 };
}
