/* omr-core.js — leitura das grades de resposta (sem DOM; roda no navegador e no Node).
   Coordenadas da folha em mm, origem no canto superior esquerdo (como nos JSONs). */
(function (root) {
'use strict';

const DEFAULT_LAYOUT = {
  page: [210, 297],
  fid: { TL: [15.5, 15.5], TR: [194.5, 15.5], BR: [194.5, 281.5], BL: [15.5, 281.5] },
  fidSize: 7.0,
  mark: [23.25, 15.5], markSize: 3.5,
  qrBox: [160, 247, 186, 273]
};

const TH = { MARK: 0.40, DOUBT: 0.15 };   // escurecimento normalizado (0 = papel, 1 = preto dos marcadores)

/* ---------- imagem ---------- */
function grayFromRGBA(data, w, h) {
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  return { w, h, d: g };
}

function downscale(img, f) {
  const w = Math.floor(img.w / f), h = Math.floor(img.h / f), d = new Uint8Array(w * h), W = img.w, s = img.d, n = f * f;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let t = 0;
    for (let yy = 0; yy < f; yy++) { const o = (y * f + yy) * W + x * f; for (let xx = 0; xx < f; xx++) t += s[o + xx]; }
    d[y * w + x] = (t / n) | 0;
  }
  return { w, h, d };
}

function binarize(img, win, k, minDiff) {
  const { w, h, d } = img, W1 = w + 1, I = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += d[y * w + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; } }
  const r = win >> 1, m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0];
      const mean = s / ((y1 - y0) * (x1 - x0)), v = d[y * w + x];
      m[y * w + x] = (v < mean * k && mean - v > minDiff) ? 1 : 0;
    }
  }
  return m;
}

function components(m, w, h) {
  const lab = new Int32Array(w * h), stack = new Int32Array(w * h), comps = [];
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (!m[i] || lab[i]) continue;
    n++; let sp = 0; stack[sp++] = i; lab[i] = n;
    let area = 0, sx = 0, sy = 0, minx = w, maxx = 0, miny = h, maxy = 0;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      area++; sx += x; sy += y;
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx; if (m[q] && !lab[q]) { lab[q] = n; stack[sp++] = q; }
        }
      }
    }
    comps.push({ id: n, area, cx: sx / area, cy: sy / area, minx, maxx, miny, maxy });
  }
  return { lab, comps };
}

/* ---------- geometria ---------- */
function solve(A, b) {               // Gauss com pivô parcial
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k]; x[r] = s / A[r][r]; }
  return x;
}

function homography(src, dst) {      // src (mm) -> dst (px), 4 pontos
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b); return h ? h.concat([1]) : null;
}

function applyH(H, x, y) {
  const z = H[6] * x + H[7] * y + 1;
  return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z];
}

function sample(img, x, y) {
  const { w, h, d } = img;
  if (x < 0) x = 0; if (y < 0) y = 0; if (x > w - 1.001) x = w - 1.001; if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + w] * (1 - fx) + d[i + w + 1] * fx) * fy;
}

/* ---------- pontos de amostragem (mm) ---------- */
const _cache = {};
function disk(r, step) {
  const k = 'd' + r + '_' + step; if (_cache[k]) return _cache[k];
  const p = []; for (let y = -r; y <= r + 1e-9; y += step) for (let x = -r; x <= r + 1e-9; x += step) if (x * x + y * y <= r * r) p.push([x, y]);
  return (_cache[k] = p);
}
function ring(r, n) {
  const k = 'r' + r + '_' + n; if (_cache[k]) return _cache[k];
  const p = []; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; p.push([r * Math.cos(a), r * Math.sin(a)]); }
  return (_cache[k] = p);
}
function annulus(r0, r1, step) {
  const k = 'a' + r0 + '_' + r1 + '_' + step; if (_cache[k]) return _cache[k];
  const p = []; for (let y = -r1; y <= r1 + 1e-9; y += step) for (let x = -r1; x <= r1 + 1e-9; x += step) { const q = x * x + y * y; if (q >= r0 * r0 && q <= r1 * r1) p.push([x, y]); }
  return (_cache[k] = p);
}
function vals(img, H, cx, cy, pts) {
  const out = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i++) { const [u, v] = applyH(H, cx + pts[i][0], cy + pts[i][1]); out[i] = sample(img, u, v); }
  return out;
}
function mean(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
function pct(a, p) { const b = Array.from(a).sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.max(0, Math.round(p * (b.length - 1))))]; }
function median(a) { return pct(a, 0.5); }

/* ---------- localizar a folha ---------- */
function locate(img, layout) {
  layout = layout || DEFAULT_LAYOUT;
  const f = Math.max(1, Math.round(Math.max(img.w, img.h) / 1000));
  const sm = f > 1 ? downscale(img, f) : img;
  const mask = binarize(sm, 61, 0.72, 25);
  const { lab, comps } = components(mask, sm.w, sm.h);
  const minArea = Math.max(12, (sm.w * sm.h) / 60000);
  const cands = [];
  for (const c of comps) {
    if (c.area < minArea) continue;
    const bw = c.maxx - c.minx + 1, bh = c.maxy - c.miny + 1, asp = bw / bh;
    if (asp < 0.45 || asp > 2.2) continue;
    if (c.area < 0.4 * bw * bh) continue;
    let md = 0;
    for (let y = c.miny; y <= c.maxy; y++) for (let x = c.minx; x <= c.maxx; x++) if (lab[y * sm.w + x] === c.id) { const q = (x - c.cx) ** 2 + (y - c.cy) ** 2; if (q > md) md = q; }
    const ratio = (Math.sqrt(md) + 0.7) / Math.sqrt(c.area);
    if (ratio < 0.63 || ratio > 0.86) continue;
    c.ratio = ratio; cands.push(c);
  }
  cands.sort((a, b) => b.area - a.area);
  const top = cands.slice(0, 16);
  const F = layout.fid, fs = layout.fidSize;
  const expQ = (F.TR[0] - F.TL[0]) * (F.BL[1] - F.TL[1]) / (fs * fs);
  const expS = (F.TR[0] - F.TL[0]) / (F.BL[1] - F.TL[1]);
  const quads = [];
  for (let a = 0; a < top.length; a++) for (let b = a + 1; b < top.length; b++) for (let c = b + 1; c < top.length; c++) for (let d = c + 1; d < top.length; d++) {
    const q = [top[a], top[b], top[c], top[d]];
    const ar = q.map(o => o.area), amax = Math.max(...ar), amin = Math.min(...ar);
    if (amax / amin > 3.5) continue;
    const mx = (q[0].cx + q[1].cx + q[2].cx + q[3].cx) / 4, my = (q[0].cy + q[1].cy + q[2].cy + q[3].cy) / 4;
    q.sort((u, v) => Math.atan2(u.cy - my, u.cx - mx) - Math.atan2(v.cy - my, v.cx - mx));
    let sgn = 0, ok = true, A2 = 0;
    for (let i = 0; i < 4; i++) {
      const p0 = q[i], p1 = q[(i + 1) % 4], p2 = q[(i + 2) % 4];
      const cr = (p1.cx - p0.cx) * (p2.cy - p1.cy) - (p1.cy - p0.cy) * (p2.cx - p1.cx);
      if (!sgn) sgn = Math.sign(cr); else if (Math.sign(cr) !== sgn) { ok = false; break; }
      A2 += p0.cx * p1.cy - p1.cx * p0.cy;
    }
    if (!ok) continue;
    const quadA = Math.abs(A2) / 2, meanA = ar.reduce((s, v) => s + v, 0) / 4;
    const side = i => Math.hypot(q[(i + 1) % 4].cx - q[i].cx, q[(i + 1) % 4].cy - q[i].cy);
    const s02 = (side(0) + side(2)) / 2, s13 = (side(1) + side(3)) / 2;
    const sr = Math.min(s02, s13) / Math.max(s02, s13);
    const score = Math.abs(Math.log(quadA / meanA / expQ)) + Math.abs(Math.log(sr / expS)) + 0.5 * Math.log(amax / amin);
    if (score < 1.4) quads.push({ score, q });
  }
  if (!quads.length) return { ok: false, error: 'fiduciais', candidates: cands.length };
  quads.sort((a, b) => a.score - b.score);

  // verificar as melhores hipóteses pela homografia: 4 quadrados pretos com borda branca + marca de orientação
  const order = ['TL', 'TR', 'BR', 'BL'], src = order.map(k => F[k]);
  let best = null;
  for (const cand of quads.slice(0, 6)) {
    const pts = cand.q.map(o => refineCenter(img, (o.cx + 0.5) * f - 0.5, (o.cy + 0.5) * f - 0.5, Math.sqrt(o.area) * f));
    for (let r = 0; r < 4; r++) {
      const dst = [0, 1, 2, 3].map(i => pts[(i + r) % 4]);
      const sTop = Math.hypot(dst[1][0] - dst[0][0], dst[1][1] - dst[0][1]), sLeft = Math.hypot(dst[3][0] - dst[0][0], dst[3][1] - dst[0][1]);
      if (sTop >= sLeft) continue;                       // o lado TL–TR é o mais curto (retrato)
      const H = homography(src, dst); if (!H) continue;
      let fc = 0;
      for (const k of order) {
        const B = mean(vals(img, H, F[k][0], F[k][1], disk(fs * 0.3, 0.35)));
        const W = pct(vals(img, H, F[k][0], F[k][1], annulus(fs * 0.75, fs * 0.92, 0.3)), 0.6);
        fc += (W - B) / Math.max(1, W) / 4;
      }
      const markV = mean(vals(img, H, layout.mark[0], layout.mark[1], disk(layout.markSize * 0.3, 0.25)));
      const whiteV = pct(vals(img, H, layout.mark[0], layout.mark[1], annulus(layout.markSize * 0.9, layout.markSize * 1.3, 0.3)), 0.8);
      const mc = (whiteV - markV) / Math.max(1, whiteV);
      const v = fc + mc - 0.15 * cand.score;
      if (!best || v > best.v) best = { v, fc, mc, H, dst, r };
    }
  }
  if (!best || best.fc < 0.35) return { ok: false, error: 'fiduciais', candidates: cands.length };
  const H = best.H;
  const black = mean(order.flatMap(k => Array.from(vals(img, H, F[k][0], F[k][1], disk(fs * 0.25, 0.4)))));
  return { ok: true, H, black, corners: best.dst, fidContrast: best.fc, orientationContrast: best.mc, orientationOk: best.mc > 0.3, rot: best.r, scale: f, nCand: cands.length };
}

function refineCenter(img, cx, cy, size) {
  const half = Math.ceil(size * 1.1), x0 = Math.max(0, Math.round(cx - half)), x1 = Math.min(img.w - 1, Math.round(cx + half));
  const y0 = Math.max(0, Math.round(cy - half)), y1 = Math.min(img.h - 1, Math.round(cy + half));
  let mn = 255, mx = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const v = img.d[y * img.w + x]; if (v < mn) mn = v; if (v > mx) mx = v; }
  const thr = (mn + mx) / 2, W = x1 - x0 + 1, Hh = y1 - y0 + 1, seen = new Uint8Array(W * Hh);
  let sx = Math.round(cx), sy = Math.round(cy);
  if (img.d[sy * img.w + sx] >= thr) {           // procurar pixel escuro mais perto do centro
    let bd = 1e9;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (img.d[y * img.w + x] < thr) { const q = (x - cx) ** 2 + (y - cy) ** 2; if (q < bd) { bd = q; sx = x; sy = y; } }
  }
  const st = [[sx, sy]]; seen[(sy - y0) * W + (sx - x0)] = 1;
  let n = 0, ax = 0, ay = 0;
  while (st.length) {
    const [x, y] = st.pop(); n++; ax += x; ay += y;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy; if (xx < x0 || xx > x1 || yy < y0 || yy > y1) continue;
      const k = (yy - y0) * W + (xx - x0); if (seen[k]) continue; seen[k] = 1;
      if (img.d[yy * img.w + xx] < thr) st.push([xx, yy]);
    }
  }
  return n > 4 ? [ax / n, ay / n] : [cx, cy];
}

/* ---------- modelo da prova (JSON) ---------- */
function examModel(json) {
  const a = json.answers || {};
  let items = Array.isArray(a.items) && a.items.length ? a.items.map(String) : Object.keys(a.bubbles || {});
  items = items.slice().sort((x, y) => (a.items ? 0 : x.localeCompare(y, 'pt', { numeric: true })));
  const letters = a.letters || ['A', 'B', 'C', 'D', 'E'];
  const pesos = {}, gab = {};
  let total = 0;
  for (const it of items) { const w = json.pesos && json.pesos[it] != null ? +json.pesos[it] : 1; pesos[it] = w; total += w; gab[it] = (json.gabarito || {})[it] || ''; }
  const m = json.matricula || {};
  const fid = json.fiducials ? { TL: json.fiducials.TL.center, TR: json.fiducials.TR.center, BR: json.fiducials.BR.center, BL: json.fiducials.BL.center } : DEFAULT_LAYOUT.fid;
  const layout = {
    page: json.page_mm || DEFAULT_LAYOUT.page, fid,
    fidSize: json.fiducials ? json.fiducials.TL.size : DEFAULT_LAYOUT.fidSize,
    mark: json.orientation_mark ? json.orientation_mark.center : DEFAULT_LAYOUT.mark,
    markSize: json.orientation_mark ? json.orientation_mark.size : DEFAULT_LAYOUT.markSize,
    qrBox: json.qr && json.qr.bbox ? json.qr.bbox : DEFAULT_LAYOUT.qrBox
  };
  const q = (json.qr && json.qr.parametros) || {};
  return {
    id: json.documento || q.id, items, letters, pesos, gabarito: gab, total,
    bubbles: a.bubbles || {}, r: a.bubble_radius || 2.9,
    mat: { cols: m.columns || 0, sep: m.separador_apos_coluna || 0, digits: m.digits || [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], r: m.bubble_radius || 2.05, bubbles: m.bubbles || {} },
    params: q, layout
  };
}

/* ---------- leitura das bolhas ---------- */
function readGroup(img, H, black, list, r) {
  // list: [{key, x, y}] em mm. 1) ajuste fino por anel  2) suavização pela mediana dos vizinhos  3) medida
  const rr = r - 0.17, inner = ring(rr, 28), outer = ring(rr + 0.55, 28), step = 0.25, R = 1.5;
  for (const b of list) {
    let best = -1e9, bx = 0, by = 0;
    for (let dy = -R; dy <= R + 1e-9; dy += step) for (let dx = -R; dx <= R + 1e-9; dx += step) {
      const s = mean(vals(img, H, b.x + dx, b.y + dy, outer)) - mean(vals(img, H, b.x + dx, b.y + dy, inner)) - 2 * (dx * dx + dy * dy);
      if (s > best) { best = s; bx = dx; by = dy; }
    }
    b.ox = bx; b.oy = by;
  }
  for (const b of list) {
    const nb = list.filter(o => Math.hypot(o.x - b.x, o.y - b.y) <= 12.5);
    b.sx = median(nb.map(o => o.ox)); b.sy = median(nb.map(o => o.oy));
  }
  // escurecimento por setor (8 fatias): cada fatia do miolo é comparada com o papel logo ao lado,
  // o que neutraliza sombras e gradientes de luz que cortam a bolha
  const pin = disk(r * 0.62, r > 2.5 ? 0.2 : 0.15), pann = annulus(r * 1.12, r * 1.45, 0.2);
  const sec = p => Math.floor(((Math.atan2(p[1], p[0]) + Math.PI) / (2 * Math.PI)) * 8) % 8;
  const sin = pin.map(sec), san = pann.map(sec);
  for (const b of list) {
    const cx = b.x + b.sx, cy = b.y + b.sy;
    const vi = vals(img, H, cx, cy, pin), va = vals(img, H, cx, cy, pann);
    let acc = 0, n = 0, Wall = 0;
    for (let s = 0; s < 8; s++) {
      const I = [], A = [];
      for (let i = 0; i < vi.length; i++) if (sin[i] === s) I.push(vi[i]);
      for (let i = 0; i < va.length; i++) if (san[i] === s) A.push(va[i]);
      if (!I.length || !A.length) continue;
      const W = pct(A, 0.7), m = mean(I);
      acc += Math.max(0, (W - m) / Math.max(20, W - black)); n++; Wall += W;
    }
    b.white = Wall / Math.max(1, n);
    b.d = n ? acc / n : 0;
  }
  const base = pct(list.map(b => b.d), 0.2);
  for (const b of list) b.d = Math.max(0, b.d - base);
  return list;
}

function decide(dmap, keys) {
  const marked = [], doubt = [];
  const mx = Math.max(...keys.map(k => dmap[k]));
  const dThr = Math.max(TH.DOUBT, mx >= TH.MARK ? 0.38 * mx : 0);
  for (const k of keys) { const v = dmap[k]; if (v >= TH.MARK) marked.push(k); else if (v >= dThr) doubt.push(k); }
  let status, answer;
  if (marked.length === 1 && !doubt.length) { status = 'ok'; answer = marked[0]; }
  else if (!marked.length && !doubt.length) { status = 'branco'; answer = ''; }
  else if (marked.length >= 2) { status = 'multipla'; answer = '*'; }
  else if (marked.length === 1) { status = 'duvida'; answer = marked[0]; }
  else { status = 'duvida'; answer = doubt.length === 1 ? doubt[0] : '*'; }
  return { marked, doubt, status, answer, review: status === 'duvida' || status === 'multipla' };
}

function readSheet(img, loc, exam) {
  const H = loc.H, black = loc.black;
  const ans = [];
  for (const it of exam.items) for (const L of exam.letters) { const p = (exam.bubbles[it] || {})[L]; if (p) ans.push({ key: it + '|' + L, it, L, x: p[0], y: p[1] }); }
  readGroup(img, H, black, ans, exam.r);
  const items = exam.items.map(it => {
    const dm = {}; ans.filter(b => b.it === it).forEach(b => { dm[b.L] = b.d; });
    const keys = exam.letters.filter(L => dm[L] != null);
    return Object.assign({ item: it, d: dm }, decide(dm, keys));
  });
  const mb = [];
  for (let c = 1; c <= exam.mat.cols; c++) for (const g of exam.mat.digits) { const p = exam.mat.bubbles[c + '-' + g]; if (p) mb.push({ c, g: String(g), x: p[0], y: p[1] }); }
  let mat = null;
  if (mb.length) {
    readGroup(img, H, black, mb, exam.mat.r);
    const cols = [];
    for (let c = 1; c <= exam.mat.cols; c++) {
      const dm = {}; mb.filter(b => b.c === c).forEach(b => { dm[b.g] = b.d; });
      const r = decide(dm, Object.keys(dm));
      cols.push({ col: c, d: dm, status: r.status, digit: r.status === 'ok' ? r.answer : (r.status === 'duvida' && r.answer && r.answer !== '*' ? r.answer : '?'), review: r.status !== 'ok' });
    }
    let s = cols.map(c => c.digit).join('');
    if (exam.mat.sep) s = s.slice(0, exam.mat.sep) + '-' + s.slice(exam.mat.sep);
    mat = { cols, value: s, review: cols.some(c => c.review) };
  }
  return { items, matricula: mat, bubbles: { ans, mat: mb } };
}

/* identifica a prova pelo desenho da grade (quando o QR não for lido):
   fração das bolhas da prova que têm o anel impresso no lugar esperado */
function layoutMatch(img, loc, exam) {
  const H = loc.H, r = exam.r, rr = r - 0.17, inner = ring(rr, 20), outer = ring(rr + 0.55, 20);
  const pts = [];
  for (const it of exam.items) for (const L of exam.letters) { const p = (exam.bubbles[it] || {})[L]; if (p) pts.push(p); }
  let present = 0;
  for (const p of pts) {
    let best = -1e9;
    for (let dy = -1; dy <= 1.001; dy += 0.5) for (let dx = -1; dx <= 1.001; dx += 0.5) {
      const o = mean(vals(img, H, p[0] + dx, p[1] + dy, outer)), i = mean(vals(img, H, p[0] + dx, p[1] + dy, inner));
      const s = (o - i) / Math.max(20, o - loc.black); if (s > best) best = s;
    }
    if (best > 0.22) present++;
  }
  return { id: exam.id, n: pts.length, frac: pts.length ? present / pts.length : 0 };
}
function guessExam(img, loc, exams) {
  const res = exams.map(e => Object.assign(layoutMatch(img, loc, e), { exam: e })).filter(r => r.frac >= 0.85);
  if (!res.length) return [];
  const nMax = Math.max(...res.map(r => r.n));
  return res.filter(r => r.n === nMax).map(r => r.exam);   // a grade com mais bolhas presentes; empate = mesmo desenho
}

function grade(answers, exam) {
  let pts = 0, ac = 0;
  const per = {};
  for (const it of exam.items) {
    const g = exam.gabarito[it];                       // '#' = questão anulada: vale para todos
    const ok = g === '#' || (!!answers[it] && answers[it] === g);
    per[it] = ok; if (ok) { ac++; pts += exam.pesos[it]; }
  }
  return { acertos: ac, n: exam.items.length, pontos: Math.round(pts * 100) / 100, total: Math.round(exam.total * 100) / 100, per };
}

/* ---------- recortes retificados ---------- */
function warp(img, H, x0, y0, x1, y1, ppm) {
  const W = Math.round((x1 - x0) * ppm), Hh = Math.round((y1 - y0) * ppm), out = new Uint8Array(W * Hh);
  for (let j = 0; j < Hh; j++) {
    const y = y0 + (j + 0.5) / ppm;
    for (let i = 0; i < W; i++) { const [u, v] = applyH(H, x0 + (i + 0.5) / ppm, y); out[j * W + i] = sample(img, u, v); }
  }
  return { w: W, h: Hh, d: out };
}
function qrCrop(img, loc, layout, ppm) {
  const b = (layout || DEFAULT_LAYOUT).qrBox, m = 3;
  return warp(img, loc.H, b[0] - m, b[1] - m, b[2] + m, b[3] + m, ppm || 10);
}
function scaleH(H, k) { return [H[0] * k, H[1] * k, H[2] * k, H[3] * k, H[4] * k, H[5] * k, H[6], H[7], 1]; }
function translateH(H, dx, dy) {        // H' = T(-dx,-dy)·H : coordenadas de um recorte que começa em (dx,dy)
  return [H[0] - dx * H[6], H[1] - dx * H[7], H[2] - dx, H[3] - dy * H[6], H[4] - dy * H[7], H[5] - dy, H[6], H[7], 1];
}
function sharpen(g, amount) {           // máscara de nitidez 3x3
  const { w, h, d } = g, o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { o[i] = d[i]; continue; }
    const blur = (d[i - w - 1] + 2 * d[i - w] + d[i - w + 1] + 2 * d[i - 1] + 4 * d[i] + 2 * d[i + 1] + d[i + w - 1] + 2 * d[i + w] + d[i + w + 1]) / 16;
    const v = d[i] + amount * (d[i] - blur); o[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return { w, h, d: o };
}
function qrRegion(loc, layout, margin) { // retângulo (px) que contém o QR na imagem
  const b = (layout || DEFAULT_LAYOUT).qrBox, m = margin == null ? 4 : margin;
  const c = [[b[0] - m, b[1] - m], [b[2] + m, b[1] - m], [b[2] + m, b[3] + m], [b[0] - m, b[3] + m]].map(p => applyH(loc.H, p[0], p[1]));
  const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
  return { x: Math.floor(Math.min(...xs)), y: Math.floor(Math.min(...ys)), x1: Math.ceil(Math.max(...xs)), y1: Math.ceil(Math.max(...ys)) };
}
function parseQR(text) {
  try {
    const u = new URL(text), p = {};
    u.searchParams.forEach((v, k) => { p[k] = v; });
    return p.id ? p : null;
  } catch (e) { return null; }
}

root.OMR = { DEFAULT_LAYOUT, TH, grayFromRGBA, locate, examModel, readSheet, decide, grade, layoutMatch, guessExam, warp, qrCrop, qrRegion, scaleH, translateH, sharpen, parseQR, applyH };
})(typeof window !== 'undefined' ? window : globalThis);
