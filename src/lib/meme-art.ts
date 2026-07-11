/**
 * VOLT meme-art engine — generates original SVG memecoins (no external CDN).
 * Styles: pepe-ish frogs, doges, cats, rockets, coins, aliens — all vector, unique per seed.
 */

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const PALETTES = [
  ["#a78bfa", "#4c1d95", "#22d3ee"],
  ["#f472b6", "#9d174d", "#fbbf24"],
  ["#34d399", "#065f46", "#a7f3d0"],
  ["#38bdf8", "#0c4a6e", "#fef08a"],
  ["#fb923c", "#7c2d12", "#fdba74"],
  ["#e879f9", "#701a75", "#67e8f9"],
  ["#facc15", "#713f12", "#86efac"],
  ["#2dd4bf", "#134e4a", "#f9a8d4"],
];

export type MemeStyle =
  | "frog"
  | "doge"
  | "cat"
  | "rocket"
  | "coin"
  | "alien"
  | "ape"
  | "pixel";

const STYLES: MemeStyle[] = [
  "frog",
  "doge",
  "cat",
  "rocket",
  "coin",
  "alien",
  "ape",
  "pixel",
];

function pickStyle(h: number): MemeStyle {
  return STYLES[h % STYLES.length];
}

function creature(style: MemeStyle, fg: string, bg: string, mid: string, h: number): string {
  const wink = h % 3 === 0;
  switch (style) {
    case "frog":
      return `
        <ellipse cx="128" cy="140" rx="78" ry="70" fill="${fg}"/>
        <ellipse cx="88" cy="100" rx="28" ry="30" fill="${fg}"/>
        <ellipse cx="168" cy="100" rx="28" ry="30" fill="${fg}"/>
        <circle cx="88" cy="100" r="12" fill="#0a0a0a"/>
        <circle cx="168" cy="100" r="12" fill="#0a0a0a"/>
        <circle cx="92" cy="96" r="4" fill="#fff"/>
        <circle cx="172" cy="96" r="4" fill="#fff"/>
        <ellipse cx="128" cy="155" rx="22" ry="14" fill="${bg}" opacity="0.5"/>
        <path d="M100 165 Q128 185 156 165" stroke="#0a0a0a" stroke-width="5" fill="none" stroke-linecap="round"/>
        <ellipse cx="55" cy="160" rx="18" ry="12" fill="${mid}"/>
        <ellipse cx="201" cy="160" rx="18" ry="12" fill="${mid}"/>`;
    case "doge":
      return `
        <ellipse cx="128" cy="145" rx="70" ry="65" fill="${fg}"/>
        <polygon points="60,90 85,40 110,95" fill="${fg}"/>
        <polygon points="196,90 171,40 146,95" fill="${fg}"/>
        <circle cx="100" cy="130" r="10" fill="#0a0a0a"/>
        <circle cx="156" cy="130" r="10" fill="#0a0a0a"/>
        ${wink ? `<line x1="90" y1="130" x2="110" y2="130" stroke="#0a0a0a" stroke-width="4"/>` : ""}
        <ellipse cx="128" cy="155" rx="14" ry="10" fill="${bg}"/>
        <path d="M105 175 Q128 195 151 175" stroke="#0a0a0a" stroke-width="4" fill="none"/>
        <text x="128" y="230" text-anchor="middle" font-size="18" font-family="Comic Sans MS, cursive" fill="#fff" opacity="0.85">such launch</text>`;
    case "cat":
      return `
        <ellipse cx="128" cy="150" rx="68" ry="60" fill="${fg}"/>
        <polygon points="70,110 85,50 115,105" fill="${fg}"/>
        <polygon points="186,110 171,50 141,105" fill="${fg}"/>
        <circle cx="105" cy="140" r="9" fill="#0a0a0a"/>
        <circle cx="151" cy="140" r="9" fill="#0a0a0a"/>
        <polygon points="128,155 118,170 138,170" fill="${mid}"/>
        <path d="M108 185 Q128 200 148 185" stroke="#0a0a0a" stroke-width="3" fill="none"/>
        <line x1="70" y1="160" x2="40" y2="150" stroke="${mid}" stroke-width="3"/>
        <line x1="186" y1="160" x2="216" y2="150" stroke="${mid}" stroke-width="3"/>`;
    case "rocket":
      return `
        <rect x="108" y="60" width="40" height="110" rx="20" fill="${fg}"/>
        <polygon points="108,70 128,30 148,70" fill="${mid}"/>
        <circle cx="128" cy="110" r="12" fill="${bg}"/>
        <polygon points="108,160 90,200 118,170" fill="${fg}"/>
        <polygon points="148,160 166,200 138,170" fill="${fg}"/>
        <polygon points="118,170 128,220 138,170" fill="#f97316"/>
        <polygon points="122,190 128,230 134,190" fill="#fbbf24"/>`;
    case "coin":
      return `
        <circle cx="128" cy="128" r="80" fill="${fg}"/>
        <circle cx="128" cy="128" r="62" fill="${bg}" opacity="0.35"/>
        <circle cx="128" cy="128" r="50" fill="none" stroke="${mid}" stroke-width="6"/>
        <text x="128" y="142" text-anchor="middle" font-size="56" font-weight="900" font-family="system-ui" fill="#0a0a0a">$</text>`;
    case "alien":
      return `
        <ellipse cx="128" cy="140" rx="60" ry="75" fill="${fg}"/>
        <ellipse cx="100" cy="125" rx="22" ry="28" fill="#0a0a0a"/>
        <ellipse cx="156" cy="125" rx="22" ry="28" fill="#0a0a0a"/>
        <circle cx="105" cy="120" r="6" fill="${mid}"/>
        <circle cx="161" cy="120" r="6" fill="${mid}"/>
        <path d="M110 175 Q128 190 146 175" stroke="#0a0a0a" stroke-width="4" fill="none"/>
        <line x1="128" y1="55" x2="128" y2="30" stroke="${mid}" stroke-width="4"/>
        <circle cx="128" cy="26" r="8" fill="${mid}"/>`;
    case "ape":
      return `
        <ellipse cx="128" cy="145" rx="72" ry="68" fill="${fg}"/>
        <ellipse cx="128" cy="165" rx="40" ry="32" fill="${mid}" opacity="0.6"/>
        <circle cx="100" cy="130" r="11" fill="#0a0a0a"/>
        <circle cx="156" cy="130" r="11" fill="#0a0a0a"/>
        <ellipse cx="128" cy="155" rx="16" ry="12" fill="${bg}"/>
        <path d="M100 180 Q128 200 156 180" stroke="#0a0a0a" stroke-width="4" fill="none"/>
        <ellipse cx="55" cy="100" rx="20" ry="28" fill="${fg}"/>
        <ellipse cx="201" cy="100" rx="20" ry="28" fill="${fg}"/>`;
    case "pixel":
    default: {
      const cells = [];
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const on = (h + x * 17 + y * 31) % 5 !== 0;
          if (!on) continue;
          const c = (x + y) % 2 === 0 ? fg : mid;
          cells.push(
            `<rect x="${48 + x * 20}" y="${48 + y * 20}" width="18" height="18" fill="${c}" rx="2"/>`,
          );
        }
      }
      return cells.join("");
    }
  }
}

export function memeAvatarDataUrl(seed: string, symbol: string): string {
  const h = hash(seed + ":" + symbol);
  const [fg, bg, mid] = PALETTES[h % PALETTES.length];
  const style = pickStyle(h);
  const initials = (symbol || "??").slice(0, 4).toUpperCase();
  const body = creature(style, fg, bg, mid, h);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="100%" stop-color="#0a0a0a"/>
    </linearGradient>
    <filter id="glow"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="256" height="256" rx="40" fill="url(#bg)"/>
  <circle cx="200" cy="40" r="50" fill="${fg}" opacity="0.15"/>
  <circle cx="40" cy="210" r="60" fill="${mid}" opacity="0.12"/>
  <g filter="url(#glow)">${body}</g>
  <rect x="16" y="208" width="100" height="28" rx="10" fill="#000" opacity="0.45"/>
  <text x="66" y="227" text-anchor="middle" font-family="ui-sans-serif,system-ui" font-size="12" font-weight="800" fill="${fg}">$${initials}</text>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function memeBannerDataUrl(seed: string, name: string): string {
  const h = hash(seed + "-banner");
  const [fg, bg, mid] = PALETTES[h % PALETTES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="50%" stop-color="#0b0b12"/>
      <stop offset="100%" stop-color="${fg}" stop-opacity="0.5"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="400" fill="url(#g)"/>
  <circle cx="980" cy="80" r="160" fill="${mid}" opacity="0.15"/>
  <circle cx="200" cy="320" r="120" fill="${fg}" opacity="0.12"/>
  <text x="60" y="210" font-family="ui-sans-serif,system-ui" font-size="64" font-weight="900" fill="#fff">${name.slice(0, 28)}</text>
  <text x="60" y="260" font-family="ui-sans-serif,system-ui" font-size="22" fill="${mid}" opacity="0.9">Fair launch on VOLT · Solana bonding curve</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
