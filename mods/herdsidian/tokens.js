// Theme-derived color tokens (ADR-0001). Canonical copy: lib/tokens.js.
// Each mod carries a byte-identical copy as mods/<mod>/tokens.js (`npm run lint` checks it).
// Pure: no gpui-kit / herdr imports, so Node tests import it.
export const PULSE = { from: 0.4, to: 1, period: 1800 }; // .loop("opacity", PULSE)
export const GLOW_ANGLE = 180; // top sheen gradient: top to bottom

// Corner radii: .rounded(RADIUS.control) for buttons and inputs, card for cards, overlay for overlays.
export const RADIUS = { control: 6, card: 8, overlay: 14 };

// "#rrggbb" or "#rrggbbaa" in, "#rrggbb" + two hex digits of round(a * 255) out.
export function alpha(color, a) {
  const level = Math.min(255, Math.max(0, Math.round(a * 255)));
  return color.slice(0, 7) + level.toString(16).padStart(2, "0");
}

// How far left to pull the header dot grid (6 px pitch) in a block whose left edge is at
// `blockX` in the window, so the grid lines up across blocks.
export const dotOffset = (blockX) => ((blockX % 6) + 6) % 6;

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (channels) => "#" + channels.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");

// Relative luminance (WCAG) of "#rrggbb" (an alpha suffix is ignored).
function luminance(color) {
  const [r, g, b] = rgb(color).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG contrast ratio of two "#rrggbb" colors, 1 to 21.
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// A fully transparent color: the layout's root and theme `background` when the window glass is on.
export const CLEAR = "#00000000";

// True when the theme background is light. A theme without a background counts as dark. When the layout
// clears `background` (CLEAR, so window_blur shows), `canvas` decides.
export const isLight = (t) => {
  const base = t.background === CLEAR ? t.canvas : t.background;
  return typeof base === "string" && luminance(base) > 0.5;
};

// "#rrggbb" blend of a toward b: w = 0 gives a, w = 1 gives b.
export const mix = (a, b, w) => {
  const [ca, cb] = [rgb(a), rgb(b)];
  return hex(ca.map((c, i) => c + (cb[i] - c) * w));
};

// The avatar letter for a space mark: the mark pushed toward black (light theme) or white
// (dark theme), from weight 0.25 in 0.05 steps up to 0.6, until it reaches 4.5:1 against the
// avatar (mark at 20 % over t.chrome).
export function markLetter(mark, t) {
  const toward = isLight(t) ? "#000000" : "#ffffff";
  const avatar = mix(t.chrome, mark, 0.2);
  let w = 0.25;
  while (w < 0.6 && contrast(mix(mark, toward, w), avatar) < 4.5) w = Math.round((w + 0.05) * 100) / 100;
  return mix(mark, toward, w);
}

// The two desktops a glass sheet is checked against: the brightest and the darkest wallpaper.
const DESKTOPS = ["#ffffff", "#000000"];
const sheets = new Map();

// A glass sheet: `base` with 5 % of accent. Glass off, it is opaque (the matte look). Glass on, the desktop
// shows through (window_blur): the sheet takes the lowest opacity from 70 % up, in 1 % steps, that keeps
// `foreground` and `muted` at 4.5:1 over both DESKTOPS, and stays opaque when no step does (a theme whose
// `muted` is under 4.5:1 on the bare sheet stays under it).
function glassSheet(t, base) {
  const color = mix(base, t.accent, 0.05);
  if (t.background !== CLEAR) return alpha(color, 1);
  const texts = [t.foreground, t.muted];
  const key = [color, ...texts].join();
  if (!sheets.has(key)) {
    let found = alpha(color, 1);
    for (let percent = 70; percent < 100; percent++) {
      const c = alpha(color, percent / 100);
      if (DESKTOPS.every((d) => texts.every((text) => contrast(text, over(c, d)) >= 4.5))) { found = c; break; }
    }
    sheets.set(key, found);
  }
  return sheets.get(key);
}

// Derived tokens from theme(): full #rrggbbaa colors of the Graphite Glass look.
export function tokens(t) {
  return {
    dot: alpha(t.foreground, isLight(t) ? 0.16 : 0.11), // header dot texture
    accentTrack: alpha(t.accent, 0.12), // working bar track
    highlight: alpha(t.foreground, isLight(t) ? 0.08 : 0.05), // inset top line
    glass: glassSheet(t, t.chrome), // sidebars
    mainGlass: glassSheet(t, t.canvas), // toolbar, status bar
    line: alpha(t.foreground, 0.07),
    pill: alpha(t.foreground, 0.06), // hover too
    accentSoft: alpha(t.accent, 0.18), // selected rows, folder fill
    changeMark: alpha(t.accent, 0.12), // tint of a note block an outside program changed (the 2 px bar is t.accent)
    glow: alpha(t.foreground, 0.05), // top sheen, neutral
    glowEnd: alpha(t.foreground, 0),
    blockedSoft: alpha(t.blocked, 0.15),
    node: t.muted,
    nodeFar: alpha(t.muted, 0.8),
    edge: alpha(t.foreground, 0.22), // graph edge, suggestion ring
    edgeHot: t.foreground,
  };
}

// "#rrggbbaa" composited over an opaque "#rrggbb".
function over(top, under) {
  const a = parseInt(top.slice(7, 9), 16) / 255;
  const [ct, cu] = [rgb(top), rgb(under)];
  return hex(ct.map((c, i) => Math.round(c * a + cu[i] * (1 - a))));
}

// Diff colors (Changes V2). Tints and marks keep the AC42 values. The four text colors are the base
// color pushed toward black (light theme) or white (dark theme) in 0.05 steps until each reaches 4.5:1
// on every surface it sits on: glass off, the sidebar is the opaque glass sheet and the code area is the
// sidebar; glass on, the sidebar is the glass over white and over black, the code area is the well over each.
export function diffTokens(t) {
  const light = isLight(t);
  const glass = t.background === CLEAR;
  const a = light ? 0.16 : 0.12;
  const addLine = alpha(t.ansi2, a);
  const delLine = alpha(t.ansi1, a);
  const addWord = alpha(t.ansi2, a * 2.4);
  const delWord = alpha(t.ansi1, a * 2.4);
  const hunk = alpha(t.foreground, 0.04);
  const well = glass ? alpha(t.chrome, 0.6) : null;

  const sheet = tokens(t).glass;
  const sidebars = glass ? DESKTOPS.map((b) => over(sheet, b)) : [over(sheet, t.chrome)];
  const surfaces = sidebars.map((sidebar) => {
    const code = glass ? over(well, sidebar) : sidebar;
    return {
      sidebar, code,
      addLine: over(addLine, code), delLine: over(delLine, code), hunk: over(hunk, code),
      addWord: over(addWord, over(addLine, code)), delWord: over(delWord, over(delLine, code)),
    };
  });

  const toward = light ? "#000000" : "#ffffff";
  const push = (base, on) => {
    for (let i = 0; i <= 20; i++) {
      const c = mix(base, toward, i / 20);
      if (surfaces.every((s) => on.every((k) => contrast(c, s[k]) >= 4.5))) return c;
    }
    return toward;
  };

  return {
    addLine, delLine, addWord, delWord,
    addMark: t.ansi2, delMark: t.ansi1, hunk, well,
    text: push(t.foreground, ["code", "addWord", "delWord"]),
    numText: push(t.muted, ["code", "addLine", "delLine", "hunk"]),
    addText: push(t.ansi2, ["sidebar", "code", "addLine"]),
    delText: push(t.ansi1, ["sidebar", "code", "delLine"]),
  };
}

// The sidebar surfaces a text sits on: glass off, the opaque glass sheet; glass on, the glass over white and over black.
function sidebarsOf(t) {
  const sheet = tokens(t).glass;
  return t.background === CLEAR ? DESKTOPS.map((b) => over(sheet, b)) : [over(sheet, t.chrome)];
}

// `base` pushed toward black (light theme) or white (dark theme) in 0.05 steps until it has `min`:1 on every surface.
function pushOn(t, surfaces, base, min, under = (s) => s) {
  const toward = isLight(t) ? "#000000" : "#ffffff";
  for (let i = 0; i <= 20; i++) {
    const c = mix(base, toward, i / 20);
    if (surfaces.every((s) => contrast(c, under(s)) >= min)) return c;
  }
  return toward;
}

// Changes tab card colors (D15). `errorText` is t.blocked pushed to 4.5:1 on the panel fill (the pill over each sidebar
// surface); `noteText` is the foreground. Only t.blocked and t.foreground are read, so small themes work.
export function changeTokens(t) {
  const pill = tokens(t).pill;
  return { errorText: pushOn(t, sidebarsOf(t), t.blocked, 4.5, (s) => over(pill, s)), noteText: t.foreground };
}

// CIELAB (D65) of "#rrggbb", for the CIE76 color difference.
function lab(color) {
  const [r, g, b] = rgb(color).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const xyz = [
    (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047,
    0.2126729 * r + 0.7151522 * g + 0.072175 * b,
    (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883,
  ].map((v) => (v > 216 / 24389 ? Math.cbrt(v) : (24389 / 27 * v + 16) / 116));
  return [116 * xyz[1] - 16, 500 * (xyz[0] - xyz[1]), 200 * (xyz[1] - xyz[2])];
}
const deltaE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));

// Selected row of the Changes IDE list (Decision 4). `fill` is the accent from 18 % (as accentSoft) up in 2 % steps
// to 30 % until it is deltaE 5 (CIE76) from the hover fill (`pill`) over every sidebar surface. `bar` (3:1) and `text`
// (4.5:1) are t.accent and t.foreground pushed toward black or white until they pass on that fill.
export function selectTokens(t) {
  const sidebars = sidebarsOf(t);
  const pill = tokens(t).pill;
  let percent = 18;
  while (percent < 30 && !sidebars.every((s) => deltaE(over(alpha(t.accent, percent / 100), s), over(pill, s)) >= 5)) percent += 2;
  const fill = alpha(t.accent, percent / 100);
  const under = (s) => over(fill, s);
  return {
    fill,
    bar: pushOn(t, sidebars, t.accent, 3, under),
    text: pushOn(t, sidebars, t.foreground, 4.5, under),
  };
}

// Selected characters of a diff. `fill` sits on the line tint: the accent from 30 % up in 2 % steps until over each kind of
// row it is deltaE 5 (CIE76) from the row and from its word tint, on every code surface. `text` is the foreground pushed
// toward black or white until it has 4.5:1 on all of them.
export function textSelectTokens(t) {
  const dk = diffTokens(t);
  const rows = sidebarsOf(t).map((s) => (dk.well ? over(dk.well, s) : s)).flatMap((code) => {
    const add = over(dk.addLine, code), del = over(dk.delLine, code);
    return [{ row: code, near: [code] }, { row: add, near: [add, over(dk.addWord, add)] }, { row: del, near: [del, over(dk.delWord, del)] }];
  });
  const far = (fill) => rows.every(({ row, near }) => near.every((color) => deltaE(over(fill, row), color) >= 5));
  let percent = 30;
  while (percent < 60 && !far(alpha(t.accent, percent / 100))) percent += 2;
  const fill = alpha(t.accent, percent / 100);
  return { fill, text: pushOn(t, rows.map((r) => r.row), t.foreground, 4.5, (row) => over(fill, row)) };
}

// Git tab colors (Decision 7). Six lanes in the order ansi4, ansi2, ansi5, ansi3, ansi6, ansi1. `line` and
// `pillText` are the lane color pushed toward black (light theme) or white (dark theme) in 0.05 steps until
// they reach 3:1 and 4.5:1 on every sidebar surface (glass off: the opaque glass sheet; glass on: the glass
// over white and over black). `errorText` is t.blocked pushed to 4.5:1. t.background is never read as a color.
export function gitTokens(t) {
  const sidebars = sidebarsOf(t);
  const push = (base, min, under) => pushOn(t, sidebars, base, min, under);

  const lanes = ["ansi4", "ansi2", "ansi5", "ansi3", "ansi6", "ansi1"].map((key) => {
    const raw = t[key];
    const pillBg = alpha(raw, 0.16);
    return {
      raw,
      ink: contrast("#000000", raw) >= contrast("#ffffff", raw) ? "#000000" : "#ffffff",
      line: push(raw, 3),
      pillBg,
      pillText: push(raw, 4.5, (s) => over(pillBg, s)),
    };
  });
  return { lanes, errorText: push(t.blocked, 4.5) };
}

// Status dot recipe: a fill or a ring, and whether it pulses.
export function statusDot(t, status) {
  if (status === "working") return { fill: t.working, ring: null, pulse: true };
  if (status === "blocked" || status === "done") return { fill: t[status], ring: null, pulse: false };
  if (status === "idle") return { fill: null, ring: t.idle, pulse: false };
  return { fill: t.unknown, ring: null, pulse: false };
}
