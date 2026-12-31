// РИСУНКИ: ночной лес и карта. Компьютер рисует их сам по формулам, поэтому картинки не нужно скачивать.
// Лес есть в двух видах: спокойный и тревожный (красное небо).
const CALM = { sky: ['#04141f', '#14495a', '#79b9bf'], moon: '#f8ecd0', glow: '#f7e6bd', mist: '#b9dfe2', hills: ['#4b8c97', '#2a6875', '#174b59'], pines: ['#0f3b49', '#0a2a38', '#041520'] };
const DANGER = { sky: ['#1a040b', '#6d1224', '#ef7a5f'], moon: '#ffd2bd', glow: '#ff6b5a', mist: '#ff9c85', hills: ['#a5394a', '#7a2136', '#521426'], pines: ['#3f0e1d', '#290813', '#12040a'] };

// Случайные числа, которые каждый раз одинаковы: лес не меняется при обновлении страницы.
function dice(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const between = (r, a, b) => a + (b - a) * r();
const n = Math.round;

function hills(W, H, base, height, seed, color) {
  const r = dice(seed);
  let p = [0.4, 0.7, 0.45], k = 1;
  while (p.length < W / 14) { // каждый отрезок делим пополам и чуть сдвигаем середину
    p = p.flatMap((a, i) => (i ? [(p[i - 1] + a) / 2 + between(r, -0.45, 0.45) / k, a] : [a]));
    k *= 1.95;
  }
  const line = p.map((y, i) => `${n((i * W) / (p.length - 1))} ${n(base - y * height)}`).join('L');
  return `<path fill="${color}" d="M0 ${H}L${line}L${W} ${H}Z"/>`;
}
function pine(x, y, h, r) {
  const left = [], right = [];
  for (let i = 1; i <= 7; i++) {
    const w = h * 0.18 * (i / 7) * between(r, 0.85, 1.15), at = y - h + (h * 0.95 * i) / 7;
    right.push(`${n(x + w)} ${n(at)}L${n(x + w * 0.45)} ${n(at - h * 0.02)}`);
    left.unshift(`${n(x - w * 0.45)} ${n(at - h * 0.02)}L${n(x - w)} ${n(at)}`);
  }
  return `M${n(x)} ${n(y - h)}L${right.join('L')}L${n(x)} ${n(y)}L${left.join('L')}Z`;
}
function pines(W, y, low, high, step, seed, color) {
  const r = dice(seed);
  let d = '';
  for (let x = 0; x < W + 20; x += step * between(r, 0.5, 1.3)) d += pine(x, y + between(r, -6, 14), between(r, low, high), r);
  return `<path fill="${color}" d="${d}"/>`;
}

function forest(c) {
  const W = 1800, H = 1000, r = dice(4);
  const stars = Array.from({ length: 120 }, () => `<circle cx="${n(r() * W)}" cy="${n(r() * 430)}" r="${between(r, 0.7, 2.1).toFixed(1)}" opacity="${between(r, 0.25, 0.85).toFixed(2)}"/>`).join('');
  const bird = (x, y, s) => `M${x} ${y}q${6 * s} ${-9 * s} ${14 * s} 0q${8 * s} ${-9 * s} ${14 * s} 0`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice"><defs>
<linearGradient id="s" x2="0" y2="1"><stop stop-color="${c.sky[0]}"/><stop offset=".48" stop-color="${c.sky[1]}"/><stop offset=".76" stop-color="${c.sky[2]}"/></linearGradient>
<radialGradient id="g"><stop stop-color="${c.glow}" stop-opacity=".6"/><stop offset="1" stop-color="${c.glow}" stop-opacity="0"/></radialGradient>
<linearGradient id="m" x2="0" y2="1"><stop stop-color="${c.mist}" stop-opacity="0"/><stop offset="1" stop-color="${c.mist}" stop-opacity=".38"/></linearGradient></defs>
<path fill="url(#s)" d="M0 0h${W}v${H}H0z"/><g fill="#fff">${stars}</g><circle cx="960" cy="380" r="360" fill="url(#g)"/><circle cx="960" cy="380" r="108" fill="${c.moon}"/>
<path d="${bird(905, 395, 1.1)}${bird(955, 360, 0.8)}${bird(1010, 384, 0.65)}" fill="none" stroke="${c.pines[2]}" stroke-width="3.500" stroke-linecap="round"/>
${hills(W, H, 740, 330, 21, c.hills[0])}${hills(W, H, 810, 280, 5, c.hills[1])}<path fill="url(#m)" d="M0 500h${W}v330H0z"/>
${hills(W, H, 860, 180, 33, c.hills[2])}${pines(W, 890, 70, 130, 26, 2, c.pines[0])}<path fill="url(#m)" opacity=".5" d="M0 700h${W}v200H0z"/>
${pines(W, 955, 110, 200, 44, 7, c.pines[1])}${pines(W, 1025, 170, 330, 105, 9, c.pines[2])}</svg>`;
}

function map() {
  const W = 1200, H = 800;
  const ring = (cx, cy, R, ph) => 'M' + Array.from({ length: 60 }, (_, i) => {
    const a = (i / 60) * 2 * Math.PI, q = R * (1 + 0.16 * Math.sin(3 * a + ph) + 0.09 * Math.sin(5 * a + ph * 2));
    return `${n(cx + q * 1.25 * Math.cos(a))} ${n(cy + q * Math.sin(a))}`;
  }).join('L') + 'Z';
  let rings = '';
  for (const [cx, cy, count, ph] of [[300, 230, 9, 1], [880, 300, 11, 2.4], [560, 640, 8, 4]]) for (let k = count; k; k--) rings += ring(cx, cy, k * 34, ph + k * 0.07);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><path fill="#0a2f3e" d="M0 0h${W}v${H}H0z"/>
<path d="${rings}" fill="#1d5665" fill-opacity=".1" stroke="#5aa3b0" stroke-opacity=".34"/>
<path d="M-10 520C180 470 260 560 420 470S640 380 700 200 860 90 900-10" fill="none" stroke="#7cc4cf" stroke-width="15" stroke-opacity=".55"/>
<path d="M120 810C200 640 420 640 520 520S820 520 960 560 1120 480 1210 500M520 520C500 380 380 330 330 200M960 560C980 660 940 740 960 810" fill="none" stroke="#ecd9a6" stroke-opacity=".6" stroke-width="4" stroke-dasharray="2 11" stroke-linecap="round"/></svg>`;
}

for (const [name, svg] of [['forest', forest(CALM)], ['danger', forest(DANGER)], ['map', map()]]) {
  document.documentElement.style.setProperty(`--${name}`, `url(${URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))})`);
}
