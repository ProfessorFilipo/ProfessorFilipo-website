/**
 * corretor.js — corretor de grades (/gabaritos/corretor/).
 * Login do professor (com Cloudflare Turnstile), provas vindas da API (/gabaritos/...),
 * leitura das folhas no próprio aparelho (omr-core.js) e notas guardadas só neste navegador.
 * Ver docs/corretor-grades-especificacao-tecnica.md.
 */
{
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => (Math.round(n * 100) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const pad = it => /^\d$/.test(it) ? '0' + it : it;
const tick = () => new Promise(r => setTimeout(r, 0));

/* ---------- ambiente ---------- */
const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const API = LOCAL ? 'http://localhost:8080' : API_BASE_URL;                   // API_BASE_URL vem de /js/api.js
const SITEKEY = LOCAL ? '1x00000000000000000000AA' : '0x4AAAAAAD-q8VKxCHMmIDHR'; // chave de teste do Turnstile em localhost
const FUSO = 'America/Sao_Paulo';

/* ---------- armazenamento ---------- */
let storeOk = true;
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { storeOk = false; return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { storeOk = false; $('#store-warn').hidden = false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { } }
};
let exams = LS.get('cg.provas', {});           // cópia local das provas do servidor: id -> {json, gab, liberacao_em}
let auth = LS.get('cg.auth', null);            // {token, exp, usuario}
let results = LS.get('cg.results', []);
let settings = LS.get('cg.settings', { group: '', lastExam: '', forced: '' });
try { localStorage.setItem('cg.test', '1'); localStorage.removeItem('cg.test'); } catch (e) { storeOk = false; }
$('#store-warn').hidden = storeOk;
const saveExams = () => LS.set('cg.provas', exams), saveResults = () => LS.set('cg.results', results), saveSettings = () => LS.set('cg.settings', settings);

const IDB = (() => {
  const mem = new Map(); let p = null;
  const open = () => p || (p = new Promise(res => { try { const r = indexedDB.open('corretor-grades', 1); r.onupgradeneeded = () => r.result.createObjectStore('img'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } }));
  return {
    async put(k, v) { mem.set(k, v); const db = await open(); if (!db) return; try { db.transaction('img', 'readwrite').objectStore('img').put(v, k); } catch (e) { } },
    async get(k) { if (mem.has(k)) return mem.get(k); const db = await open(); if (!db) return null; return new Promise(res => { try { const r = db.transaction('img').objectStore('img').get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); } catch (e) { res(null); } }); },
    async del(k) { mem.delete(k); const db = await open(); if (!db) return; try { db.transaction('img', 'readwrite').objectStore('img').delete(k); } catch (e) { } }
  };
})();


/* ---------- provas ---------- */
const models = {};
function model(id) {
  if (!id || !exams[id]) return null;
  if (!models[id]) { const m = OMR.examModel(exams[id].json); Object.assign(m.gabarito, exams[id].gab || {}); models[id] = m; }
  return models[id];
}
const groupOf = m => m && m.params && m.params.codcred ? [m.params.codcred, m.params.turma, m.params.data].join('|') : (m ? m.id : '');
const groupLabel = g => { const p = g.split('|'); return p.length === 3 ? `${p[0]} · turma ${p[1]} · ${p[2]}` : g; };
const examIds = () => Object.keys(exams).sort();


/* ---------- servidor (API) ---------- */
class ApiErro extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.token) headers.Authorization = 'Bearer ' + auth.token;
  let resp;
  try { resp = await fetch(API + path, { method: opts.method || 'GET', headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined }); }
  catch (e) { throw new ApiErro('Sem conexão com o servidor.', 0); }
  let dados = {};
  try { dados = await resp.json(); } catch (e) { }
  if (resp.status === 401 && path !== '/gabaritos/login') { encerrarLocal('Sua sessão terminou. Entre de novo.'); throw new ApiErro('Sua sessão terminou. Entre de novo.', 401); }
  if (!resp.ok) throw new ApiErro(typeof dados.detail === 'string' ? dados.detail : `O servidor recusou o pedido (erro ${resp.status}).`, resp.status);
  return dados;
}
function guardarProva(p) {
  exams[p.id] = { json: p.config, gab: p.ajustes || {}, liberacao_em: p.liberacao_em || null };
  delete models[p.id]; saveExams();
}
async function sincronizar(avisar) {
  try {
    const d = await api('/gabaritos/provas');
    exams = {}; Object.keys(models).forEach(k => delete models[k]);
    d.provas.forEach(guardarProva); saveExams();
    if (avisar) toast(`Lista atualizada: ${d.provas.length} ${d.provas.length === 1 ? 'prova' : 'provas'} no servidor.`);
  } catch (e) {
    if (e.status !== 401) toast('Sem conexão com o servidor: usando as provas guardadas neste aparelho.');
  }
  if (logado()) show(current);
}

/* ---------- horários (sempre em horário de Brasília) ---------- */
function quando(iso) { return new Date(iso).toLocaleString('pt-BR', { timeZone: FUSO, dateStyle: 'short', timeStyle: 'short' }); }
function paraInput(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
function paraISO(valor) {            // "2026-12-01T21:00" (Brasília) -> "2026-12-01T21:00:00-03:00"
  const [d, t] = valor.split('T'), [Y, M, D] = d.split('-').map(Number), [h, m] = t.split(':').map(Number);
  let off = '-03:00';
  try {
    const nome = new Intl.DateTimeFormat('en-US', { timeZone: FUSO, timeZoneName: 'longOffset' }).formatToParts(new Date(Date.UTC(Y, M - 1, D, h + 3, m))).find(x => x.type === 'timeZoneName').value;
    const x = nome.replace('GMT', ''); off = !x ? '+00:00' : (x.length === 3 ? x + ':00' : x);
  } catch (e) { }
  return `${d}T${t.slice(0, 5)}:00${off}`;
}

/* ---------- leitura de uma foto ---------- */
const work = $('#work');
function grayOf(src, sx, sy, sw, sh, dw, dh) {
  work.width = dw; work.height = dh;
  const c = work.getContext('2d', { willReadFrequently: true });
  c.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  const d = c.getImageData(0, 0, dw, dh);
  return OMR.grayFromRGBA(d.data, dw, dh);
}
function loadImage(blob) {
  return new Promise((res, rej) => { const u = URL.createObjectURL(blob), im = new Image(); im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 0); }; im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('não consegui abrir a imagem')); }; im.src = u; });
}
let zxingP = null;
function loadZXing() {
  if (zxingP) return zxingP;
  zxingP = new Promise(res => { const s = document.createElement('script'); s.src = '/gabaritos/vendor/zxing.min.js'; s.onload = () => res(window.ZXing || null); s.onerror = () => res(null); document.head.appendChild(s); setTimeout(() => res(window.ZXing || null), 9000); });
  return zxingP;
}
function toRGBA(g) { const o = new Uint8ClampedArray(g.w * g.h * 4); for (let i = 0, j = 0; i < g.d.length; i++, j += 4) { o[j] = o[j + 1] = o[j + 2] = g.d[i]; o[j + 3] = 255; } return o; }
async function decodeQR(g) {
  const rgba = toRGBA(g);
  if ('BarcodeDetector' in window) {
    try { const det = new BarcodeDetector({ formats: ['qr_code'] }); const r = await det.detect(new ImageData(rgba, g.w, g.h)); if (r && r[0]) return r[0].rawValue; } catch (e) { }
  }
  if (window.jsQR) { try { const r = window.jsQR(rgba, g.w, g.h, { inversionAttempts: 'dontInvert' }); if (r && r.data) return r.data; } catch (e) { } }
  return null;
}
async function decodeQRZXing(g) {
  const Z = await loadZXing(); if (!Z) return null;
  try {
    const src = new Z.RGBLuminanceSource(new Uint8ClampedArray(g.d), g.w, g.h);
    const hints = new Map(); hints.set(Z.DecodeHintType.TRY_HARDER, true);
    return new Z.QRCodeReader().decode(new Z.BinaryBitmap(new Z.HybridBinarizer(src)), hints).getText();
  } catch (e) { return null; }
}
async function readQR(im, loc, k) {
  const Hf = OMR.scaleH(loc.H, k), nw = im.naturalWidth, nh = im.naturalHeight;
  const r = OMR.qrRegion({ H: Hf }, null, 5);
  const sx = Math.max(0, r.x), sy = Math.max(0, r.y), sw = Math.min(nw, r.x1) - sx, sh = Math.min(nh, r.y1) - sy;
  if (sw < 20 || sh < 20) return null;
  const f = Math.min(1, 1400 / Math.max(sw, sh));
  const g = grayOf(im, sx, sy, sw, sh, Math.round(sw * f), Math.round(sh * f));
  const H2 = OMR.scaleH(OMR.translateH(Hf, sx, sy), f);
  const b = OMR.DEFAULT_LAYOUT.qrBox, crops = [];
  for (const ppm of [10, 8, 12]) { const c = OMR.warp(g, H2, b[0] - 3, b[1] - 3, b[2] + 3, b[3] + 3, ppm); crops.push(c, OMR.sharpen(c, 1.2)); }
  for (const c of crops) { const t = await decodeQR(c); const p = t && OMR.parseQR(t); if (p) return p; }
  for (const c of crops.slice(0, 4)) { const t = await decodeQRZXing(c); const p = t && OMR.parseQR(t); if (p) return p; }
  return null;
}

const RECT_PPM = 4, RECT_H = [RECT_PPM, 0, -0.5, 0, RECT_PPM, -0.5, 0, 0, 1];
async function processFile(file) {
  const im = await loadImage(file);
  const nw = im.naturalWidth, nh = im.naturalHeight, k = Math.min(1, 3200 / Math.max(nw, nh));
  const img = grayOf(im, 0, 0, nw, nh, Math.round(nw * k), Math.round(nh * k));
  const loc = OMR.locate(img);
  if (!loc.ok) throw new Error('não encontrei os 4 quadrados pretos dos cantos. Fotografe a folha inteira, de frente e sem cortar os cantos.');
  const rec = { id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t: Date.now(), file: file.name || 'foto', black: Math.round(loc.black), notes: [] };
  // identificar a prova
  let qr = null; try { qr = await readQR(im, loc, 1 / k); } catch (e) { }
  let exam = null, how = '';
  if (settings.forced && model(settings.forced)) {
    exam = model(settings.forced); how = 'escolhida';
    if (qr && qr.id !== exam.id) rec.notes.push(`O QR indica a prova ${qr.id}, mas a leitura usou ${exam.id}, que está escolhida no menu.`);
  } else if (qr && model(qr.id)) { exam = model(qr.id); how = 'qr'; }
  else if (qr) throw new Error(`a prova ${qr.id} não está no servidor. Envie o JSON dela na aba Provas.`);
  else {
    const c = OMR.guessExam(img, loc, examIds().map(model));
    if (!c.length) throw new Error('não consegui ler o QR nem reconhecer o desenho da grade. Escolha a prova no menu "Prova" e tente de novo.');
    const inGroup = c.filter(m => groupOf(m) === settings.group), pick = inGroup.length ? inGroup : c;
    exam = pick.find(m => m.id === settings.lastExam) || pick[0]; how = 'desenho';
    rec.ambiguous = c.length > 1;
    rec.notes.push(c.length > 1 ? `QR não lido. Mais de uma prova tem este desenho (${c.map(m => m.id).join(', ')}): confira se a prova escolhida é a certa.` : 'QR não lido; prova reconhecida pelo desenho da grade.');
  }
  rec.how = how;
  // imagem endireitada (para conferir e reler)
  const rect = OMR.warp(img, loc.H, 0, 0, 210, 297, RECT_PPM);
  work.width = rect.w; work.height = rect.h;
  const wc = work.getContext('2d'); const idata = wc.createImageData(rect.w, rect.h); idata.data.set(toRGBA(rect)); wc.putImageData(idata, 0, 0);
  const blob = await new Promise(r => work.toBlob(r, 'image/jpeg', 0.85));
  await IDB.put(rec.id, blob);
  applyRead(rec, exam, OMR.readSheet(img, loc, exam));
  if (how === 'qr') { settings.group = groupOf(exam); }
  settings.lastExam = exam.id; saveSettings();
  return rec;
}
function applyRead(rec, exam, res) {
  rec.examId = exam.id; rec.group = groupOf(exam);
  rec.answers = {}; rec.auto = {}; rec.bub = {}; rec.edited = {};
  const r2 = v => Math.round(v * 100) / 100;
  for (const r of res.items) { rec.answers[r.item] = r.answer; rec.auto[r.item] = { s: r.status, a: r.answer, rv: r.review ? 1 : 0 }; }
  for (const b of res.bubbles.ans) { (rec.bub[b.it] = rec.bub[b.it] || {})[b.L] = [r2(b.x + b.sx), r2(b.y + b.sy), r2(b.d)]; }
  rec.mbub = res.bubbles.mat.map(b => [b.c, b.g, r2(b.x + b.sx), r2(b.y + b.sy), r2(b.d)]);
  rec.matricula = res.matricula ? res.matricula.value : '';
  rec.matAuto = rec.matricula;
  rec.matBad = res.matricula ? res.matricula.cols.filter(c => c.review).map(c => c.col) : [];
  rec.confirmed = false;
}
async function reread(rec, examId) {
  const exam = model(examId); if (!exam) return;
  const blob = await IDB.get(rec.id);
  if (!blob) {
    const old = rec.answers || {}; rec.examId = exam.id; rec.group = groupOf(exam); rec.answers = {}; rec.auto = {}; rec.bub = {};
    for (const it of exam.items) rec.answers[it] = old[it] || '';
    toast('A imagem desta folha não está mais guardada aqui. Confira as respostas à mão.'); return;
  }
  const im = await loadImage(blob);
  const g = grayOf(im, 0, 0, im.naturalWidth, im.naturalHeight, im.naturalWidth, im.naturalHeight);
  const mat = rec.matricula, matEdited = rec.matricula !== rec.matAuto;
  applyRead(rec, exam, OMR.readSheet(g, { H: RECT_H, black: rec.black }, exam));
  if (matEdited) rec.matricula = mat;
  rec.ambiguous = false; rec.how = 'escolhida';
  rec.notes = (rec.notes || []).filter(n => !/QR não lido|QR indica/.test(n));
}

/* ---------- estado de cada folha ---------- */
function scoreOf(rec) { const m = model(rec.examId); return m ? OMR.grade(rec.answers || {}, m) : null; }
function pendingItems(rec) { return Object.keys(rec.auto || {}).filter(it => rec.auto[it].rv && !rec.edited[it]); }
function needsReview(rec) { return !rec.examId || !model(rec.examId) || rec.ambiguous || /\?/.test(rec.matricula || '') || !/\d/.test(rec.matricula || '') || pendingItems(rec).length > 0; }
function situ(rec) { return rec.confirmed ? ['Conferida', 'done'] : needsReview(rec) ? ['A conferir', 'warn'] : ['Lida', 'ok']; }
function dupSet(group) {
  const c = {}; results.filter(r => r.group === group).forEach(r => { if (r.matricula) c[r.matricula] = (c[r.matricula] || 0) + 1; });
  return new Set(Object.keys(c).filter(k => c[k] > 1));
}

/* ---------- navegação ---------- */
const views = ['corrigir', 'resultados', 'provas'];
let current = 'corrigir', reviewing = null, reviewFrom = 'corrigir', session = [], errors = [];
function logado() { return !!(auth && auth.token && Date.parse(auth.exp) > Date.now()); }
function show(v) {
  if (!logado()) { mostrarLogin(); return; }
  $('#v-login').hidden = true; $('#tabs').hidden = false; $('#who').hidden = false; $('#who-nome').textContent = auth.usuario;
  current = v;
  for (const n of views) { $('#v-' + n).hidden = n !== v || !!reviewing; $('#t-' + n).setAttribute('aria-selected', n === v); }
  $('#v-review').hidden = !reviewing;
  if (v === 'resultados') renderResults(); if (v === 'provas') renderExams(); if (v === 'corrigir') renderCapture();
}
function route() { const h = location.hash.slice(1); reviewing = null; show(views.includes(h) ? h : 'corrigir'); }
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { reviewing = null; if (location.hash.slice(1) === b.dataset.view) show(b.dataset.view); else location.hash = b.dataset.view; }));
window.addEventListener('hashchange', route);

/* ---------- aba Corrigir ---------- */
function renderCapture() {
  const ids = examIds(), sel = $('#sel-exam');
  sel.innerHTML = '<option value="">Automática, pelo QR da folha</option>' + ids.map(id => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
  if (settings.forced && !exams[settings.forced]) settings.forced = '';
  sel.value = settings.forced || '';
  const h = $('#cap-hint');
  if (!ids.length) h.innerHTML = 'Nenhuma prova no servidor ainda. <a href="#provas">Envie os JSONs das provas</a> antes de corrigir.';
  else if (settings.forced) h.textContent = 'Todas as folhas serão corrigidas com esta prova, sem consultar o QR.';
  else h.textContent = (settings.group ? `Turma atual: ${groupLabel(settings.group)}. ` : '') + `${ids.length} ${ids.length === 1 ? 'prova no servidor' : 'provas no servidor'}.`;
  const list = session.map(id => results.find(r => r.id === id)).filter(Boolean).reverse();
  $('#recent').innerHTML = errors.slice().reverse().map(e => `<li class="sheet err"><b>${esc(e.file)}</b><small>${esc(e.msg)}</small></li>`).join('') +
    list.map(r => { const s = scoreOf(r), st = situ(r); return `<li><button class="sheet" data-open="${esc(r.id)}"><b>${esc(r.matricula || 'sem matrícula')}</b><small>${esc(r.examId || 'prova não definida')} · <span class="chip ${st[1]}">${st[0]}</span></small><span class="n">${s ? fmt(s.pontos) : '–'}</span></button></li>`; }).join('');
  $('#recent-empty').hidden = !!(list.length || errors.length);
  updatePend();
}
$('#sel-exam').addEventListener('change', e => { settings.forced = e.target.value; saveSettings(); renderCapture(); });
$('#recent').addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openReview(b.dataset.open, 'corrigir'); });

let queue = [], busy = false, openAfter = false;
function enqueue(files, single) {
  const imgs = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
  if (!imgs.length) return;
  if (!examIds().length) { toast('Ainda não há provas no servidor. Envie os JSONs na aba Provas.'); location.hash = 'provas'; return; }
  queue.push(...imgs); openAfter = single && imgs.length === 1 && !busy; run();
}
async function run() {
  if (busy) return; busy = true;
  let done = 0, total = queue.length, last = null;
  $('#prog').hidden = false;
  while (queue.length) {
    total = Math.max(total, done + queue.length);
    const f = queue.shift();
    $('#prog-txt').textContent = `Lendo ${done + 1} de ${total}: ${f.name || 'foto'}`;
    $('#prog-bar').style.width = (100 * done / total) + '%';
    await tick();
    try { const rec = await processFile(f); results.push(rec); saveResults(); session.push(rec.id); last = rec; }
    catch (e) { errors.push({ file: f.name || 'foto', msg: 'Não deu para ler: ' + e.message }); }
    done++; renderCapture();
  }
  $('#prog-bar').style.width = '100%';
  $('#prog-txt').textContent = `${done} ${done === 1 ? 'folha lida' : 'folhas lidas'}.`;
  busy = false;
  setTimeout(() => { if (!busy) $('#prog').hidden = true; }, 2500);
  if (openAfter && last) openReview(last.id, 'corrigir');
  openAfter = false;
}
$('#in-cam').addEventListener('change', e => { enqueue(e.target.files, true); e.target.value = ''; });
$('#in-files').addEventListener('change', e => { enqueue(e.target.files, false); e.target.value = ''; });
document.addEventListener('dragover', e => { e.preventDefault(); });
document.addEventListener('drop', e => {
  e.preventDefault(); const fs = [...(e.dataTransfer && e.dataTransfer.files || [])];
  if (!logado()) return;
  const js = fs.filter(f => /\.json$/i.test(f.name)); if (js.length) enviarArquivos(js);
  const im = fs.filter(f => !/\.json$/i.test(f.name)); if (im.length) { reviewing = null; if (current !== 'corrigir') location.hash = 'corrigir'; enqueue(im, false); }
});

/* ---------- conferência ---------- */
let rvRO = null;
function openReview(id, from) {
  reviewing = results.find(r => r.id === id); if (!reviewing) return;
  reviewFrom = from || current; show(current); renderReview(); window.scrollTo(0, 0);
}
function closeReview() { reviewing = null; show(reviewFrom); }
function renderReview() {
  const r = reviewing, m = model(r.examId), s = scoreOf(r), st = situ(r);
  $('#rv-title').textContent = r.matricula || 'Folha sem matrícula';
  $('#rv-meta').textContent = `${r.file} · lida em ${new Date(r.t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`;
  $('#rv-nota').textContent = s ? fmt(s.pontos) : '–';
  $('#rv-total').textContent = s ? `de ${fmt(s.total)} pontos` : 'prova não definida';
  $('#rv-acertos').textContent = s ? `${s.acertos} de ${s.n} itens certos` : '';
  const chip = $('#rv-chip'); chip.className = 'chip ' + st[1]; chip.textContent = st[0];
  // matrícula
  const fm = $('#f-mat'), mi = $('#rv-mat');
  if (document.activeElement !== mi) mi.value = r.matricula || '';
  const dups = dupSet(r.group), mbad = /\?/.test(r.matricula || '') || !/\d/.test(r.matricula || '');
  fm.classList.toggle('warn', mbad || dups.has(r.matricula));
  $('#rv-mat-msg').textContent = mbad ? `Não consegui ler ${(r.matricula.match(/\?/g) || []).length || 'a'} ${((r.matricula.match(/\?/g) || []).length > 1) ? 'dígitos (?)' : 'dígito (?)'}: digite a matrícula.` : dups.has(r.matricula) ? 'Esta matrícula aparece em mais de uma folha desta turma.' : (r.matricula !== r.matAuto ? 'Editada à mão.' : 'Lida das bolhas.');
  // prova
  const se = $('#rv-exam');
  se.innerHTML = (m ? '' : '<option value="">Escolha a prova…</option>') + examIds().map(id => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
  se.value = m ? r.examId : '';
  $('#f-exam').classList.toggle('warn', !m || !!r.ambiguous);
  $('#rv-exam-msg').textContent = [...(r.notes || []), r.how === 'qr' ? 'Identificada pelo QR.' : ''].filter(Boolean).join(' ');
  // itens
  const pend = new Set(pendingItems(r));
  const whyTxt = { multipla: 'Duas ou mais bolhas marcadas: conta como incorreta.', duvida: 'Marca fraca ou incompleta: confira.', branco: '' };
  $('#rv-items').innerHTML = m ? m.items.map(it => {
    const a = r.answers[it] || '', g = m.gabarito[it], ok = g === '#' || (a && a === g);
    const auto = r.auto[it] || {}, isPend = pend.has(it);
    const opts = m.letters.map(L => `<button class="opt${a === L ? ' sel ' + (L === g || g === '#' ? 'right' : 'wrong') : ''}${L === g ? ' gab' : ''}" data-it="${esc(it)}" data-l="${esc(L)}" aria-pressed="${a === L}" aria-label="Item ${esc(it)}, alternativa ${esc(L)}">${esc(L)}</button>`).join('');
    const why = g === '#' ? 'Questão anulada: vale para todos.' : r.edited[it] ? 'Resposta editada à mão.' : (a === '*' ? whyTxt.multipla : (isPend ? whyTxt[auto.s] || 'Confira.' : (a ? '' : 'Em branco.')));
    return `<li class="item${isPend ? ' review' : ''}"><span class="num">${esc(pad(it))}</span><div class="opts">${opts}</div><span class="mk ${ok ? 'right' : 'wrong'}" aria-label="${ok ? 'certa' : 'errada'}">${ok ? '✓' : '✗'}</span>${why ? `<span class="why">${esc(why)}</span>` : ''}</li>`;
  }).join('') : '<li class="empty">Escolha a prova acima para ler as respostas.</li>';
  $('#rv-next').hidden = reviewFrom !== 'corrigir';
  drawSheet();
}
async function drawSheet() {
  const r = reviewing, cv = $('#rv-canvas'), m = model(r && r.examId);
  if (!r) return;
  const X0 = 8, Y0 = 40, X1 = 202, Y1 = 252;
  const cssW = cv.clientWidth || 600, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssW * dpr * (Y1 - Y0) / (X1 - X0));
  const c = cv.getContext('2d'), s = cv.width / (X1 - X0), P = (x, y) => [(x - X0) * s, (y - Y0) * s];
  c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
  const blob = await IDB.get(r.id);
  if (reviewing !== r) return;
  if (blob) { try { const im = await loadImage(blob); c.drawImage(im, X0 * RECT_PPM, Y0 * RECT_PPM, (X1 - X0) * RECT_PPM, (Y1 - Y0) * RECT_PPM, 0, 0, cv.width, cv.height); } catch (e) { } }
  const OK = '#2b9a52', BAD = '#d23b30', TEAL = '#1d7a70', WARN = '#e09a00';
  if (!m) return;
  const pend = new Set(pendingItems(r));
  c.lineWidth = Math.max(2, s * 0.45);
  for (const it of m.items) {
    const a = r.answers[it], g = m.gabarito[it], bb = r.bub[it] || {};
    for (const L of m.letters) {
      const p = bb[L] || (m.bubbles[it] && m.bubbles[it][L]); if (!p) continue;
      const [x, y] = P(p[0], p[1]), rad = m.r * s;
      if (a === L) { c.fillStyle = (L === g || g === '#' ? OK : BAD) + '88'; c.beginPath(); c.arc(x, y, rad * 1.05, 0, 7); c.fill(); }
      if (L === g && a !== L) { c.strokeStyle = TEAL; c.setLineDash([s * 1.2, s * 0.8]); c.beginPath(); c.arc(x, y, rad * 1.25, 0, 7); c.stroke(); c.setLineDash([]); }
    }
    if (pend.has(it)) {
      const ps = m.letters.map(L => bb[L] || (m.bubbles[it] || {})[L]).filter(Boolean);
      const xs = ps.map(p => p[0]), y = ps[0][1];
      const [ax, ay] = P(Math.min(...xs) - m.r * 1.7, y - m.r * 1.7), [bx, by] = P(Math.max(...xs) + m.r * 1.7, y + m.r * 1.7);
      c.strokeStyle = WARN; c.lineWidth = Math.max(2, s * 0.5); c.strokeRect(ax, ay, bx - ax, by - ay); c.lineWidth = Math.max(2, s * 0.45);
    }
  }
  const digits = (r.matricula || '').replace('-', '');
  for (const b of r.mbub || []) {
    const [cI, g, x, y] = b, [px, py] = P(x, y), want = digits[cI - 1];
    if (want === g) { c.fillStyle = TEAL + '88'; c.beginPath(); c.arc(px, py, 2.2 * s, 0, 7); c.fill(); }
  }
  for (const cI of (r.matBad || [])) {
    const col0 = (r.mbub || []).filter(b => b[0] === cI); if (!col0.length) continue;
    const ys = col0.map(b => b[3]), x = col0[0][2];
    const [ax, ay] = P(x - 2.8, Math.min(...ys) - 2.8), [bx, by] = P(x + 2.8, Math.max(...ys) + 2.8);
    if (/\?/.test(r.matricula || '')) { c.strokeStyle = WARN; c.strokeRect(ax, ay, bx - ax, by - ay); }
  }
}
window.addEventListener('resize', () => { if (reviewing) drawSheet(); });
$('#rv-items').addEventListener('click', e => {
  const b = e.target.closest('.opt'); if (!b || !reviewing) return;
  const it = b.dataset.it, L = b.dataset.l;
  reviewing.answers[it] = reviewing.answers[it] === L ? '' : L;
  reviewing.edited[it] = 1; saveResults(); renderReview();
});
$('#rv-mat').addEventListener('input', e => {
  const mm = model(reviewing.examId), cols = mm && mm.mat.cols || 9, sep = mm ? mm.mat.sep : 8;
  let v = e.target.value.replace(/[^\d?]/g, '').slice(0, cols);
  if (sep && v.length > sep) v = v.slice(0, sep) + '-' + v.slice(sep);
  reviewing.matricula = v; saveResults();
  const pos = e.target.selectionStart; e.target.value = v; try { e.target.setSelectionRange(pos, pos); } catch (x) { }
  renderReview();
});
$('#rv-exam').addEventListener('change', async e => {
  if (!e.target.value) return; await reread(reviewing, e.target.value); settings.lastExam = e.target.value; saveSettings(); saveResults(); renderReview();
});
$('#rv-back').addEventListener('click', closeReview);
$('#rv-ok').addEventListener('click', () => { if (!confirmCurrent()) return; closeReview(); });
$('#rv-next').addEventListener('click', () => { if (!confirmCurrent()) return; closeReview(); $('#in-cam').click(); });
function confirmCurrent() {
  const r = reviewing;
  if (!model(r.examId)) { toast('Escolha a prova antes de confirmar.'); return false; }
  const cols = model(r.examId).mat.cols || 9, dig = (r.matricula || '').replace(/-/g, '');
  if (!new RegExp('^\\d{' + cols + '}$').test(dig)) { toast(`Confira a matrícula: ela precisa ter ${cols} dígitos.`); $('#rv-mat').focus(); return false; }
  r.confirmed = true; r.ambiguous = false; for (const it of pendingItems(r)) r.edited[it] = 1; saveResults(); toast('Folha conferida.'); return true;
}
$('#rv-del').addEventListener('click', async () => {
  if (!await ask('Excluir esta folha dos resultados?')) return;
  const r = reviewing; results = results.filter(x => x !== r); session = session.filter(x => x !== r.id); IDB.del(r.id); saveResults(); closeReview();
});

/* ---------- resultados ---------- */
function groups() {
  const g = {}; results.forEach(r => { const k = r.group || '(sem prova)'; (g[k] = g[k] || []).push(r); });
  return g;
}
let resGroup = '';
function renderResults() {
  const g = groups(), keys = Object.keys(g).sort((a, b) => Math.max(...g[b].map(r => r.t)) - Math.max(...g[a].map(r => r.t)));
  if (!keys.includes(resGroup)) resGroup = keys.includes(settings.group) ? settings.group : (keys[0] || '');
  $('#res-group').innerHTML = keys.map(k => `<option value="${esc(k)}">${esc(groupLabel(k))} (${g[k].length})</option>`).join('');
  $('#res-group').value = resGroup;
  const list = (g[resGroup] || []).slice().sort((a, b) => (a.matricula || '').localeCompare(b.matricula || ''));
  const dups = dupSet(resGroup);
  $('#res-empty').hidden = list.length > 0; $('#res-actions').hidden = !list.length; $('.res').hidden = !list.length; $('#res-group').parentElement.hidden = !keys.length;
  const sc = list.map(scoreOf).filter(Boolean), media = sc.length ? sc.reduce((s, x) => s + x.pontos, 0) / sc.length : 0;
  const nPend = list.filter(r => !r.confirmed && needsReview(r)).length;
  $('#res-stats').innerHTML = list.length ? [[list.length, list.length === 1 ? 'folha' : 'folhas'], [fmt(media), 'média da turma'], [list.filter(r => r.confirmed).length, 'conferidas'], [nPend, 'a conferir'], [dups.size, 'matrículas repetidas']]
    .map(([v, l]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('') : '';
  $('#res-body').innerHTML = list.map(r => {
    const s = scoreOf(r), st = situ(r);
    return `<tr data-open="${esc(r.id)}" tabindex="0"><td data-l="Matrícula"><span class="mat">${esc(r.matricula || '—')}</span>${dups.has(r.matricula) ? '<span class="dup">repetida</span>' : ''}</td><td data-l="Prova">${esc(r.examId || '—')}</td><td class="num" data-l="Acertos">${s ? `${s.acertos}/${s.n}` : '–'}</td><td class="num" data-l="Nota"><b>${s ? fmt(s.pontos) : '–'}</b></td><td data-l="Situação"><span class="chip ${st[1]}">${st[0]}</span></td></tr>`;
  }).join('');
  updatePend();
}
$('#res-group').addEventListener('change', e => { resGroup = e.target.value; renderResults(); });
$('#res-body').addEventListener('click', e => { const tr = e.target.closest('[data-open]'); if (tr) openReview(tr.dataset.open, 'resultados'); });
$('#res-body').addEventListener('keydown', e => { if (e.key === 'Enter') { const tr = e.target.closest('[data-open]'); if (tr) openReview(tr.dataset.open, 'resultados'); } });
function updatePend() { const n = results.filter(r => !r.confirmed && needsReview(r)).length, b = $('#pend'); b.hidden = !n; b.textContent = n; }

function tableRows(sepDec) {
  const list = (groups()[resGroup] || []).slice().sort((a, b) => (a.matricula || '').localeCompare(b.matricula || ''));
  const items = []; list.forEach(r => { const m = model(r.examId); (m ? m.items : Object.keys(r.answers || {})).forEach(it => { if (!items.includes(it)) items.push(it); }); });
  const num = v => sepDec ? String(v).replace('.', ',') : String(v);
  const head = ['matricula', 'prova', 'codcred', 'turma', 'data', 'acertos', 'itens', 'nota', 'total', 'situacao', 'identificacao', 'arquivo', ...items.map(it => 'r' + it)];
  const rows = list.map(r => {
    const s = scoreOf(r), p = (r.group || '').split('|');
    return [r.matricula || '', r.examId || '', p[0] || '', p[1] || '', p[2] || '', s ? s.acertos : '', s ? s.n : '', s ? num(s.pontos) : '', s ? num(s.total) : '', situ(r)[0], r.how || '', r.file || '',
      ...items.map(it => { const a = (r.answers || {})[it]; return a == null ? '' : a === '*' ? 'MULT' : a; })];
  });
  return [head, ...rows];
}
function saveFile(name, data, mime) {
  try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: mime })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); }
  catch (e) { toast('Não foi possível baixar aqui. Use "Copiar tabela".'); }
}
$('#res-csv').addEventListener('click', () => {
  const q = v => { const s = String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = '\ufeff' + tableRows(true).map(r => r.map(q).join(';')).join('\r\n') + '\r\n';
  const p = resGroup.split('|'); const name = 'notas_' + (p.length === 3 ? `${p[0]}_t${p[1]}_${p[2].replace(/\//g, '-')}` : resGroup).replace(/[^\w.-]+/g, '_') + '.csv';
  saveFile(name, csv, 'text/csv');
});
$('#res-copy').addEventListener('click', async () => {
  const tsv = tableRows(true).map(r => r.join('\t')).join('\n');
  try { await navigator.clipboard.writeText(tsv); toast('Tabela copiada. Cole numa planilha.'); } catch (e) { toast('O navegador não deixou copiar.'); }
});
$('#res-clear').addEventListener('click', async () => {
  const n = (groups()[resGroup] || []).length;
  if (!await ask(`Excluir as ${n} folhas de ${groupLabel(resGroup)}? Baixe a planilha antes, se ainda não baixou.`)) return;
  results.filter(r => r.group === resGroup || (!r.group && resGroup === '(sem prova)')).forEach(r => IDB.del(r.id));
  results = results.filter(r => !(r.group === resGroup || (!r.group && resGroup === '(sem prova)'))); saveResults(); renderResults();
});

/* ---------- provas (servidor) ---------- */
function situacaoLib(ex) {
  if (!ex.liberacao_em) return ['Gabarito não liberado para os alunos', 'warn'];
  return Date.parse(ex.liberacao_em) <= Date.now()
    ? [`Gabarito liberado para os alunos desde ${quando(ex.liberacao_em)}`, 'ok']
    : [`Gabarito será liberado em ${quando(ex.liberacao_em)}`, 'done'];
}
function renderExams() {
  const ids = examIds(), abertos = new Set([...document.querySelectorAll('#exam-list details[open]')].map(d => d.dataset.id));
  $('#exam-empty').hidden = ids.length > 0;
  $('#exam-list').innerHTML = ids.map(id => {
    const m = model(id), ex = exams[id], n = results.filter(r => r.examId === id).length, st = situacaoLib(ex);
    const lets = m.letters.length ? `${m.letters[0]}–${m.letters[m.letters.length - 1]}` : '';
    const gab = m.items.map(it => `<label>${esc(pad(it))}<select data-ex="${esc(id)}" data-it="${esc(it)}">${m.letters.map(L => `<option${m.gabarito[it] === L ? ' selected' : ''}>${esc(L)}</option>`).join('')}<option value="#"${m.gabarito[it] === '#' ? ' selected' : ''}>Anulada</option></select></label>`).join('');
    return `<li class="exam"><div class="h"><b>${esc(id)}</b><span class="meta">${esc(groupLabel(groupOf(m)))}</span></div>
      <div class="meta">${m.items.length} itens · ${esc(lets)} · ${fmt(m.total)} pontos · ${n} ${n === 1 ? 'folha lida' : 'folhas lidas'} neste aparelho</div>
      <div class="lib"><span class="chip ${st[1]}">${esc(st[0])}</span></div>
      <div class="lib"><label>Liberar em <input type="datetime-local" data-lib="${esc(id)}" value="${esc(ex.liberacao_em ? paraInput(ex.liberacao_em) : '')}"></label>
        <button class="btn small" data-acao="salvar" data-id="${esc(id)}">Salvar horário</button>
        <button class="btn small" data-acao="agora" data-id="${esc(id)}">Liberar agora</button>
        ${ex.liberacao_em ? `<button class="btn small ghost" data-acao="ocultar" data-id="${esc(id)}">Ocultar</button>` : ''}</div>
      <p class="hint" style="margin-top:4px">Horário de Brasília. Os alunos consultam pelo QR da própria folha.</p>
      <details data-id="${esc(id)}"${abertos.has(id) ? ' open' : ''}><summary>Ver ou ajustar o gabarito</summary><div class="gabgrid">${gab}</div><div class="btns" style="margin-top:12px"><button class="btn ghost danger" data-acao="remover" data-id="${esc(id)}">Remover esta prova do servidor</button></div></details></li>`;
  }).join('');
}
const urlProva = id => `/gabaritos/provas/${encodeURIComponent(id)}`;
$('#exam-list').addEventListener('change', async e => {
  const s = e.target.closest('select[data-ex]'); if (!s) return;
  const id = s.dataset.ex, ex = exams[id], orig = (ex.json.gabarito || {})[s.dataset.it];
  const gab = Object.assign({}, ex.gab || {});
  if (s.value === orig) delete gab[s.dataset.it]; else gab[s.dataset.it] = s.value;
  s.disabled = true;
  try {
    guardarProva(await api(urlProva(id), { method: 'PATCH', body: { ajustes: gab } }));
    toast(s.value === '#' ? 'Questão anulada: vale ponto para todos, também no gabarito dos alunos.' : 'Gabarito ajustado. As notas foram recalculadas.');
  } catch (err) { toast(err.message); }
  renderExams(); updatePend();
});
$('#exam-list').addEventListener('click', async e => {
  const b = e.target.closest('button[data-acao]'); if (!b) return;
  const id = b.dataset.id, acao = b.dataset.acao;
  b.disabled = true;
  try {
    if (acao === 'salvar') {
      const v = (document.querySelector(`input[data-lib="${CSS.escape(id)}"]`) || {}).value;
      if (!v) { toast('Escolha a data e a hora antes de salvar.'); return; }
      const iso = paraISO(v);
      if (Date.parse(iso) <= Date.now() && !await ask(`Esse horário já passou: o gabarito de ${id} fica visível para os alunos agora. Confirmar?`, 'Liberar')) return;
      guardarProva(await api(urlProva(id), { method: 'PATCH', body: { liberacao_em: iso } }));
      toast(`Gabarito de ${id}: ${situacaoLib(exams[id])[0].toLowerCase().replace(/^gabarito /, '')}.`);
    } else if (acao === 'agora') {
      if (!await ask(`Liberar agora o gabarito de ${id}? Os alunos passam a ver as respostas pelo QR da folha.`, 'Liberar agora')) return;
      guardarProva(await api(urlProva(id), { method: 'PATCH', body: { liberar_agora: true } }));
      toast('Gabarito liberado para os alunos.');
    } else if (acao === 'ocultar') {
      guardarProva(await api(urlProva(id), { method: 'PATCH', body: { liberacao_em: null } }));
      toast('Gabarito oculto: os alunos não veem mais as respostas.');
    } else if (acao === 'remover') {
      if (!await ask(`Remover a prova ${id} do servidor? Os alunos deixam de ver o gabarito, e as folhas já lidas ficam sem nota até você enviar o JSON de novo.`, 'Remover')) return;
      await api(urlProva(id), { method: 'DELETE' });
      delete exams[id]; delete models[id]; saveExams(); toast(`Prova ${id} removida do servidor.`);
    }
  } catch (err) { toast(err.message); }
  finally { b.disabled = false; }
  renderExams(); renderCapture();
});
async function enviarArquivos(files) {
  const ok = [], bad = [];
  for (const f of files) {
    let j;
    try { j = JSON.parse(await f.text()); } catch (e) { bad.push(`${f.name}: não é um JSON válido`); continue; }
    if (j && j.cg_backup) { restaurarCopia(j); ok.push('cópia das notas'); continue; }
    if (!j || typeof j.documento !== 'string') { bad.push(`${f.name}: falta o campo "documento"`); continue; }
    try { guardarProva(await api(urlProva(j.documento), { method: 'PUT', body: j })); ok.push(j.documento); }
    catch (err) { bad.push(`${f.name}: ${err.message}`); if (err.status === 401 || err.status === 0) break; }
  }
  renderExams(); renderCapture();
  toast([ok.length ? `Enviado: ${ok.join(', ')}.` : '', bad.length ? `Não enviado: ${bad.join('; ')}` : ''].filter(Boolean).join(' '));
}
$('#in-json').addEventListener('change', e => { enviarArquivos([...e.target.files]); e.target.value = ''; });
$('#bt-sync').addEventListener('click', () => sincronizar(true));
$('#bk-save').addEventListener('click', () => {
  const d = new Date(), name = `corretor_notas_${d.toISOString().slice(0, 10)}.json`;
  saveFile(name, JSON.stringify({ cg_backup: 2, saved: d.toISOString(), results, settings }), 'application/json');
});
function restaurarCopia(j) {
  const have = new Set(results.map(r => r.id)); (j.results || []).forEach(r => { if (!have.has(r.id)) results.push(r); });
  saveResults();
}
$('#in-bk').addEventListener('change', e => { enviarArquivos([...e.target.files]); e.target.value = ''; });

/* ---------- login ---------- */
let tsLogin = null, tsEsperando = false, tokenLogin = '';
function mostrarLogin(msg) {
  reviewing = null;
  for (const n of [...views, 'review']) $('#v-' + n).hidden = true;
  $('#tabs').hidden = true; $('#who').hidden = true; $('#v-login').hidden = false;
  $('#l-msg').textContent = msg || '';
  captchaLogin(0);
}
function captchaLogin(n) {
  tokenLogin = ''; $('#l-entrar').disabled = true;
  if (tsLogin !== null) { try { window.turnstile.reset(tsLogin); } catch (e) { } return; }
  if (!window.turnstile) {
    if (n === 0 && tsEsperando) return;
    tsEsperando = true;
    if (n > 150) { tsEsperando = false; $('#l-msg').textContent = 'Não foi possível carregar a verificação de segurança. Confira a internet e recarregue a página.'; return; }
    setTimeout(() => captchaLogin(n + 1), 100); return;
  }
  tsEsperando = false;
  tsLogin = window.turnstile.render('#ts-login', {
    sitekey: SITEKEY, action: 'gabaritos-login', language: 'pt-br',
    callback: t => { tokenLogin = t; $('#l-entrar').disabled = false; },
    'expired-callback': () => { tokenLogin = ''; $('#l-entrar').disabled = true; window.turnstile.reset(tsLogin); },
    'error-callback': () => { tokenLogin = ''; $('#l-entrar').disabled = true; $('#l-msg').textContent = 'A verificação de segurança falhou. Recarregue a página.'; }
  });
}
$('#f-login').addEventListener('submit', async e => {
  e.preventDefault();
  const usuario = $('#l-usuario').value.trim(), senha = $('#l-senha').value;
  if (!usuario || !senha) { $('#l-msg').textContent = 'Preencha o usuário e a senha.'; return; }
  if (!tokenLogin) { $('#l-msg').textContent = 'Espere a verificação de segurança terminar.'; return; }
  const captcha = tokenLogin; tokenLogin = '';
  $('#l-entrar').disabled = true; $('#l-msg').textContent = 'Entrando…';
  try {
    const d = await api('/gabaritos/login', { method: 'POST', body: { usuario, senha, captcha } });
    auth = { token: d.token, exp: d.expira_em, usuario: d.usuario }; LS.set('cg.auth', auth);
    $('#l-senha').value = ''; $('#l-msg').textContent = '';
    const h = location.hash.slice(1); show(views.includes(h) ? h : 'corrigir');
    await sincronizar(false);
  } catch (err) {
    $('#l-msg').textContent = err.status === 429 ? 'Muitas tentativas seguidas. Espere um minuto e tente de novo.' : err.message;
    captchaLogin(0);
  }
});
function encerrarLocal(msg) {
  auth = null; LS.del('cg.auth');
  exams = {}; LS.del('cg.provas'); Object.keys(models).forEach(k => delete models[k]);
  settings.forced = ''; saveSettings();
  mostrarLogin(msg);
}
$('#sair').addEventListener('click', async () => {
  try { await api('/gabaritos/logout', { method: 'POST' }); } catch (e) { }
  encerrarLocal('Você saiu. Os gabaritos foram apagados deste aparelho; as notas lidas continuam aqui.');
});

/* ---------- utilidades de tela ---------- */
let toastT = null;
function toast(msg) { if (!msg) return; const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 4200); }
function ask(msg, sim) {
  return new Promise(res => {
    const m = $('#modal'); $('#modal-msg').textContent = msg; $('#modal-yes').textContent = sim || 'Excluir'; m.hidden = false; $('#modal-no').focus();
    const done = v => { m.hidden = true; $('#modal-yes').onclick = $('#modal-no').onclick = null; res(v); };
    $('#modal-yes').onclick = () => done(true); $('#modal-no').onclick = () => done(false);
    m.onkeydown = e => { if (e.key === 'Escape') done(false); };
  });
}
if (LOCAL) window.__cg = { results: () => results, exams: () => exams, settings: () => settings };   // só para testes locais
if (logado()) { route(); sincronizar(false); } else mostrarLogin();
}
