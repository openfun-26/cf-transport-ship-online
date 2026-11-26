/* 入口：大厅 UI / 设置持久化 / 连接与重连
 * v1.3.0 · B2 生命周期 / B3 氛围权威 / B5 灵敏度 / B12 兜底 / B13 动态入口
 *   - atmo 由 #atmoSelect.dataset.v 随 /api/join 上传，welcome.atmo 交给 Game（对局内锁定）；
 *   - 房主对局内可切换氛围（动态注入 .gbtn），全服广播由 server.js 完成；
 *   - sens/sens2 运行时设为 3.00~20.00（默认 6.00，步进 0.05，两位小数），分段独立 + 高级模式；
 *   - 训练场/武器库入口用 createElement + .gbtn + icon() 动态注入（template 归美术不可改）。
 */
import * as THREE from 'three';
import { Net, safeStorage as LS } from './net.js';
import { Game } from './game.js';
import { icon } from './icons.js';
import { buildViewModel } from './weapons.js';
import {
  GUN_SPECS, ARMORY_IDS, TRAINING_GUNS, RANGE_MARKS, OPTICS_LIST, CANVAS_W, CANVAS_H,
  createTrainingState, enterTraining, exitTraining, switchWeapon, switchOptic,
  tickTraining, fireTraining, getTrainingStats, specFields,
} from './training.js';

const isMobile = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
const $ = (id) => document.getElementById(id);

function genUuid() {
  try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) { }
  return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
const clampSens = (v) => {
  const n = parseFloat(v);
  return Math.max(3, Math.min(20, Math.round((isFinite(n) ? n : 6) / 0.05) * 0.05));
};
const DEFAULT_SENS = {
  hip: 6, ads1x: 6, ads35: 5, sniper: 4, touch: 6, deadzone: 0.12,
  preset: 'realistic',
  adv: { on: false, h: 6, v: 6, curve: 'linear', invertY: false },
};
/* P1-15：所有本地存储走 net.js 的安全封装，隐私模式 / 配额耗尽时读回退默认值、
 * 写返回 false 且不抛错，绝不中断整页初始化，也不会被 net.connect 的 catch 误报成「连接失败」。 */
let storageWarn = false;
function loadSens() {
  let p = null;
  try { p = JSON.parse(LS.get('cf_sens_v13', 'null') || 'null'); } catch (e) { p = null; }
  if (!p || typeof p !== 'object') {
    const legacy = clampSens(LS.get('cf_sens', '6') || '6');
    p = JSON.parse(JSON.stringify(DEFAULT_SENS));
    p.hip = legacy; p.adv.h = legacy; p.adv.v = legacy;
  }
  for (const k of ['hip', 'ads1x', 'ads35', 'sniper', 'touch']) p[k] = clampSens(p[k]);
  p.deadzone = Math.max(0, Math.min(0.4, +p.deadzone || 0.12));
  p.adv = Object.assign({}, DEFAULT_SENS.adv, p.adv || {});
  p.adv.h = clampSens(p.adv.h); p.adv.v = clampSens(p.adv.v);
  p.preset = p.preset === 'smooth' ? 'smooth' : 'realistic';
  return p;
}
function saveSens() { if (!LS.set('cf_sens_v13', JSON.stringify(S.sensProfiles))) storageWarn = true; }

const S = {
  uuid: LS.get('cf_uuid', '') || genUuid(),
  name: LS.get('cf_name', '') || '战士' + Math.floor(Math.random() * 1000),
  team: LS.get('cf_team', '') || 'BL',
  room: LS.get('cf_room', '') || 'default',
  quality: LS.get('cf_quality', '') || 'auto',
  sensitivity: 6,
  sensProfiles: null,
  fov: parseInt(LS.get('cf_fov', '78'), 10),
  volume: parseFloat(LS.get('cf_vol', '0.8')),
};
S.sensProfiles = loadSens();
S.sensitivity = S.sensProfiles.hip;
if (!LS.set('cf_uuid', S.uuid)) storageWarn = true;
function saveSettings() {
  const ok = LS.set('cf_name', S.name) && LS.set('cf_team', S.team) &&
    LS.set('cf_room', S.room) && LS.set('cf_quality', S.quality) &&
    LS.set('cf_sens', S.sensitivity) && LS.set('cf_fov', S.fov) && LS.set('cf_vol', S.volume);
  if (!ok) storageWarn = true;
  saveSens();
}

// ---------- 重连会话（服务器保留断线玩家状态 60 秒） ----------
let session = null;
try { session = JSON.parse(LS.get('cf_session', 'null') || 'null'); } catch (e) { }
/* 返回是否成功写入。失败只置 storageWarn，由调用方提示「存会话失败」，不抛错、不影响连接成功。 */
function saveSession(w) {
  session = { pid: w.id, token: w.token || (session && session.token) || '', room: w.room, roomName: w.serverName || '', name: S.name, team: S.team, at: Date.now() };
  const ok = LS.set('cf_session', JSON.stringify(session));
  if (!ok) storageWarn = true;
  return ok;
}
function clearSession() { session = null; LS.remove('cf_session'); }
function sessionFresh() { return session && session.token && (Date.now() - session.at < 55000); }
function localStats() {
  try { return JSON.parse(LS.get('cf_stats', '{"k":0,"d":0}') || '{"k":0,"d":0}'); } catch (e) { return { k: 0, d: 0 }; }
}

// ---------- 大厅 ----------
let game = null;
let net = null;
let atmoSwitchBtn = null; // 房主对局内切换氛围按钮（动态注入）
/* P1-14：大厅 2s 轮询必须有句柄，进对局 clearInterval，回大厅重启 */
let serverPollTimer = 0;
function startServerPoll() { if (!serverPollTimer) serverPollTimer = setInterval(refreshServers, 2000); }
function stopServerPoll() { if (serverPollTimer) { clearInterval(serverPollTimer); serverPollTimer = 0; } }

const ATMO_LABEL = { day: '白天', dusk: '黄昏', night: '夜晚' };
const ATMO_ICON = { day: 'day', dusk: 'dusk', night: 'night' };
const scQs = () => { const sc = new URLSearchParams(location.search).get('sharecode'); return sc ? '?sharecode=' + encodeURIComponent(sc) : ''; };

// B12 WebGL 不可用兜底（结果缓存：页面生命周期内能力不变，避免每次点开重复探测）
let webglProbe = null;
function webglOK() {
  if (webglProbe !== null) return webglProbe;
  try {
    const c = document.createElement('canvas');
    webglProbe = !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch (e) { webglProbe = false; }
  return webglProbe;
}

// B5 高级灵敏度面板：分段独立 + 水平垂直分离 + 加速度曲线 + 反转 Y + 恢复默认
function mkSlider(label, min, max, step, val, onInput, fmt) {
  const row = document.createElement('div'); row.className = 'sliderRow';
  const lab = document.createElement('label'); lab.textContent = label;
  const inp = document.createElement('input'); inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = val;
  const span = document.createElement('span'); span.textContent = fmt ? fmt(+val) : (+val).toFixed(2);
  inp.oninput = () => { span.textContent = fmt ? fmt(+inp.value) : (+inp.value).toFixed(2); onInput(+inp.value); };
  row.appendChild(lab); row.appendChild(inp); row.appendChild(span);
  return row;
}
function persistSens() {
  saveSens(); saveSettings();
  if (game) { game.settings.sensProfiles = S.sensProfiles; game.settings.sensitivity = S.sensitivity; }
}
function buildSensAdvanced(host) {
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'gbtn ghost';
  toggle.innerHTML = icon('settings', 16) + ' 灵敏度 · 高级设置';
  const panel = document.createElement('div');
  panel.id = 'sensAdvPanel'; panel.className = 'lobbyRow'; panel.style.display = 'none';
  toggle.onclick = () => { panel.style.display = panel.style.display === 'none' ? 'block' : 'none'; };
  const sfmt = (v) => v.toFixed(2);
  const seg = (label, key) => mkSlider(label, 3, 20, 0.05, S.sensProfiles[key], (v) => { S.sensProfiles[key] = clampSens(v); if (key === 'hip') S.sensitivity = S.sensProfiles.hip; persistSens(); }, sfmt);
  panel.appendChild(seg('腰射灵敏度', 'hip'));
  panel.appendChild(seg('1× 开镜灵敏度', 'ads1x'));
  panel.appendChild(seg('3.5× 开镜灵敏度', 'ads35'));
  panel.appendChild(seg('狙击倍率灵敏度', 'sniper'));
  panel.appendChild(seg('触屏视角灵敏度', 'touch'));
  panel.appendChild(mkSlider('摇杆死区', 0, 0.4, 0.01, S.sensProfiles.deadzone, (v) => { S.sensProfiles.deadzone = v; persistSens(); }, sfmt));

  const advRow = document.createElement('div'); advRow.className = 'sliderRow';
  const advLab = document.createElement('label'); advLab.textContent = '高级模式（水平/垂直分离）';
  const advChk = document.createElement('input'); advChk.type = 'checkbox'; advChk.checked = !!S.sensProfiles.adv.on;
  advChk.onchange = () => { S.sensProfiles.adv.on = advChk.checked; persistSens(); };
  advRow.appendChild(advLab); advRow.appendChild(advChk); panel.appendChild(advRow);
  panel.appendChild(mkSlider('水平灵敏度', 3, 20, 0.05, S.sensProfiles.adv.h, (v) => { S.sensProfiles.adv.h = clampSens(v); persistSens(); }, sfmt));
  panel.appendChild(mkSlider('垂直灵敏度', 3, 20, 0.05, S.sensProfiles.adv.v, (v) => { S.sensProfiles.adv.v = clampSens(v); persistSens(); }, sfmt));
  const curveRow = document.createElement('div'); curveRow.className = 'sliderRow';
  const curveLab = document.createElement('label'); curveLab.textContent = '加速度曲线';
  const curveSel = document.createElement('select'); curveSel.className = 'lobbyInput';
  for (const [v, t] of [['linear', '线性'], ['exp', '指数'], ['smooth', '平滑']]) { const o = document.createElement('option'); o.value = v; o.textContent = t; curveSel.appendChild(o); }
  curveSel.value = S.sensProfiles.adv.curve || 'linear';
  curveSel.onchange = () => { S.sensProfiles.adv.curve = curveSel.value; persistSens(); };
  curveRow.appendChild(curveLab); curveRow.appendChild(curveSel); panel.appendChild(curveRow);
  const invRow = document.createElement('div'); invRow.className = 'sliderRow';
  const invLab = document.createElement('label'); invLab.textContent = '反转 Y 轴';
  const invChk = document.createElement('input'); invChk.type = 'checkbox'; invChk.checked = !!S.sensProfiles.adv.invertY;
  invChk.onchange = () => { S.sensProfiles.adv.invertY = invChk.checked; persistSens(); };
  invRow.appendChild(invLab); invRow.appendChild(invChk); panel.appendChild(invRow);

  const reset = document.createElement('button');
  reset.type = 'button'; reset.className = 'gbtn ghost';
  reset.innerHTML = icon('refresh', 16) + ' 恢复默认';
  reset.onclick = () => {
    S.sensProfiles = JSON.parse(JSON.stringify(DEFAULT_SENS));
    S.sensitivity = S.sensProfiles.hip;
    persistSens();
    $('sens').value = S.sensitivity; $('sensVal').textContent = S.sensitivity.toFixed(2);
    $('sens2').value = S.sensitivity; $('sens2Val').textContent = S.sensitivity.toFixed(2);
    panel.style.display = 'none';
  };
  panel.appendChild(reset);
  host.appendChild(toggle); host.appendChild(panel);
}

/* ================================================================
 * D9 第 16 章：训练场 / 武器库（main.js 动态注入 UI，不改 template；.gbtn + icon()）
 *  - 训练场：本地单人、无限弹药、静止靶距离标尺 10/25/50/100m + 移动靶、切四枪/瞄具、
 *    实时命中率 / 平均散布 / 平均后坐数据面板、击杀反馈、随时退出回大厅。逻辑在 training.js。
 *  - 武器库：6 件（4 枪 + 刀 + 雷）3D 拖拽旋转（复用 buildViewModel models，独立 Three 场景，
 *    无 WebGL 时 try/catch 降级）+ 现实参数面板（需求 22.1）+ 瞄具切换。
 *  入口在 initLobby 创建（大厅期不触碰 WebGL），点击才初始化覆盖层。
 * ================================================================ */
let trainingState = null;
let trainingRAF = 0, armoryRAF = 0;
let armory3D = null;
let armoryState = { id: 'ak47', optic: 'reddot' };
const trainShotOut = { hit: false, headshot: false, kill: false, target: null, x: 0, y: 0, spreadPx: 0, recoil: 0, dmg: 0 };
const trainStatsOut = { shots: 0, hits: 0, headshots: 0, damage: 0, accuracy: 0, avgSpread: 0, avgRecoil: 0, weapon: '', optic: '' };
let trainFlash = null;

function cfOverlay(id) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:rgba(6,10,16,0.97);color:#d6e3f2;font:14px system-ui;padding:18px;box-sizing:border-box;overflow:auto;';
    document.body.appendChild(el);
  }
  el.style.display = 'flex';
  return el;
}
function cfClose(id) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
function cfBtn(label, iconName, onClick, variant) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'gbtn ' + (variant || 'ghost');
  b.innerHTML = icon(iconName, 16) + ' ' + label;
  b.onclick = onClick;
  return b;
}
function cfRow() {
  const r = document.createElement('div');
  r.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;';
  return r;
}
function cfHead(text) {
  const h = document.createElement('div');
  h.style.cssText = 'font-size:20px;color:#ffc887;letter-spacing:2px;margin-bottom:10px;';
  h.textContent = text;
  return h;
}

// ---------------- 训练场 ----------------
function openTraining() {
  const el = cfOverlay('trainingOverlay');
  el.innerHTML = '';
  el.appendChild(cfHead('训练场 / 靶场 · 本地单人'));
  const bar = cfRow();
  for (const id of TRAINING_GUNS) {
    bar.appendChild(cfBtn(GUN_SPECS[id].name, 'crosshair', () => { switchWeapon(trainingState, id); drawTrainingLabels(); }));
  }
  const sel = document.createElement('select');
  sel.className = 'lobbyInput';
  for (const o of OPTICS_LIST) {
    const op = document.createElement('option'); op.value = o.id; op.textContent = o.name + ' ' + o.mag; sel.appendChild(op);
  }
  sel.onchange = () => switchOptic(trainingState, sel.value);
  bar.appendChild(sel);
  bar.appendChild(cfBtn('退出训练场 · 回大厅', 'exit', closeTraining, 'danger'));
  el.appendChild(bar);
  const hint = document.createElement('div');
  hint.className = 'fieldHint';
  hint.style.marginBottom = '10px';
  hint.textContent = '无限弹药 · 点击靶子射击 · 静止靶距离标尺 10/25/50/100m · 上方移动靶练提前量 · 实时显示命中率 / 平均散布 / 平均后坐';
  el.appendChild(hint);
  const cv = document.createElement('canvas');
  cv.width = CANVAS_W; cv.height = CANVAS_H;
  cv.style.cssText = 'background:#0d1622;border:1px solid #2a3a52;border-radius:6px;max-width:100%;touch-action:none;cursor:crosshair;';
  el.appendChild(cv);
  const stat = document.createElement('div');
  stat.id = 'trainingStats';
  stat.style.cssText = 'margin-top:10px;font-family:ui-monospace,Menlo,Consolas,monospace;color:#9fc4de;line-height:1.9;';
  el.appendChild(stat);
  const labels = document.createElement('div');
  labels.id = 'trainingLabels';
  labels.style.cssText = 'margin-top:6px;color:#6f8aa6;font-size:12px;';
  el.appendChild(labels);
  const ctx = cv.getContext('2d');
  if (!trainingState) trainingState = createTrainingState();
  enterTraining(trainingState);
  trainFlash = null;
  cv.onpointerdown = (e) => {
    if (!trainingState.active) return;
    const r = cv.getBoundingClientRect();
    const x = (e.clientX - r.left) * (CANVAS_W / (r.width || CANVAS_W));
    const y = (e.clientY - r.top) * (CANVAS_H / (r.height || CANVAS_H));
    fireTraining(trainingState, x, y, trainShotOut);
    if (trainShotOut.hit) {
      trainFlash = { x: trainShotOut.x, y: trainShotOut.y, hs: trainShotOut.headshot, kill: trainShotOut.kill, dmg: trainShotOut.dmg, t: performance.now() };
    }
    drawTraining(ctx);
  };
  drawTrainingLabels();
  cancelAnimationFrame(trainingRAF);
  let last = performance.now();
  const tick = () => {
    if (!trainingState || !trainingState.active) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    tickTraining(trainingState, dt);
    drawTraining(ctx);
    const s = getTrainingStats(trainingState, trainStatsOut);
    stat.textContent = '武器 ' + GUN_SPECS[s.weapon].name + ' · 瞄具 ' + s.optic +
      ' | 射击 ' + s.shots + ' · 命中 ' + s.hits + ' · 命中率 ' + (s.accuracy * 100).toFixed(1) + '%' +
      ' | 平均散布 ' + s.avgSpread.toFixed(2) + 'px · 平均后坐 ' + s.avgRecoil.toFixed(3) +
      ' | 爆头 ' + s.headshots + ' · 累计伤害 ' + s.damage;
    trainingRAF = requestAnimationFrame(tick);
  };
  trainingRAF = requestAnimationFrame(tick);
}
function closeTraining() {
  if (trainingState) exitTraining(trainingState);
  cancelAnimationFrame(trainingRAF);
  cfClose('trainingOverlay');
}
function drawTrainingLabels() {
  const el = document.getElementById('trainingLabels');
  if (el && trainingState) {
    el.textContent = '当前武器 ' + GUN_SPECS[trainingState.weapon].name + ' · ' +
      GUN_SPECS[trainingState.weapon].recoilLabel + ' · 距离标尺 ' + RANGE_MARKS.join('m / ') + 'm';
  }
}
function drawTraining(ctx) {
  if (!ctx || !trainingState) return;
  const W = CANVAS_W, H = CANVAS_H;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(120,150,180,0.18)'; ctx.fillStyle = '#5f7d99';
  ctx.font = '11px ui-monospace,Menlo,Consolas,monospace';
  for (let i = 0; i < RANGE_MARKS.length; i++) {
    const x = 90 + i * 150;
    ctx.beginPath(); ctx.moveTo(x, 30); ctx.lineTo(x, H - 10); ctx.stroke();
    ctx.fillText(RANGE_MARKS[i] + 'm', x - 12, 22);
  }
  for (const t of trainingState.targets) {
    ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2);
    ctx.fillStyle = t.dead ? 'rgba(90,60,60,0.35)' : (t.moving ? 'rgba(200,140,60,0.55)' : 'rgba(80,150,110,0.5)');
    ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = t.dead ? '#5a3a3a' : '#8fd0a8'; ctx.stroke();
    if (!t.dead) {
      ctx.beginPath(); ctx.arc(t.x, t.y, t.r * 0.4, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.stroke();
    }
  }
  if (trainFlash && performance.now() - trainFlash.t < 700) {
    ctx.fillStyle = trainFlash.hs ? '#ff6a5a' : (trainFlash.kill ? '#ffc887' : '#d6e3f2');
    ctx.font = 'bold 14px system-ui';
    ctx.fillText((trainFlash.kill ? '击倒 ' : '') + '-' + trainFlash.dmg, trainFlash.x + 8, trainFlash.y - 8);
  }
  ctx.strokeStyle = 'rgba(255,200,135,0.5)';
  ctx.beginPath(); ctx.moveTo(W / 2 - 6, H - 24); ctx.lineTo(W / 2 + 6, H - 24);
  ctx.moveTo(W / 2, H - 30); ctx.lineTo(W / 2, H - 18); ctx.stroke();
}

// ---------------- 武器库 ----------------
function openArmory() {
  const el = cfOverlay('armoryOverlay');
  el.innerHTML = '';
  el.appendChild(cfHead('武器库 · 3D 检视'));
  const bar = cfRow();
  for (const id of ARMORY_IDS) bar.appendChild(cfBtn(GUN_SPECS[id].name, 'mag', () => selectArmory(id)));
  const sel = document.createElement('select');
  sel.className = 'lobbyInput';
  for (const o of OPTICS_LIST) { const op = document.createElement('option'); op.value = o.id; op.textContent = o.name + ' ' + o.mag; sel.appendChild(op); }
  sel.onchange = () => { armoryState.optic = sel.value; applyArmoryModel(); };
  bar.appendChild(sel);
  bar.appendChild(cfBtn('退出武器库 · 回大厅', 'exit', closeArmory, 'danger'));
  el.appendChild(bar);
  const view = document.createElement('div');
  view.id = 'armory3d';
  view.style.cssText = 'width:100%;max-width:760px;height:320px;background:radial-gradient(circle at 50% 40%,#1a2a3e,#0a111b 70%);border:1px solid #2a3a52;border-radius:6px;margin-bottom:12px;display:flex;align-items:center;justify-content:center;color:#6f8aa6;';
  view.textContent = '拖拽旋转查看 3D 模型';
  el.appendChild(view);
  const spec = document.createElement('div');
  spec.id = 'armorySpec';
  spec.style.cssText = 'font-family:ui-monospace,Menlo,Consolas,monospace;color:#9fc4de;line-height:1.9;';
  el.appendChild(spec);
  renderArmorySpec();
  initArmory3D(view);
}
function closeArmory() {
  cfClose('armoryOverlay');
  cancelAnimationFrame(armoryRAF);
  if (armory3D && armory3D.renderer) { try { armory3D.renderer.dispose(); } catch (e) { } }
  armory3D = null;
}
function selectArmory(id) { armoryState.id = id; renderArmorySpec(); applyArmoryModel(); }
function renderArmorySpec() {
  const el = document.getElementById('armorySpec');
  if (!el) return;
  const s = GUN_SPECS[armoryState.id];
  let html = '<div style="font-size:16px;color:#ffc887;margin-bottom:6px;">' + s.name + ' · ' + s.type + '</div>';
  for (const [k, v] of specFields(armoryState.id)) {
    html += '<div><span style="display:inline-block;width:150px;color:#6f8aa6;">' + k + '</span><b>' + v + '</b></div>';
  }
  el.innerHTML = html;
}
function initArmory3D(view) {
  try {
    // 预探测：无 WebGL 直接走降级分支，绝不创建 WebGLRenderer，避免 Three.js 打印 console error
    if (!webglOK()) throw new Error('WebGL unavailable');
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    const w = view.clientWidth || 720, h = view.clientHeight || 320;
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    view.innerHTML = '';
    view.style.display = 'block';
    view.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 100);
    camera.position.set(0.9, 0.45, 1.7); camera.lookAt(0, 0, 0);
    scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x33383f, 1.2));
    const dl = new THREE.DirectionalLight(0xffffff, 1.0); dl.position.set(2, 3, 2); scene.add(dl);
    const vm = buildViewModel();
    scene.add(vm.root);
    armory3D = { renderer, scene, camera, vm, angleY: 0.6, angleX: 0.12, drag: false, lx: 0, ly: 0 };
    const cvs = renderer.domElement;
    cvs.style.touchAction = 'none'; cvs.style.cursor = 'grab';
    cvs.addEventListener('pointerdown', (e) => { armory3D.drag = true; armory3D.lx = e.clientX; armory3D.ly = e.clientY; cvs.style.cursor = 'grabbing'; });
    cvs.addEventListener('pointermove', (e) => {
      if (!armory3D || !armory3D.drag) return;
      armory3D.angleY += (e.clientX - armory3D.lx) * 0.01;
      armory3D.angleX += (e.clientY - armory3D.ly) * 0.01;
      armory3D.lx = e.clientX; armory3D.ly = e.clientY;
    });
    const up = () => { if (armory3D) armory3D.drag = false; cvs.style.cursor = 'grab'; };
    cvs.addEventListener('pointerup', up);
    cvs.addEventListener('pointercancel', up);
    applyArmoryModel();
    const loop = () => {
      const ov = document.getElementById('armoryOverlay');
      if (!armory3D || !ov || ov.style.display === 'none') return;
      armory3D.vm.root.rotation.y = armory3D.angleY;
      armory3D.vm.root.rotation.x = armory3D.angleX;
      armory3D.renderer.render(armory3D.scene, armory3D.camera);
      armoryRAF = requestAnimationFrame(loop);
    };
    armoryRAF = requestAnimationFrame(loop);
  } catch (e) {
    view.textContent = '当前环境不支持 WebGL 3D 预览，参数面板与瞄具数据仍可查看';
    armory3D = null;
  }
}
function applyArmoryModel() {
  if (!armory3D) return;
  const vm = armory3D.vm, id = armoryState.id;
  const gun = TRAINING_GUNS.indexOf(id) >= 0;
  for (const k in vm.models) vm.models[k].group.visible = (k === id);
  vm.gun.visible = gun;
  vm.knife.visible = id === 'knife';
  vm.nade.visible = id === 'grenade';
  if (vm.knife.visible) vm.knife.position.set(0, 0, 0);
  if (vm.nade.visible) vm.nade.position.set(0, 0, 0);
  vm.scope.visible = false;
  vm.flash.visible = false;
  if (vm.armRrig && vm.armRrig.group) vm.armRrig.group.visible = false;
  if (vm.armLrig && vm.armLrig.group) vm.armLrig.group.visible = false;
  for (const k in vm.optics) vm.optics[k].visible = false;
  const op = (id === 'awm') ? 'sniper' : armoryState.optic;
  if (vm.optics[op]) vm.optics[op].visible = gun;
}

// 入口（initLobby 调用）：.gbtn + icon() 动态注入训练场 / 武器库
function buildArmoryEntries(host) {
  const row = document.createElement('div'); row.className = 'lobbyRow';
  row.appendChild(cfBtn('训练场 / 靶场', 'crosshair', openTraining));
  row.appendChild(cfBtn('武器库', 'mag', openArmory));
  host.appendChild(row);
}

// D10 第 30 章：拟真 / 流畅预设切换（写入 sensProfiles.preset，运行时同步给 game.applyPreset）
function buildPresetToggle(host) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'gbtn ghost';
  const render = () => {
    b.innerHTML = icon('settings', 16) + ' 手感预设 · ' + (S.sensProfiles.preset === 'smooth' ? '流畅' : '拟真');
    b.title = '拟真：完整弹孔贴花 / 粒子 / 镜片；流畅：关贴花、降粒子、降分辨率';
  };
  render();
  b.onclick = () => {
    S.sensProfiles.preset = S.sensProfiles.preset === 'smooth' ? 'realistic' : 'smooth';
    render();
    persistSens();
    if (game && game.applyPreset) game.applyPreset(S.sensProfiles.preset);
  };
  host.appendChild(b);
}

function initLobby() {
  $('nameInput').value = S.name;
  // B5 运行时把滑杆改为 3.00~20.00（默认 6.00，步进 0.05，两位小数）
  for (const [sid, vid] of [['sens', 'sensVal'], ['sens2', 'sens2Val']]) {
    const el = $(sid);
    if (el) { el.min = '3'; el.max = '20'; el.step = '0.05'; el.value = S.sensitivity; $(vid).textContent = S.sensitivity.toFixed(2); }
  }
  $('fov').value = S.fov; $('fovVal').textContent = S.fov;
  $('vol').value = S.volume; $('volVal').textContent = S.volume.toFixed(2);
  document.querySelectorAll('.teamBtn').forEach(b => {
    b.classList.toggle('sel', b.dataset.v === S.team);
    b.onclick = () => { S.team = b.dataset.v; document.querySelectorAll('.teamBtn').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); };
  });
  document.querySelectorAll('.qBtn').forEach(b => {
    b.classList.toggle('sel', b.dataset.v === S.quality);
    b.onclick = () => { S.quality = b.dataset.v; document.querySelectorAll('.qBtn').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); };
  });
  // 旧 .tBtn 个人昼夜选择器已由美术移除（空集合）；氛围改由 #atmoSelect（buttons.js 绑定）决定，
  // main.js 只在创建服务器时读取其 dataset.v，不再提供"游戏内改氛围"入口（对局内锁定）。
  $('sens').oninput = (e) => { S.sensitivity = clampSens(e.target.value); S.sensProfiles.hip = S.sensitivity; $('sensVal').textContent = S.sensitivity.toFixed(2); persistSens(); };
  $('fov').oninput = (e) => { S.fov = parseInt(e.target.value); $('fovVal').textContent = S.fov; };
  $('vol').oninput = (e) => { S.volume = parseFloat(e.target.value); $('volVal').textContent = S.volume.toFixed(2); if (game) game.audio.setVolume(S.volume); };

  // B3 按钮文案区分：创建服务器 / 加入经典服 / 快速匹配
  $('createServerBtn').textContent = '创建服务器';
  $('startBtn').textContent = '加 入 经 典 服';
  $('quickMatchBtn').textContent = '快速匹配';

  const card = $('startBtn').parentNode;
  buildSensAdvanced(card);
  buildArmoryEntries(card);
  buildPresetToggle(card);

  refreshServers();
  startServerPoll(); // 服务器列表实时轮询（2s，句柄可停）

  $('startBtn').onclick = () => startGame({ room: 'default' });
  $('createServerBtn').onclick = () => {
    const nm = $('serverNameInput').value.trim();
    startGame({ create: true, serverName: nm || '' });
  };
  $('quickMatchBtn').onclick = () => startGame({ quick: true });

  // B2 "继续游戏"：服务器已解散则不再尝试恢复，直接回大厅并提示
  if (sessionFresh()) {
    const st = localStats();
    const btn = document.createElement('button');
    btn.id = 'continueBtn';
    btn.textContent = `继续游戏 · ${session.roomName || session.room}（恢复 K/D）`;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const list = await (await fetch('/api/servers' + scQs())).json();
        if (!list.some(s => s.id === session.room)) {
          clearSession();
          $('connStatus').textContent = '原服务器已解散，已回到大厅（无需恢复）';
          btn.remove(); refreshServers(); return;
        }
      } catch (e) { }
      btn.disabled = false;
      $('nameInput').value = S.name = session.name || S.name;
      startGame({ re: { id: session.pid, token: session.token }, room: session.room });
    };
    $('startBtn').parentNode.insertBefore(btn, $('startBtn'));
    const statsRow = document.createElement('div');
    statsRow.className = 'lobbyFoot';
    statsRow.textContent = `累计战绩 ${st.k} 击杀 / ${st.d} 阵亡 · 已保存身份（刷新可继续游戏）`;
    $('startBtn').parentNode.appendChild(statsRow);
  }
  if (isMobile) $('desktopTip').style.display = 'none';
  else $('mobileTip').style.display = 'none';
  if (!webglOK()) $('connStatus').textContent = '当前浏览器不支持 WebGL，无法进入对局；请更换浏览器或开启硬件加速。';
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 服务器实时列表：名称/房主/人数/状态/氛围标签，满员置灰；点击卡片直接加入
/* P1-14：差量更新。旧实现每 2s 用 innerHTML 全量重建卡片，用户点击的瞬间卡片节点可能被
 * 替换导致点击丢失，且每轮重复绑 onclick。改为按 data-id 复用卡片节点：仅在内容签名变化时
 * 刷新卡片内部；增删才动节点；点击改父级事件委托一次绑定。 */
function svCardHtml(s) {
  const atmo = ATMO_LABEL[s.atmo] ? s.atmo : 'day';
  const badge = s.classic ? '<span class="svClassic">官方常驻</span>' : '';
  return `
      <div class="svMain">
        <b class="svName">${escHtml(s.name)}${badge}</b>
        <span class="svOwner">房主 ${escHtml(s.owner)}</span>
      </div>
      <div class="svMeta">
        <span class="sv-atmo ${atmo}">${icon(ATMO_ICON[atmo], 12)} ${ATMO_LABEL[atmo]}</span>
        <span class="svStatus ${s.status}">${s.status === 'playing' ? '对战中' : '等待中'}</span>
        <span>${s.count}/${s.max}</span>
      </div>`;
}
function svSig(s) {
  const atmo = ATMO_LABEL[s.atmo] ? s.atmo : 'day';
  return [s.name, s.owner, s.count, s.max, s.status, atmo, !!s.classic].join('|');
}
function svUpdateCard(card, s) {
  const sig = svSig(s);
  if (card.dataset.sig === sig) return; // 内容未变：卡片节点与其内部 DOM 都不动
  card.dataset.sig = sig;
  card.className = `svCard${s.count >= s.max ? ' full' : ''}${s.classic ? ' classic' : ''}`;
  card.innerHTML = svCardHtml(s);
}
async function refreshServers() {
  try {
    const r = await fetch('/api/servers' + scQs());
    const list = await r.json();
    const el = $('serverList');
    if (!el) return;
    if (!el._svDelegated) {
      el._svDelegated = true;
      el.addEventListener('click', (e) => {
        const card = e.target && e.target.closest && e.target.closest('.svCard');
        if (!card || !el.contains(card)) return;
        if (card.classList.contains('full')) { $('connStatus').textContent = '该服务器已满员，请选择其他服务器'; return; }
        startGame({ room: card.dataset.id });
      });
    }
    if (!list || !list.length) {
      el.innerHTML = '<div class="svEmpty">暂无在线服务器，创建一个或点击「快速匹配」吧</div>';
      $('svCap').textContent = '';
      return;
    }
    const dynamic = list.filter(s => !s.classic).length;
    $('svCap').textContent = `动态服务器 ${dynamic}/10`;
    const empty = el.querySelector('.svEmpty'); if (empty) empty.remove();
    const next = new Map();
    for (const s of list) next.set(String(s.id), s);
    const cards = new Map();
    for (const card of Array.from(el.querySelectorAll('.svCard'))) {
      const id = card.dataset.id;
      const s = next.get(id);
      if (!s) { card.remove(); continue; }
      svUpdateCard(card, s);
      cards.set(id, card);
      next.delete(id);
    }
    for (const [id, s] of next) {
      const card = document.createElement('div');
      card.className = 'svCard'; card.dataset.id = id;
      el.appendChild(card);
      svUpdateCard(card, s);
      cards.set(id, card);
    }
    // 只在顺序变化时重排，且复用同一批节点（不重建）
    const want = list.map(s => String(s.id));
    const have = Array.from(el.querySelectorAll('.svCard')).map(c => c.dataset.id);
    if (want.join('|') !== have.join('|')) {
      for (const id of want) { const c = cards.get(id); if (c) el.appendChild(c); }
    }
  } catch (e) { }
}

async function startGame(opts = {}) {
  if (!webglOK()) { $('connStatus').textContent = '当前浏览器不支持 WebGL，无法进入对局；请更换浏览器或开启硬件加速。'; return; }
  S.name = ($('nameInput').value || '战士').slice(0, 12);
  saveSettings();
  // B3 氛围仅创建服务器时读取（加入者由 welcome.atmo 强制套用）
  const atmo = document.querySelector('#atmoSelect')?.dataset.v || 'day';
  $('startBtn').disabled = true;
  $('createServerBtn').disabled = true;
  $('quickMatchBtn').disabled = true;
  const cBtn = $('continueBtn'); if (cBtn) cBtn.disabled = true;
  $('startBtn').textContent = opts.create ? '创建中…' : '连接中…';
  $('connStatus').textContent = `正在进入战场…（${ATMO_LABEL[atmo] || '白天'}氛围由服务器决定）`;

  net = new Net();
  net.onDrop = () => showReconnect();
  try {
    const welcome = await net.connect({
      name: S.name, team: S.team,
      room: opts.room || 'default',
      create: opts.create, serverName: opts.serverName,
      quick: opts.quick, atmo,
      re: opts.re || null,
    });
    S.room = welcome.room;
    saveSettings();
    saveSession(welcome); // P1-15：写入失败只置 storageWarn，绝不抛错误报「连接失败」
    stopServerPoll();     // P1-14：已进入对局，停止大厅列表轮询
    game = new Game(net, {
      ...S, room: S.room, atmo: welcome.atmo || 'day', isOwner: welcome.isOwner,
      roundEndsAt: welcome.roundEndsAt, target: welcome.target, // D3 服务端权威对局时钟 / 目标分
    }, isMobile);
    game.myId = welcome.id;
    game.roomName = welcome.room;
    if (welcome.spawn) {
      game.body.x = welcome.spawn[0]; game.body.y = welcome.spawn[1]; game.body.z = welcome.spawn[2];
      game.yaw = Math.atan2(welcome.spawn[0], welcome.spawn[2]);
    }
    game.onPause = () => showPause();
    game.onExitMatch = () => returnToLobby('');
    game.onDissolve = (m) => returnToLobby(`服务器「${(m && m.name) || ''}」已解散：${(m && m.reason) || ''}`);
    game.onMatchAction = (a) => {
      // D3 结算按钮：rematch 由 game.js 发 {t:'rematch'} + 服务端立即 newRound；
      // change/lobby 由 ui.js 触发 #exitMatchBtn -> onExitMatch(returnToLobby)。
      // main 层只做幂等会话复位，避免与既有导航链路重复。
      if (a === 'change' || a === 'lobby') clearSession();
    };
    game._lockPointer();
    // B2 契约：进入对局应用自定义 HUD 布局
    try { window.HudLayout?.apply(); } catch (e) { }
    // B3 房主对局内切换氛围（普通玩家无此入口 → 对局内锁定不可改）
    if (welcome.isOwner) injectAtmoSwitch(atmo);
    for (const p of welcome.players) game.remote.handleJoin(p);
    $('lobby').style.display = 'none';
    window.__cfGame = game;
    game.remote.myId = game.myId;
    game.onConnLost = () => showReconnect();
    game.onSync = () => { if (reconnectHide) reconnectHide(); };
    const enterMsg = welcome.re ? '已恢复战斗状态（K/D 已还原）' : `已进入 ${welcome.serverName || welcome.room}`;
    // P1-15：存储不可用只作为附加提示，不改变「连接成功 / 已进入对局」结论
    game.hud.center(storageWarn ? enterMsg + '（本地存储不可用：设置与断线恢复不会保存）' : enterMsg, 2.5);
  } catch (e) {
    net.destroy();
    $('startBtn').disabled = false;
    $('createServerBtn').disabled = false;
    $('quickMatchBtn').disabled = false;
    if (cBtn) cBtn.disabled = false;
    $('startBtn').textContent = '加 入 经 典 服';
    $('connStatus').textContent = '连接失败：' + (e.message || '未知错误') + '，请重试';
    refreshServers();
    startServerPoll(); // 连接/初始化失败仍留在大厅，保持列表轮询
  }
}

// B3 房主对局内切换氛围按钮（循环 day→dusk→night，全服广播由 server.js 处理）
function injectAtmoSwitch(initial) {
  removeAtmoSwitch();
  const order = ['day', 'dusk', 'night'];
  let cur = order.indexOf(initial) >= 0 ? initial : 'day';
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'atmoSwitchBtn'; b.className = 'gbtn ghost';
  b.innerHTML = icon(ATMO_ICON[cur], 16) + ' 切换氛围 · ' + ATMO_LABEL[cur];
  b.onclick = () => {
    cur = order[(order.indexOf(cur) + 1) % order.length];
    b.innerHTML = icon(ATMO_ICON[cur], 16) + ' 切换氛围 · ' + ATMO_LABEL[cur];
    try { net && net.send({ t: 'setAtmo', atmo: cur }); } catch (e) { }
  };
  document.body.appendChild(b);
  atmoSwitchBtn = b;
}
function removeAtmoSwitch() { if (atmoSwitchBtn) { atmoSwitchBtn.remove(); atmoSwitchBtn = null; } }

// 干净退出对局回到大厅：WS+HTTP+beacon 三重退服，清 session，保留身份 uuid/昵称/累计战绩
function returnToLobby(msg) {
  try { if (net) net.leave(); } catch (e) { }
  setTimeout(() => { try { net && net.destroy(); } catch (e) { } }, 80);
  if (game) { game.running = false; game.dispose(); }
  removeAtmoSwitch();
  const wrap = $('gameCanvasWrap'); if (wrap) wrap.innerHTML = '';
  const tu = $('touchUI'); if (tu) tu.remove();
  $('hud').style.display = 'none';
  document.exitPointerLock && document.exitPointerLock();
  game = null; net = null;
  clearSession();
  $('pauseMenu').style.display = 'none';
  $('reconnect').style.display = 'none';
  if (reconnectHide) { reconnectHide(); }
  $('lobby').style.display = 'flex';
  $('startBtn').disabled = false;
  $('createServerBtn').disabled = false;
  $('quickMatchBtn').disabled = false;
  $('startBtn').textContent = '加 入 经 典 服';
  const cBtn = $('continueBtn'); if (cBtn) cBtn.disabled = false;
  $('connStatus').textContent = msg || '';
  refreshServers();
  startServerPoll(); // P1-14：回到大厅后重启列表轮询
}

let reconnectHide = null;

function showReconnect() {
  const el = $('reconnect');
  if (!el || el.style.display === 'flex') return;
  el.style.display = 'flex';
  let count = 0;
  const hide = () => { el.style.display = 'none'; reconnectHide = null; };
  reconnectHide = hide;
  const timer = setInterval(async () => {
    count = Math.min(60, count + 1);
    $('reconnectText').textContent = `连接断开，重连中 ${count}/60s`;
    if (game && performance.now() - game.lastStateAt < 1500) { clearInterval(timer); hide(); return; }
    try {
      const re = session && session.token ? { id: session.pid, token: session.token } : null;
      const w = await net.connect({ name: S.name, team: S.team, room: S.room, re });
      saveSession(w);
      clearInterval(timer);
      hide();
      if (game) {
        game.myId = w.id;
        game.remote.myId = w.id;
        game.lastStateAt = performance.now();
        game._connLostFired = false;
        for (const id of [...game.remote.players.keys()]) game.remote.handleLeave(id);
        game.remote.buffer.length = 0;
        if (w.spawn) { game.body.x = w.spawn[0]; game.body.y = w.spawn[1]; game.body.z = w.spawn[2]; }
        game.dead = false;
        game.hud.respawn('');
        game.hud.hideCrosshair(false);
        for (const p of w.players) game.remote.handleJoin(p);
        game.hud.center('已重新连接', 2);
      }
    } catch (e) {
      if (/解散|不存在/.test(e.message || '')) {
        clearInterval(timer); hide();
        returnToLobby(e.message || '服务器已解散');
      }
    }
  }, 2500);
  $('reconnectQuit').onclick = () => { clearInterval(timer); location.reload(); };
}

function showPause() {
  const el = $('pauseMenu');
  el.style.display = 'flex';
  game && game.setPaused(true);
  $('sens2').min = '3'; $('sens2').max = '20'; $('sens2').step = '0.05';
  $('sens2').value = S.sensitivity; $('sens2Val').textContent = S.sensitivity.toFixed(2);
  $('vol2').value = S.volume; $('vol2Val').textContent = S.volume.toFixed(2);
  $('sens2').oninput = (e) => { S.sensitivity = clampSens(e.target.value); S.sensProfiles.hip = S.sensitivity; $('sens2Val').textContent = S.sensitivity.toFixed(2); persistSens(); };
  $('vol2').oninput = (e) => { S.volume = parseFloat(e.target.value); $('vol2Val').textContent = S.volume.toFixed(2); saveSettings(); if (game) game.audio.setVolume(S.volume); game.hud.setVolume(S.volume); };
}
function hidePause() {
  $('pauseMenu').style.display = 'none';
  game && game.setPaused(false);
}
$('resumeBtn').onclick = hidePause;
$('exitBtn').onclick = () => returnToLobby('');
$('quitBtn').onclick = () => {
  clearSession();
  try { if (net) net.leave(); } catch (e) { }
  game && game.dispose();
  net && net.destroy();
  location.reload();
};
document.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && game && game.paused) hidePause();
});

initLobby();
