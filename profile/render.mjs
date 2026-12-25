import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import * as simpleIcons from "simple-icons";
import subsetFont from "subset-font";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(__dirname);
const cardsDir = join(__dirname, "cards");
const dataPath = join(__dirname, "data", "github.json");
const avatarPath = join(__dirname, "avatar.jpg");
const configPath = join(__dirname, "config.json");
const regularFontPath = join(__dirname, "fonts", "JetBrainsMono-Regular.ttf");
const boldFontPath = join(__dirname, "fonts", "JetBrainsMono-Bold.ttf");

const config = JSON.parse(await readFile(configPath, "utf8"));
const regularFontBuf = await readFile(regularFontPath);
const boldFontBuf = await readFile(boldFontPath);

const hasRealData = existsSync(dataPath);
const data = hasRealData ? JSON.parse(await readFile(dataPath, "utf8")) : buildSampleData(config);
const isSample = !hasRealData;

await mkdir(cardsDir, { recursive: true });

// Build deterministic PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function shortHash(text) {
  return createHash("sha1").update(text).digest("hex").slice(0, 7);
}

function formatDateShort(iso) {
  if (!iso) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${months[m] || parts[1]} ${d}`;
}

function truncate(str, max) {
  if (str.length <= max) return str;
  return str.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

function wrapText(text, maxChars, maxLines = 2) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (next.length <= maxChars) {
      line = next;
    } else {
      if (line) lines.push(line);
      line = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = truncate(lines[maxLines - 1], maxChars);
  }
  return lines;
}

// Icon lookup via simple-icons with clean line-icon fallbacks
const ICON_FALLBACKS = {
  globe: `<path d="M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20Zm-9.5 10h19M12 2a15.3 15.3 0 0 1 4 10a15.3 15.3 0 0 1-4 10a15.3 15.3 0 0 1-4-10a15.3 15.3 0 0 1 4-10Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  java: `<path d="M8 17s-2 .8 1.5 1.4c3 .5 5.8.3 7.5-.5m-8-3s-1.5.7 1.2 1.1c2.5.3 5 .2 6.5-.4M14.5 6.5c1 1.2-.5 2.4-.5 3.6s1.5 2 .5 3.4M11 4.5c1.2 1.5-.8 2.8-.8 4.2s1.8 2.2.8 3.8M6 19.5c3.5 1 9 1 12.5 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  mail: `<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m3.5 6l8.5 6.5L20.5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  code: `<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-2-13-4 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
};

function getSimpleIconMarkup(iconKey, size, x, y, color) {
  const normalized = String(iconKey || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const siKey = "si" + normalized.charAt(0).toUpperCase() + normalized.slice(1);
  let icon = simpleIcons[siKey];
  if (!icon) {
    // Search by slug
    icon = Object.values(simpleIcons).find(
      (i) => i && typeof i === "object" && i.slug === normalized
    );
  }
  const scale = (size / 24).toFixed(4);
  if (icon && icon.path) {
    return `<g transform="translate(${x}, ${y}) scale(${scale})"><path d="${icon.path}" fill="${color}"/></g>`;
  }
  const fallback =
    normalized === "openjdk" || normalized === "java"
      ? ICON_FALLBACKS.java
      : normalized === "globe"
        ? ICON_FALLBACKS.globe
        : normalized === "gmail" || normalized === "mail" || normalized === "email"
          ? ICON_FALLBACKS.mail
          : ICON_FALLBACKS.code;
  return `<g transform="translate(${x}, ${y}) scale(${scale})" style="color:${color}">${fallback}</g>`;
}

// Subset fonts to ONLY characters used on each card
const fontCache = new Map();
async function getFontFaceCss(chars) {
  const unique = [...new Set((chars + " 0123456789.-:()[]/").split(""))].sort().join("");
  if (fontCache.has(unique)) return fontCache.get(unique);

  const [regSub, boldSub] = await Promise.all([
    subsetFont(regularFontBuf, unique, { targetFormat: "woff2" }),
    subsetFont(boldFontBuf, unique, { targetFormat: "woff2" }),
  ]);

  const css = `@font-face{font-family:'JBMono';font-weight:400;font-style:normal;src:url(data:font/woff2;base64,${regSub.toString("base64")}) format('woff2');}@font-face{font-family:'JBMono';font-weight:700;font-style:normal;src:url(data:font/woff2;base64,${boldSub.toString("base64")}) format('woff2');}`;
  fontCache.set(unique, css);
  return css;
}

// Wrap SVG document with font + reduced-motion + card frame
async function makeSvg({ width, height, title, mode, fontChars, styles, body }) {
  const t = config.theme[mode];
  const fontCss = await getFontFaceCss(fontChars);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <title>${escapeXml(title)}</title>
  <style>
    ${fontCss}
    .mono { font-family: 'JBMono', monospace; }
    ${styles}
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
        opacity: 1 !important;
        transform: none !important;
      }
      .pre-only { opacity: 0 !important; }
    }
  </style>
  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="18" fill="${t.card}" stroke="${t.border}" stroke-width="1.5"/>
  ${body}
</svg>
`;
}

// 5x7 pixel font for header name
const PIXEL_FONT = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  0: ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  6: ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  9: ["01110", "10001", "10001", "01111", "00001", "00010", "11100"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  " ": ["000", "000", "000", "000", "000", "000", "000"],
};

// Load and quantize avatar into 40x40 grid (7 levels, background -> 0)
async function buildAvatarGrid() {
  const size = 64;
  if (!existsSync(avatarPath)) {
    return Array.from({ length: size }, () => Array(size).fill(0));
  }
  const { data: raw } = await sharp(avatarPath)
    .resize(size, size, { fit: "contain", background: { r: 245, g: 248, b: 250 } })
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Sample border corners to detect plain background brightness & color
  const samples = [];
  for (let i = 0; i < size; i += 1) {
    for (const [x, y] of [[i, 0], [0, i], [size - 1, i]]) {
      const idx = (y * size + x) * 3;
      samples.push([raw[idx], raw[idx + 1], raw[idx + 2]]);
    }
  }
  const bgR = samples.reduce((s, c) => s + c[0], 0) / samples.length;
  const bgG = samples.reduce((s, c) => s + c[1], 0) / samples.length;
  const bgB = samples.reduce((s, c) => s + c[2], 0) / samples.length;

  const grid = [];
  for (let y = 0; y < size; y += 1) {
    const row = [];
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 3;
      const r = raw[idx];
      const g = raw[idx + 1];
      const b = raw[idx + 2];
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // Plain bright background -> empty square (0)
      if (dist < 42 && lum > 155) {
        row.push(0);
      } else {
        // Dark ink -> high level (6), bright skin -> mid/low level (2..3)
        // We store darkness rank 1..6; in dark mode we invert non-zero levels so bright face shines!
        const darkness = 1 - Math.min(255, Math.max(0, lum)) / 255;
        const level = Math.min(6, Math.max(1, Math.round(1 + darkness * 5.2)));
        row.push(level);
      }
    }
    grid.push(row);
  }
  return grid;
}

// ---------- SAMPLE DATA ----------
function buildSampleData(cfg) {
  const rand = mulberry32(16032006);
  const weeks = [];
  const today = new Date("2026-12-25T00:00:00Z");
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 363);

  let longest = { count: 0, start: "", end: "" };
  let run = 0;
  let runStart = "";
  let total = 0;
  const allDays = [];

  for (let w = 0; w < 52; w += 1) {
    const col = [];
    for (let d = 0; d < 7; d += 1) {
      const dt = new Date(start);
      dt.setUTCDate(start.getUTCDate() + w * 7 + d);
      const iso = dt.toISOString().slice(0, 10);
      const isActiveWindow = w >= 20;
      let count = 0;
      if (w >= 43 && w <= 45) {
        // deliberate clean streak in sample data
        count = 1 + Math.floor(rand() * 5);
      } else if (isActiveWindow && rand() < 0.34) {
        count = 1 + Math.floor(rand() * 4);
      } else if (!isActiveWindow && rand() < 0.08) {
        count = 1 + Math.floor(rand() * 2);
      }
      const level = count === 0 ? 0 : count === 1 ? 1 : count <= 2 ? 2 : count <= 4 ? 3 : 4;
      total += count;
      const entry = { date: iso, count, level };
      col.push(entry);
      allDays.push(entry);
      if (count > 0) {
        if (run === 0) runStart = iso;
        run += 1;
        if (run > longest.count) longest = { count: run, start: runStart, end: iso };
      } else {
        run = 0;
      }
    }
    weeks.push(col);
  }

  let currentCount = 0;
  let currentStart = "";
  let currentEnd = "";
  for (let i = allDays.length - 1; i >= 0; i -= 1) {
    if (i === allDays.length - 1 && allDays[i].count === 0) continue;
    if (allDays[i].count > 0) {
      if (currentCount === 0) currentEnd = allDays[i].date;
      currentStart = allDays[i].date;
      currentCount += 1;
    } else break;
  }

  return {
    username: cfg.username,
    stats: { commits: 67, prs: 4, issues: 2, stars: 3, repos: 9, followers: 0 },
    languages: [
      { name: "TypeScript", size: 46, color: "#3178C6" },
      { name: "JavaScript", size: 22, color: "#F1E05A" },
      { name: "Python", size: 15, color: "#3572A5" },
      { name: "Java", size: 11, color: "#B07219" },
      { name: "CSS", size: 6, color: "#663399" },
    ],
    calendar: {
      totalContributions: total,
      weeks,
      rangeStart: allDays[0].date,
      rangeEnd: allDays[allDays.length - 1].date,
      currentStreak: { count: currentCount, start: currentStart, end: currentEnd },
      longestStreak: longest,
    },
  };
}

// ---------- CARD 1: HEADER (1280x420) ----------
async function renderHeader(mode, avatarGrid) {
  const t = config.theme[mode];
  const W = 1280;
  const H = 420;
  const rand = mulberry32(42);

  // Avatar grid on left (finer squares = sharper face)
  const avSize = avatarGrid.length;
  const avTotal = 342.4;
  const avStep = avTotal / avSize;
  const avGap = avSize > 48 ? 0.85 : 1.6;
  const avCell = +(avStep - avGap).toFixed(2);
  const avRx = avSize > 48 ? 0.9 : 1.6;
  const avX = 48;
  const avY = 38;
  const avRects = [];

  for (let y = 0; y < avSize; y += 1) {
    for (let x = 0; x < avSize; x += 1) {
      const rawLevel = avatarGrid[y][x];
      const level = rawLevel === 0 ? 0 : mode === "dark" ? 7 - rawLevel : rawLevel;
      const fill = t.avatar[level];
      const delay = (((x + y) / (avSize * 2 - 2)) * 1.1).toFixed(3);
      const px = (avX + x * avStep).toFixed(1);
      const py = (avY + y * avStep).toFixed(1);
      if (level === 0) {
        avRects.push(`<rect x="${px}" y="${py}" width="${avCell}" height="${avCell}" rx="${avRx}" fill="${fill}" opacity="0.55"/>`);
      } else {
        avRects.push(`<rect class="av-px" x="${px}" y="${py}" width="${avCell}" height="${avCell}" rx="${avRx}" fill="${fill}" style="animation-delay:${delay}s"/>`);
      }
    }
  }

  // Pixel name grid on right (5x7 per letter)
  const name = (config.shortName || config.username).toUpperCase().slice(0, 8);
  const nameCols = [];
  for (let i = 0; i < name.length; i += 1) {
    const ch = PIXEL_FONT[name[i]] || PIXEL_FONT[" "];
    const letterW = ch[0].length;
    for (let lx = 0; lx < letterW; lx += 1) {
      const col = [];
      for (let ly = 0; ly < 7; ly += 1) {
        col.push(ch[ly][lx] === "1");
      }
      nameCols.push(col);
    }
    if (i < name.length - 1) {
      nameCols.push([false, false, false, false, false, false, false]);
    }
  }

  const gridCols = Math.max(nameCols.length + 2, 43);
  const padX = Math.floor((gridCols - nameCols.length) / 2);
  const nCell = 14.5;
  const nGap = 3.2;
  const nStep = nCell + nGap;
  const rightX = 430;
  const rightY = 98;
  const totalGridW = gridCols * nStep - nGap;
  const nameStartX = rightX + Math.max(0, Math.round((800 - totalGridW) / 2));

  const nameBgRects = [];
  const nameLitRects = [];

  for (let gx = 0; gx < gridCols; gx += 1) {
    for (let gy = 0; gy < 9; gy += 1) {
      const px = (nameStartX + gx * nStep).toFixed(1);
      const py = (rightY + gy * nStep).toFixed(1);
      const isNamePixel =
        gy >= 1 &&
        gy <= 7 &&
        gx >= padX &&
        gx < padX + nameCols.length &&
        nameCols[gx - padX][gy - 1];

      const noiseLvl = rand() < 0.45 ? 0 : rand() < 0.72 ? 1 : rand() < 0.9 ? 2 : 3;
      const noiseFill = t.squares[noiseLvl];
      const d = ((gx / gridCols) * 0.9).toFixed(3);

      // Base contribution square (fades down when name lights up)
      nameBgRects.push(
        `<rect class="ng-bg" x="${px}" y="${py}" width="${nCell}" height="${nCell}" rx="3" fill="${noiseFill}" style="animation-delay:${d}s"/>`
      );

      if (isNamePixel) {
        const litFill = mode === "dark" ? t.squares[4] : t.squares[3];
        const delayLit = (0.85 + (gx / gridCols) * 1.15).toFixed(3);
        nameLitRects.push(
          `<rect class="ng-lit" x="${px}" y="${py}" width="${nCell}" height="${nCell}" rx="3" fill="${litFill}" style="animation-delay:${delayLit}s"/>`
        );
      }
    }
  }

  const roleText = truncate(config.role, 58);
  const locText = config.location;
  const userTag = `@${config.username}`;
  const fontChars = roleText + locText + userTag + "●•";

  const styles = `
    .av-px {
      transform-box: fill-box;
      transform-origin: center;
      animation: avPop 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes avPop {
      0%, 2% { opacity: 0; transform: scale(0.25); }
      10%, 84% { opacity: 1; transform: scale(1); }
      94%, 100% { opacity: 0; transform: scale(0.4); }
    }
    .ng-bg {
      opacity: 0.22;
      animation: bgFade 12s ease-in-out infinite;
    }
    @keyframes bgFade {
      0%, 4% { opacity: 0.95; }
      14%, 84% { opacity: 0.22; }
      94%, 100% { opacity: 0.95; }
    }
    .ng-lit {
      transform-box: fill-box;
      transform-origin: center;
      animation: nameLit 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes nameLit {
      0%, 5% { opacity: 0; transform: scale(0.45); }
      14%, 84% { opacity: 1; transform: scale(1); }
      94%, 100% { opacity: 0; transform: scale(0.45); }
    }
    .sweep {
      opacity: 0;
      animation: sweepMove 12s ease-in-out infinite;
    }
    @keyframes sweepMove {
      0%, 20% { transform: translateX(-180px); opacity: 0; }
      24% { opacity: 0.35; }
      44% { transform: translateX(${Math.round(totalGridW + 180)}px); opacity: 0; }
      100% { transform: translateX(${Math.round(totalGridW + 180)}px); opacity: 0; }
    }
    .meta-fade {
      animation: metaIn 12s ease infinite;
    }
    @keyframes metaIn {
      0%, 10% { opacity: 0; transform: translateY(6px); }
      20%, 86% { opacity: 1; transform: translateY(0); }
      95%, 100% { opacity: 0; transform: translateY(4px); }
    }
  `;

  const body = `
  <defs>
    <clipPath id="nameClip">
      <rect x="${nameStartX}" y="${rightY}" width="${totalGridW}" height="${9 * nStep - nGap}" rx="6"/>
    </clipPath>
    <linearGradient id="sweepGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${mode === "dark" ? "#FFFFFF" : t.squares[4]}" stop-opacity="0"/>
      <stop offset="50%" stop-color="${mode === "dark" ? "#FFFFFF" : t.squares[4]}" stop-opacity="0.7"/>
      <stop offset="100%" stop-color="${mode === "dark" ? "#FFFFFF" : t.squares[4]}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="${avX - 10}" y="${avY - 10}" width="${(avTotal + 20).toFixed(1)}" height="${(avTotal + 20).toFixed(1)}" rx="12" fill="none" stroke="${t.border}" stroke-width="1.2"/>
  <g>${avRects.join("")}</g>
  <text class="mono meta-fade" x="${rightX + 8}" y="68" font-size="14" font-weight="700" fill="${t.squares[3]}">${escapeXml(userTag)}</text>
  <g>${nameBgRects.join("")}</g>
  <g>${nameLitRects.join("")}</g>
  <g clip-path="url(#nameClip)">
    <rect class="sweep" x="${nameStartX}" y="${rightY - 10}" width="110" height="${9 * nStep + 20}" fill="url(#sweepGrad)"/>
  </g>
  <g class="meta-fade">
    <text class="mono" x="${nameStartX}" y="308" font-size="18" font-weight="700" fill="${t.text}">${escapeXml(roleText)}</text>
    <rect x="${nameStartX}" y="330" width="10" height="10" rx="2" fill="${t.squares[3]}"/>
    <text class="mono" x="${nameStartX + 20}" y="340" font-size="14" fill="${t.muted}">${escapeXml(locText)}</text>
  </g>
  `;

  return makeSvg({
    width: W,
    height: H,
    title: `${config.displayName} (${config.username}) header`,
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 2: ABOUT (git log --graph) ----------
async function renderAbout(mode) {
  const t = config.theme[mode];
  const W = 1280;
  const rows = config.about || [];
  const rowH = 48;
  const H = 96 + rows.length * rowH + 22;
  const lineStartY = 104;
  const lineEndY = lineStartY + Math.max(0, rows.length - 1) * rowH;

  let fontChars = "$ git log --graph --oneline --decorate (HEAD -> main) ABOUT ";
  const items = rows.map((r, i) => {
    const hash = shortHash(`${r.message}|${r.date}|${i}`);
    const headTag = i === 0 ? " (HEAD -> main)" : "";
    const msg = truncate(r.message, 68);
    fontChars += hash + headTag + msg + r.date;
    const y = lineStartY + i * rowH;
    const delay = (0.35 + i * 0.42).toFixed(2);
    return `
    <g class="log-row" style="animation-delay:${delay}s">
      <rect x="44" y="${y - 6}" width="12" height="12" rx="3" fill="${i === 0 ? t.squares[4] : t.squares[3]}" stroke="${t.card}" stroke-width="2"/>
      <text class="mono" x="76" y="${y + 5}" font-size="15" font-weight="700" fill="${t.squares[3]}">${hash}</text>
      ${
        i === 0
          ? `<text class="mono" x="154" y="${y + 5}" font-size="14" font-weight="700" fill="${t.squares[4]}">(HEAD -&gt; main)</text>`
          : ""
      }
      <text class="mono" x="${i === 0 ? 302 : 154}" y="${y + 5}" font-size="15" fill="${t.text}">${escapeXml(msg)}</text>
      <text class="mono" x="${W - 44}" y="${y + 5}" font-size="13" fill="${t.muted}" text-anchor="end">${escapeXml(r.date)}</text>
    </g>
    `;
  });

  const lineLen = Math.max(1, lineEndY - lineStartY);
  const styles = `
    .branch-line {
      stroke-dasharray: ${lineLen};
      stroke-dashoffset: 0;
      animation: drawLine 12s cubic-bezier(.4,0,.2,1) infinite;
    }
    @keyframes drawLine {
      0%, 2% { stroke-dashoffset: ${lineLen}; opacity: 0; }
      4% { opacity: 1; }
      22%, 86% { stroke-dashoffset: 0; opacity: 1; }
      95%, 100% { stroke-dashoffset: ${lineLen}; opacity: 0; }
    }
    .log-row {
      animation: rowIn 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes rowIn {
      0%, 4% { opacity: 0; transform: translateX(-10px); }
      14%, 86% { opacity: 1; transform: translateX(0); }
      95%, 100% { opacity: 0; transform: translateX(-6px); }
    }
  `;

  const body = `
  <text class="mono" x="44" y="44" font-size="12" font-weight="700" fill="${t.muted}" letter-spacing="1.6">ABOUT</text>
  <text class="mono" x="108" y="44" font-size="13" fill="${t.squares[3]}">$ git log --graph --oneline --decorate</text>
  <line x1="44" y1="62" x2="${W - 44}" y2="62" stroke="${t.border}" stroke-width="1"/>
  <line class="branch-line" x1="50" y1="${lineStartY}" x2="50" y2="${lineEndY}" stroke="${t.squares[2]}" stroke-width="2.5" stroke-linecap="round"/>
  ${items.join("")}
  `;

  return makeSvg({
    width: W,
    height: H,
    title: "About - git log",
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 3: STACK (8 per row) ----------
async function renderStack(mode) {
  const t = config.theme[mode];
  const W = 1280;
  const tools = (config.stack || []).slice(0, 16);
  const cols = 8;
  const rows = Math.ceil(tools.length / cols);
  const padX = 44;
  const gap = 14;
  const tileW = Math.floor((W - padX * 2 - gap * (cols - 1)) / cols);
  const tileH = 84;
  const H = 82 + rows * tileH + (rows - 1) * gap + 34;

  let fontChars = "STACK TOOLS & TECHNOLOGIES ";
  const tiles = tools.map((tool, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    const x = padX + c * (tileW + gap);
    const y = 78 + r * (tileH + gap);
    const label = truncate(tool.name, 12);
    fontChars += label;
    const delay = (0.1 + idx * 0.08).toFixed(2);
    const iconColor = mode === "dark" ? t.squares[4] : t.squares[3];
    const iconMarkup = getSimpleIconMarkup(tool.icon, 28, x + Math.round((tileW - 28) / 2), y + 18, iconColor);

    return `
    <g class="tile" style="animation-delay:${delay}s">
      <rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="12" fill="${t.squares[0]}" stroke="${t.border}" stroke-width="1"/>
      ${iconMarkup}
      <text class="mono" x="${x + tileW / 2}" y="${y + 67}" font-size="12" font-weight="700" fill="${t.text}" text-anchor="middle">${escapeXml(label)}</text>
    </g>
    `;
  });

  const styles = `
    .tile {
      transform-box: fill-box;
      transform-origin: center;
      animation: flipIn 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes flipIn {
      0%, 2% { opacity: 0; transform: scaleX(0.1) translateY(6px); }
      11%, 86% { opacity: 1; transform: scaleX(1) translateY(0); }
      95%, 100% { opacity: 0; transform: scaleX(0.1); }
    }
  `;

  const body = `
  <text class="mono" x="44" y="44" font-size="12" font-weight="700" fill="${t.muted}" letter-spacing="1.6">STACK</text>
  <text class="mono" x="108" y="44" font-size="13" fill="${t.squares[3]}">tools &amp; technologies</text>
  <line x1="44" y1="58" x2="${W - 44}" y2="58" stroke="${t.border}" stroke-width="1"/>
  ${tiles.join("")}
  `;

  return makeSvg({
    width: W,
    height: H,
    title: "Tech stack",
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 4: STATS (630x300, half width) ----------
async function renderStats(mode) {
  const t = config.theme[mode];
  const W = 630;
  const H = 300;
  const s = data.stats;
  const metrics = [
    { label: "Commits", value: s.commits },
    { label: "PRs", value: s.prs },
    { label: "Issues", value: s.issues },
    { label: "Stars", value: s.stars },
    { label: "Repos", value: s.repos },
  ];

  const maxLog = Math.max(1, ...metrics.map((m) => Math.log10(m.value + 1)));
  const maxBlocks = 10;
  const blockW = 56;
  const blockH = 11;
  const blockGap = 4;
  const baseY = 238;
  const startX = 64;
  const colStep = 110;

  let fontChars = "STATS activity towers Sample data ";
  const towers = [];

  metrics.forEach((m, mi) => {
    fontChars += m.label + String(m.value);
    const x = startX + mi * colStep;
    const ratio = m.value > 0 ? Math.log10(m.value + 1) / maxLog : 0;
    const blocks = m.value > 0 ? Math.max(1, Math.round(ratio * maxBlocks)) : 0;

    // Ghost empty slot base
    towers.push(`<rect x="${x}" y="${baseY - blockH}" width="${blockW}" height="${blockH}" rx="3" fill="${t.squares[0]}"/>`);

    for (let b = 0; b < blocks; b += 1) {
      const y = baseY - (b + 1) * (blockH + blockGap) + blockGap;
      const lvl = Math.min(4, Math.max(1, Math.ceil(((b + 1) / Math.max(1, blocks)) * 4)));
      const delay = (0.1 + mi * 0.14 + b * 0.06).toFixed(2);
      towers.push(
        `<rect class="drop" x="${x}" y="${y}" width="${blockW}" height="${blockH}" rx="3" fill="${t.squares[lvl]}" style="animation-delay:${delay}s"/>`
      );
    }

    const topY = baseY - Math.max(1, blocks) * (blockH + blockGap) - 8;
    const numDelay = (0.4 + mi * 0.14 + blocks * 0.05).toFixed(2);
    towers.push(
      `<text class="mono num-in" x="${x + blockW / 2}" y="${topY}" font-size="18" font-weight="700" fill="${t.text}" text-anchor="middle" style="animation-delay:${numDelay}s">${m.value}</text>`
    );
    towers.push(
      `<text class="mono" x="${x + blockW / 2}" y="${baseY + 26}" font-size="12" fill="${t.muted}" text-anchor="middle">${m.label}</text>`
    );
  });

  const sampleBadge = isSample
    ? `<rect x="${W - 122}" y="22" width="90" height="22" rx="11" fill="${t.squares[0]}" stroke="${t.border}" stroke-width="1"/><text class="mono" x="${W - 77}" y="37" font-size="10" fill="${t.muted}" text-anchor="middle">Sample data</text>`
    : "";

  const styles = `
    .drop {
      animation: blockDrop 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes blockDrop {
      0%, 2% { opacity: 0; transform: translateY(-28px); }
      11%, 86% { opacity: 1; transform: translateY(0); }
      95%, 100% { opacity: 0; transform: translateY(10px); }
    }
    .num-in {
      animation: fadeUp 12s ease infinite;
    }
    @keyframes fadeUp {
      0%, 5% { opacity: 0; transform: translateY(5px); }
      14%, 86% { opacity: 1; transform: translateY(0); }
      95%, 100% { opacity: 0; }
    }
  `;

  const body = `
  <text class="mono" x="32" y="38" font-size="12" font-weight="700" fill="${t.muted}" letter-spacing="1.6">STATS</text>
  ${sampleBadge}
  <line x1="32" y1="54" x2="${W - 32}" y2="54" stroke="${t.border}" stroke-width="1"/>
  ${towers.join("")}
  <line x1="40" y1="${baseY + 6}" x2="${W - 40}" y2="${baseY + 6}" stroke="${t.border}" stroke-width="1"/>
  `;

  return makeSvg({
    width: W,
    height: H,
    title: "GitHub stats",
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 5: LANGUAGES (630x300, 10x10 grid) ----------
async function renderLanguages(mode) {
  const t = config.theme[mode];
  const W = 630;
  const H = 300;
  const rawLangs = (data.languages || []).slice(0, 5);
  const totalSize = rawLangs.reduce((sum, l) => sum + (l.size || 0), 0) || 1;

  // Convert to percentages summing to exactly 100
  const langs = rawLangs.map((l) => ({
    ...l,
    pct: Math.round(((l.size || 0) / totalSize) * 100),
  }));
  const diff = 100 - langs.reduce((s, l) => s + l.pct, 0);
  if (langs.length > 0) langs[0].pct = Math.max(0, langs[0].pct + diff);

  const cells = [];
  const paletteShades = [t.squares[4], t.squares[3], t.squares[2], t.squares[1], mode === "dark" ? "#1E4B33" : "#BFE6C8"];
  let cursor = 0;
  langs.forEach((l, li) => {
    const shade = paletteShades[li % paletteShades.length];
    for (let k = 0; k < l.pct && cursor < 100; k += 1) {
      cells.push({ fill: shade, idx: cursor });
      cursor += 1;
    }
  });
  while (cursor < 100) {
    cells.push({ fill: t.squares[0], idx: cursor });
    cursor += 1;
  }

  const gCell = 17;
  const gGap = 3.5;
  const gStep = gCell + gGap;
  const gx0 = 36;
  const gy0 = 74;

  const gridRects = cells.map((c) => {
    const col = c.idx % 10;
    const row = Math.floor(c.idx / 10);
    const x = (gx0 + col * gStep).toFixed(1);
    const y = (gy0 + row * gStep).toFixed(1);
    const delay = (0.08 + c.idx * 0.025).toFixed(3);
    return `<rect class="sq" x="${x}" y="${y}" width="${gCell}" height="${gCell}" rx="3.5" fill="${c.fill}" style="animation-delay:${delay}s"/>`;
  });

  let fontChars = "LANGUAGES 1 square = 1% Sample data ";
  const legendItems = langs.map((l, li) => {
    const ly = 96 + li * 34;
    const shade = paletteShades[li % paletteShades.length];
    fontChars += l.name + `${l.pct}%`;
    const delay = (0.2 + li * 0.12).toFixed(2);
    return `
    <g class="leg" style="animation-delay:${delay}s">
      <rect x="278" y="${ly - 11}" width="13" height="13" rx="3" fill="${shade}"/>
      <text class="mono" x="302" y="${ly}" font-size="14" font-weight="700" fill="${t.text}">${escapeXml(truncate(l.name, 14))}</text>
      <text class="mono" x="${W - 36}" y="${ly}" font-size="14" fill="${t.muted}" text-anchor="end">${l.pct}%</text>
    </g>
    `;
  });

  const sampleBadge = isSample
    ? `<rect x="${W - 122}" y="22" width="90" height="22" rx="11" fill="${t.squares[0]}" stroke="${t.border}" stroke-width="1"/><text class="mono" x="${W - 77}" y="37" font-size="10" fill="${t.muted}" text-anchor="middle">Sample data</text>`
    : "";

  const styles = `
    .sq {
      transform-box: fill-box;
      transform-origin: center;
      animation: sqPop 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes sqPop {
      0%, 2% { opacity: 0; transform: scale(0.2); }
      9%, 86% { opacity: 1; transform: scale(1); }
      95%, 100% { opacity: 0; transform: scale(0.4); }
    }
    .leg {
      animation: legIn 12s ease infinite;
    }
    @keyframes legIn {
      0%, 4% { opacity: 0; transform: translateX(8px); }
      14%, 86% { opacity: 1; transform: translateX(0); }
      95%, 100% { opacity: 0; }
    }
  `;

  const body = `
  <text class="mono" x="32" y="38" font-size="12" font-weight="700" fill="${t.muted}" letter-spacing="1.6">LANGUAGES</text>
  <text class="mono" x="128" y="38" font-size="12" fill="${t.squares[3]}">1 square = 1%</text>
  ${sampleBadge}
  <line x1="32" y1="54" x2="${W - 32}" y2="54" stroke="${t.border}" stroke-width="1"/>
  ${gridRects.join("")}
  ${legendItems.join("")}
  `;

  return makeSvg({
    width: W,
    height: H,
    title: "Top languages",
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 6: STREAK (1280x260) ----------
async function renderStreak(mode) {
  const t = config.theme[mode];
  const W = 1280;
  const H = 260;
  const cal = data.calendar;
  const weeks = cal.weeks || [];
  const ls = cal.longestStreak || { count: 0, start: "", end: "" };
  const cs = cal.currentStreak || { count: 0, start: "", end: "" };

  const cell = 13;
  const gap = 3;
  const step = cell + gap;
  const gx0 = 44;
  const gy0 = 92;

  const rects = [];
  const streakDates = new Set();
  if (ls.start && ls.end) {
    for (const w of weeks) {
      for (const d of w) {
        if (d.date >= ls.start && d.date <= ls.end) streakDates.add(d.date);
      }
    }
  }
  const orderedStreak = [...streakDates].sort();
  const streakIndex = new Map(orderedStreak.map((d, i) => [d, i]));

  weeks.slice(-53).forEach((w, wi) => {
    w.forEach((d, di) => {
      const x = gx0 + wi * step;
      const y = gy0 + di * step;
      const fill = t.squares[d.level] || t.squares[0];
      const si = streakIndex.get(d.date);
      if (si !== undefined) {
        const delay = (0.35 + (si / Math.max(1, orderedStreak.length)) * 1.4).toFixed(3);
        const hi = mode === "dark" ? "#86F09B" : "#0E6B2F";
        rects.push(
          `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.5" fill="${fill}"/>` +
          `<rect class="st-lit" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.5" fill="${hi}" style="animation-delay:${delay}s"/>`
        );
      } else {
        rects.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.5" fill="${fill}"/>`);
      }
    });
  });

  const panelX = 926;
  const totalRange = `${formatDateShort(cal.rangeStart)} - ${formatDateShort(cal.rangeEnd)}`;
  const lsRange = ls.start ? `${formatDateShort(ls.start)} - ${formatDateShort(ls.end)}` : "—";
  const csRange = cs.count > 0 ? `${formatDateShort(cs.start)} - ${formatDateShort(cs.end)}` : "No active streak";

  const fontChars = `STREAK Total Current Longest days Sample data ${cal.totalContributions} ${cs.count} ${ls.count} ${totalRange} ${lsRange} ${csRange}`;
  const sampleBadge = isSample
    ? `<rect x="${W - 134}" y="22" width="90" height="22" rx="11" fill="${t.squares[0]}" stroke="${t.border}" stroke-width="1"/><text class="mono" x="${W - 89}" y="37" font-size="10" fill="${t.muted}" text-anchor="middle">Sample data</text>`
    : "";

  const styles = `
    .st-lit {
      transform-box: fill-box;
      transform-origin: center;
      animation: streakGlow 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes streakGlow {
      0%, 4% { opacity: 0; transform: scale(0.7); }
      14%, 84% { opacity: 1; transform: scale(1); }
      94%, 100% { opacity: 0; transform: scale(0.8); }
    }
    .st-num {
      animation: stFade 12s ease infinite;
    }
    @keyframes stFade {
      0%, 6% { opacity: 0; transform: translateY(5px); }
      16%, 86% { opacity: 1; transform: translateY(0); }
      95%, 100% { opacity: 0; }
    }
  `;

  const body = `
  <text class="mono" x="44" y="40" font-size="12" font-weight="700" fill="${t.muted}" letter-spacing="1.6">STREAK</text>
  <text class="mono" x="114" y="40" font-size="12" fill="${t.squares[3]}">${escapeXml(totalRange)}</text>
  ${sampleBadge}
  <line x1="44" y1="56" x2="${W - 44}" y2="56" stroke="${t.border}" stroke-width="1"/>
  <g>${rects.join("")}</g>
  <line x1="${panelX - 18}" y1="74" x2="${panelX - 18}" y2="230" stroke="${t.border}" stroke-width="1"/>
  <g class="st-num">
    <text class="mono" x="${panelX}" y="96" font-size="12" fill="${t.muted}">TOTAL</text>
    <text class="mono" x="${panelX}" y="128" font-size="30" font-weight="700" fill="${t.text}">${cal.totalContributions}</text>
    <text class="mono" x="${panelX}" y="148" font-size="11" fill="${t.muted}">contributions</text>

    <text class="mono" x="${panelX + 168}" y="96" font-size="12" fill="${t.muted}">CURRENT</text>
    <text class="mono" x="${panelX + 168}" y="128" font-size="30" font-weight="700" fill="${t.squares[4]}">${cs.count}</text>
    <text class="mono" x="${panelX + 168}" y="148" font-size="11" fill="${t.muted}">${escapeXml(csRange)}</text>

    <text class="mono" x="${panelX}" y="186" font-size="12" fill="${t.muted}">LONGEST STREAK</text>
    <text class="mono" x="${panelX}" y="216" font-size="24" font-weight="700" fill="${t.squares[3]}">${ls.count} days</text>
    <text class="mono" x="${panelX + 168}" y="214" font-size="12" fill="${t.muted}">${escapeXml(lsRange)}</text>
  </g>
  `;

  return makeSvg({
    width: W,
    height: H,
    title: "Contribution streak",
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 7a: PROJECTS HEADING (1280x70) ----------
async function renderProjectsHeading(mode) {
  const t = config.theme[mode];
  const W = 1280;
  const H = 68;
  const fontChars = "PROJECTS selected repositories ";
  const body = `
  <rect x="44" y="27" width="14" height="14" rx="3" fill="${t.squares[3]}"/>
  <text class="mono" x="70" y="39" font-size="13" font-weight="700" fill="${t.text}" letter-spacing="1.8">PROJECTS</text>
  <text class="mono" x="172" y="39" font-size="13" fill="${t.muted}">selected repositories</text>
  `;
  return makeSvg({
    width: W,
    height: H,
    title: "Projects",
    mode,
    fontChars,
    styles: "",
    body,
  });
}

// ---------- CARD 7b: PROJECT CARD (630x195) ----------
async function renderProjectCard(mode, proj, idx) {
  const t = config.theme[mode];
  const W = 630;
  const H = 195;
  const lines = wrapText(proj.description, 48, 2);
  const tags = (proj.tags || []).slice(0, 3);
  let fontChars = proj.name + lines.join("") + proj.language + tags.join("") + "↗";

  let tagX = 32;
  const tagMarkup = tags
    .map((tg) => {
      const tw = Math.max(54, tg.length * 8 + 20);
      const out = `<rect x="${tagX}" y="140" width="${tw}" height="24" rx="12" fill="${t.squares[0]}" stroke="${t.border}" stroke-width="1"/><text class="mono" x="${tagX + tw / 2}" y="156" font-size="11" fill="${t.muted}" text-anchor="middle">${escapeXml(tg)}</text>`;
      tagX += tw + 8;
      return out;
    })
    .join("");

  const delay = (0.12 + idx * 0.14).toFixed(2);
  const styles = `
    .p-in {
      animation: pReveal 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes pReveal {
      0%, 2% { opacity: 0; transform: translateY(8px); }
      12%, 86% { opacity: 1; transform: translateY(0); }
      95%, 100% { opacity: 0; transform: translateY(4px); }
    }
  `;

  const body = `
  <g class="p-in" style="animation-delay:${delay}s">
    <rect x="32" y="28" width="12" height="12" rx="3" fill="${t.squares[3]}"/>
    <text class="mono" x="54" y="40" font-size="19" font-weight="700" fill="${t.text}">${escapeXml(proj.name)}</text>
    <text class="mono" x="${W - 32}" y="40" font-size="18" fill="${t.squares[3]}" text-anchor="end">↗</text>
    ${lines.map((ln, i) => `<text class="mono" x="32" y="${78 + i * 24}" font-size="14" fill="${t.muted}">${escapeXml(ln)}</text>`).join("")}
    ${tagMarkup}
    <circle cx="${W - 122}" cy="152" r="5" fill="${proj.langColor || t.squares[3]}"/>
    <text class="mono" x="${W - 32}" y="156" font-size="12" font-weight="700" fill="${t.text}" text-anchor="end">${escapeXml(proj.language)}</text>
  </g>
  `;

  return makeSvg({
    width: W,
    height: H,
    title: `Project ${proj.name}`,
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 8: LINK BUTTON (305x84) ----------
async function renderLinkCard(mode, link, idx) {
  const t = config.theme[mode];
  const W = 305;
  const H = 84;
  const handle = truncate(link.handle || link.name, 20);
  const fontChars = link.name + handle;
  const iconColor = mode === "dark" ? t.squares[4] : t.squares[3];
  const delay = (0.1 + idx * 0.1).toFixed(2);

  const styles = `
    .lnk {
      animation: lnkIn 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes lnkIn {
      0%, 2% { opacity: 0; transform: translateY(6px); }
      12%, 86% { opacity: 1; transform: translateY(0); }
      95%, 100% { opacity: 0; }
    }
  `;

  const body = `
  <g class="lnk" style="animation-delay:${delay}s">
    <rect x="20" y="20" width="44" height="44" rx="10" fill="${t.squares[0]}" stroke="${t.border}" stroke-width="1"/>
    ${getSimpleIconMarkup(link.icon, 22, 31, 31, iconColor)}
    <text class="mono" x="78" y="38" font-size="15" font-weight="700" fill="${t.text}">${escapeXml(link.name)}</text>
    <text class="mono" x="78" y="58" font-size="12" fill="${t.muted}">${escapeXml(handle)}</text>
  </g>
  `;

  return makeSvg({
    width: W,
    height: H,
    title: `${link.name} link`,
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- CARD 9: FOOTER (1280x108) ----------
async function renderFooter(mode) {
  const t = config.theme[mode];
  const W = 1280;
  const H = 108;
  const bars = 63;
  const bW = 11;
  const bGap = 4;
  const startX = 44;
  const fontChars = "$ git push origin main Everything up-to-date ";

  const rects = [];
  for (let i = 0; i < bars; i += 1) {
    const x = startX + i * (bW + bGap);
    const delay = (0.15 + i * 0.045).toFixed(3);
    const lvl = i < 20 ? 2 : i < 45 ? 3 : 4;
    rects.push(`<rect x="${x}" y="58" width="${bW}" height="14" rx="3" fill="${t.squares[0]}"/>`);
    rects.push(`<rect class="bar-on" x="${x}" y="58" width="${bW}" height="14" rx="3" fill="${t.squares[lvl]}" style="animation-delay:${delay}s"/>`);
  }

  const styles = `
    .bar-on {
      animation: barFill 12s cubic-bezier(.22,1,.36,1) infinite;
    }
    @keyframes barFill {
      0%, 2% { opacity: 0; }
      9%, 86% { opacity: 1; }
      95%, 100% { opacity: 0; }
    }
    .done-txt {
      animation: doneIn 12s ease infinite;
    }
    @keyframes doneIn {
      0%, 16% { opacity: 0; }
      24%, 86% { opacity: 1; }
      95%, 100% { opacity: 0; }
    }
  `;

  const body = `
  <text class="mono" x="44" y="40" font-size="15" font-weight="700" fill="${t.text}">$ git push origin main</text>
  <g>${rects.join("")}</g>
  <text class="mono done-txt" x="${W - 44}" y="70" font-size="14" font-weight="700" fill="${t.squares[4]}" text-anchor="end">Everything up-to-date</text>
  `;

  return makeSvg({
    width: W,
    height: H,
    title: "Footer",
    mode,
    fontChars,
    styles,
    body,
  });
}

// ---------- WRITE ALL CARDS ----------
const avatarGrid = await buildAvatarGrid();
const written = [];

async function emit(name, renderer) {
  for (const mode of ["light", "dark"]) {
    const svg = await renderer(mode);
    const filename = `${name}-${mode}.svg`;
    await writeFile(join(cardsDir, filename), svg, "utf8");
    written.push(filename);
  }
}

await emit("header", (m) => renderHeader(m, avatarGrid));
await emit("about", (m) => renderAbout(m));
await emit("stack", (m) => renderStack(m));
await emit("stats", (m) => renderStats(m));
await emit("languages", (m) => renderLanguages(m));
await emit("streak", (m) => renderStreak(m));
await emit("projects-heading", (m) => renderProjectsHeading(m));

const projects = (config.projects || []).slice(0, 4);
for (let i = 0; i < projects.length; i += 1) {
  await emit(`project-${i + 1}`, (m) => renderProjectCard(m, projects[i], i));
}

const links = (config.links || []).slice(0, 4);
for (let i = 0; i < links.length; i += 1) {
  await emit(`link-${i + 1}`, (m) => renderLinkCard(m, links[i], i));
}

await emit("footer", (m) => renderFooter(m));

// ---------- GENERATE README.md ----------
const pic = (name, alt, width) => `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./profile/cards/${name}-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./profile/cards/${name}-light.svg" />
  <img alt="${escapeXml(alt)}" src="./profile/cards/${name}-dark.svg" width="${width}" />
</picture>`;

const projectPairs = [];
for (let i = 0; i < projects.length; i += 2) {
  const a = projects[i];
  const b = projects[i + 1];
  const line = [
    `<a href="${a.url}">${pic(`project-${i + 1}`, `Project ${a.name}: ${a.description}`, "49%")}</a>`,
    b ? `<a href="${b.url}">${pic(`project-${i + 2}`, `Project ${b.name}: ${b.description}`, "49%")}</a>` : "",
  ]
    .filter(Boolean)
    .join("\n");
  projectPairs.push(`<p align="center">\n${line}\n</p>`);
}

const linkRow = links
  .map((l, i) => `<a href="${l.url}">${pic(`link-${i + 1}`, `${l.name}: ${l.handle || l.url}`, "23%")}</a>`)
  .join("\n");

const readme = `<p align="center">
${pic("header", `${config.displayName} (@${config.username}) header`, "100%")}
</p>

<p align="center">
${pic("about", `About ${config.displayName} as git log`, "100%")}
</p>

<p align="center">
${pic("stack", `Tech stack of ${config.displayName}`, "100%")}
</p>

<p align="center">
${pic("stats", `GitHub stats for @${config.username}`, "49%")}
${pic("languages", `Top languages for @${config.username}`, "49%")}
</p>

<p align="center">
${pic("streak", `Contribution streak for @${config.username}`, "100%")}
</p>

<p align="center">
${pic("projects-heading", "Selected projects", "100%")}
</p>

${projectPairs.join("\n\n")}

<p align="center">
${linkRow}
</p>

<p align="center">
${pic("footer", "git push origin main - Everything up-to-date", "100%")}
</p>
`;

await writeFile(join(rootDir, "README.md"), readme, "utf8");
console.log(`Rendered ${written.length} SVG cards into profile/cards/ and updated README.md (${isSample ? "sample data" : "real GitHub data"}).`);
