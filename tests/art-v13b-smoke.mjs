/* ================================================================
 * 运输船 Online · v1.3.0 批次 2 · 美术侧冒烟测试
 * 运行：cd /workspace/game && node tests/art-v13b-smoke.mjs
 *
 * 断言覆盖（C1~C8）：
 *   1. 批次 1 全部接口 + 批次 2 新增 HUD/Effects/HudLayout 方法存在
 *   2. SVG 图标库（含新增）合法 + 全局零 emoji
 *   3. buildViewModel 契约 / 四枪结构件 >= 25 / C7 静态自查（真实 three 场景图）
 *      - 手臂包围盒不遮挡中央 / 开镜枪托隐藏 / 瞄具与导轨卡座对齐
 *   4. C1 结算完整表格 + 剩余时间 + 字段缺失优雅降级
 *   5. C2 治疗轮盘点选回调 / 四态视觉一键清除 / 治疗环复用换弹环 + 温雷让位
 *   6. C4 连杀横幅 / UAV 雷达高亮 / 爆炸白噪 + Effects 对象池
 *   7. cf:medic / cf:mantle 事件后状态机 120 帧不抛错
 *   8. C6 横竖屏布局切换往返一致（resize + orientationchange + setProfile）
 *   9. C5 抛物线预览长按持续更新 / 松手彻底清理
 *
 * 说明：package.json 为 commonjs 且不可改动；把 src/*.js 镜像为 tests/.cache/*.mjs，
 * 把相对 import 的 './x.js' 改写为 './x.mjs' 后按 ESM 加载（裸导入 'three' 正常解析）。
 * 本测试自带 mini-DOM（支持 classList/style/dataset/事件派发/innerHTML id 登记），
 * 以真实 THREE.Scene 跑纯场景图计算，不依赖 jsdom / WebGL / 浏览器。
 * ================================================================ */
import * as THREE from 'three';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/* ---------------- 断言框架 ---------------- */
let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n== ' + t + ' =='); }

const ROOT = new URL('../', import.meta.url);
const readSrc = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

/* ---------------- mini-DOM ---------------- */
const gradientStub = { addColorStop() {} };
const ctxStub = new Proxy({}, {
  get(t, p) {
    if (p === 'measureText') return () => ({ width: 10 });
    if (p === 'createLinearGradient' || p === 'createRadialGradient' || p === 'createPattern') return () => gradientStub;
    if (p in t) return t[p];
    return () => {};
  },
  set(t, p, v) { t[p] = v; return true; },
});

const byId = new Map();
const createdEls = [];
const eventErrors = [];

function makeStyle() {
  const s = {};
  s.setProperty = (k, v) => { s[k] = v; };
  s.removeProperty = (k) => { delete s[k]; };
  return s;
}
function makeClassList(el) {
  const set = new Set();
  const sync = () => { el.className = Array.from(set).join(' '); };
  return {
    add(...c) { c.forEach((x) => set.add(x)); sync(); },
    remove(...c) { c.forEach((x) => set.delete(x)); sync(); },
    toggle(c, force) { const has = force === undefined ? !set.has(c) : !!force; if (has) set.add(c); else set.delete(c); sync(); return has; },
    contains(c) { return set.has(c); },
  };
}

class El {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = []; this.parentNode = null; this._listeners = Object.create(null);
    this._html = ''; this.textContent = ''; this.id = ''; this.className = '';
    this.dataset = {}; this.attributes = {}; this.disabled = false; this.value = '';
    this.offsetWidth = 0; this.width = 0; this.height = 0;
    this.style = makeStyle(); this.classList = makeClassList(this);
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v == null ? '' : v);
    // 简易解析：登记 id="..."（HUD._els 依赖 document.getElementById 取回子元素）
    const re = /id="([^"]+)"/g; let m;
    while ((m = re.exec(this._html))) { if (!byId.has(m[1])) byId.set(m[1], new El('div')); }
  }
  addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); }
  removeEventListener(type, fn) { const a = this._listeners[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  dispatchEvent(evt) {
    const a = this._listeners[evt && evt.type];
    if (a) for (const fn of a.slice()) { try { fn(evt); } catch (e) { eventErrors.push(String((e && e.stack) || e)); } }
    return true;
  }
  click() { return this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} }); }
  appendChild(c) { c.parentNode = this; this.children.push(c); if (c.id) byId.set(c.id, c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  querySelector() { return makeEl('div'); }
  querySelectorAll() { return []; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  removeAttribute(k) { delete this.attributes[k]; }
  getContext() { return ctxStub; }
  focus() {} blur() {} closest() { return null; }
  setPointerCapture() {} releasePointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}
function makeEl(tag) { const e = new El(tag); createdEls.push(e); return e; }

const doc = new El('#document');
doc.getElementById = (id) => byId.get(id) || null;
doc.createElement = (tag) => makeEl(tag);
doc.querySelectorAll = () => [];
doc.querySelector = () => null;
doc.documentElement = new El('html');
doc.body = new El('body');
doc.readyState = 'complete';
globalThis.document = doc;

const win = new El('#window');
win.innerWidth = 800; win.innerHeight = 400;             // 初始：横屏
win.navigator = { maxTouchPoints: 5, vibrate() {} };     // 触屏设备 -> detectProfile 走 mobile.*
win.AudioContext = undefined;                            // audio.ensure() 安静跳过
globalThis.window = win;

const store = new Map();
globalThis.localStorage = {
  getItem(k) { return store.has(k) ? store.get(k) : null; },
  setItem(k, v) { store.set(k, String(v)); },
  removeItem(k) { store.delete(k); },
  clear() { store.clear(); },
};
class CEvt { constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; } preventDefault() {} stopPropagation() {} }
globalThis.CustomEvent = CEvt;
globalThis.requestAnimationFrame = (fn) => { try { fn(); } catch (e) {} return 1; };

byId.set('hud', makeEl('div'));   // HUD 根

/* ---------------- 镜像源码为 .mjs 并按 ESM 加载 ---------------- */
const CACHE = new URL('./.cache/', import.meta.url);
mkdirSync(CACHE, { recursive: true });
const NAMES = ['weapons', 'remote', 'effects', 'audio', 'ui', 'touch', 'layout', 'icons', 'buttons'];
for (const name of NAMES) {
  let src = readSrc(`src/${name}.js`);
  src = src.replace(/from '(\.\/[^']+)\.js'/g, "from '$1.mjs'");
  writeFileSync(new URL(`./.cache/${name}.mjs`, import.meta.url), src);
}
const load = (name) => import(pathToFileURL(new URL(`./.cache/${name}.mjs`, import.meta.url).pathname).href);

const SVG_BODY_OK = (s) =>
  typeof s === 'string' && s.length > 0 &&
  /<(path|circle|rect|line|polyline|polygon|ellipse|g)\b/.test(s) &&
  !/<script|onerror=|onload=|href=|url\(/i.test(s);
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
const emojiHits = (text) => text.match(EMOJI_RE) || [];

/* ================================================================
 * 1. 模块加载 / 新方法存在
 * ================================================================ */
section('1. 模块与批次 2 新方法');
const icons = await load('icons');
const weapons = await load('weapons');
const effectsM = await load('effects');
const uiM = await load('ui');
const layoutM = await load('layout');
const buttonsM = await load('buttons');
const touchM = await load('touch');
const audioM = await load('audio');
const remoteM = await load('remote');
check('主类齐全（HUD/TouchControls/Effects/AudioFX/RemotePlayers）',
  typeof uiM.HUD === 'function' && typeof touchM.TouchControls === 'function' &&
  typeof effectsM.Effects === 'function' && typeof audioM.AudioFX === 'function' &&
  typeof remoteM.RemotePlayers === 'function');
const NEW_HUD = ['setMatchStats', 'setMatchClock', 'showMedicWheel', 'hideMedicWheel',
  'setCondition', 'setMedicProgress', 'setUAV', 'showStreakBanner', 'explosionFlash'];
check('C1~C4 HUD 新方法全部存在', NEW_HUD.every((m) => typeof uiM.HUD.prototype[m] === 'function'));
const OLD_HUD = ['setScores', 'setPing', 'setHealth', 'setAmmo', 'setGrenades', 'setScope',
  'setCrosshairSpread', 'hideCrosshair', 'killMsg', 'hitmarker', 'damageFrom', 'center',
  'respawn', 'chat', 'openChat', 'closeChat', 'scoreboard', 'matchEnd', 'matchEndHide', 'show',
  'setVolume', 'damageNumber', 'setReloadProgress', 'setCookProgress', 'setStreak',
  'setKillConfirm', 'setRadar', 'setMVP', 'setColorBlind'];
check('批次 1 HUD 方法全部保留', OLD_HUD.every((m) => typeof uiM.HUD.prototype[m] === 'function'));
check('matchEnd(winTeam,myTeam) 签名不变（2 参）', uiM.HUD.prototype.matchEnd.length === 2);
const NEW_FX = ['showAirstrikeMark', 'clearAirstrikeMarks', 'showAirdrop', 'showHelicopter',
  'showBomber', 'fuseSpark', 'nadePreview', 'hideNadePreview', 'tracer', 'impact', 'blood',
  'muzzle', 'explode', 'update', 'setCameraQuat', 'decal', 'shellCasing', 'scorch'];
check('Effects 新增方法存在 + 现有接口保持', NEW_FX.every((m) => typeof effectsM.Effects.prototype[m] === 'function'));
check('window.HudLayout 契约保留（apply/open/export/import/reset）',
  !!win.HudLayout && ['apply', 'open', 'export', 'import', 'reset'].every((m) => typeof win.HudLayout[m] === 'function'));
check('HudLayout.setProfile 新增（横竖屏显式切换）', typeof layoutM.HudLayout.setProfile === 'function');
check('buttons.js 仍导出 OPTIC_VALUES / ATMO_VALUES',
  Array.isArray(buttonsM.OPTIC_VALUES) && Array.isArray(buttonsM.ATMO_VALUES));

/* ================================================================
 * 2. SVG 图标 / 全局零 emoji
 * ================================================================ */
section('2. SVG 图标 / 全局零 emoji');
const { ICONS, ICON_VIEWBOX, icon, iconNames } = icons;
check('ICON_VIEWBOX === 0 0 24 24', ICON_VIEWBOX === '0 0 24 24');
const keys = Object.keys(ICONS);
check('ICONS 数量 >= 46', keys.length >= 46);
let allBodiesOK = true, allBodiesNoEmoji = true;
for (const k of keys) {
  if (!SVG_BODY_OK(ICONS[k])) { allBodiesOK = false; console.log('       非法 SVG: ' + k); }
  if (emojiHits(ICONS[k]).length) { allBodiesNoEmoji = false; console.log('       含 emoji: ' + k); }
}
check('每个 ICONS[key] 合法 SVG 片段 + 零 emoji', allBodiesOK && allBodiesNoEmoji);
check('批次 2 新增图标 clock/bandage/skull/drop/bone/pulse 存在',
  ['clock', 'bandage', 'skull', 'drop', 'bone', 'pulse'].every((k) => k in ICONS));
const sample = icon('clock', 24);
check('icon() 返回完整合法 <svg>（currentColor/1.75/圆角）',
  /^<svg /.test(sample) && /viewBox="0 0 24 24"/.test(sample) &&
  /stroke="currentColor"/.test(sample) && /stroke-width="1.75"/.test(sample) &&
  /stroke-linecap="round"/.test(sample) && /<\/svg>$/.test(sample));
check('icon(未知名) 回退合法不抛错', /^<svg /.test(icon('__none__', 18)));
check('iconNames() 与 ICONS 键一致', JSON.stringify(iconNames()) === JSON.stringify(keys));
const OWNED = ['src/ui.js', 'src/touch.js', 'index.template.html',
  'src/weapons.js', 'src/effects.js', 'src/audio.js', 'src/remote.js',
  'src/icons.js', 'src/buttons.js', 'src/layout.js'];
for (const f of OWNED) {
  const h = emojiHits(readSrc(f));
  check(`${f} emoji = 0`, h.length === 0);
}

/* ================================================================
 * 3. buildViewModel / 四枪结构件 / C7 静态自查（真实 three）
 * ================================================================ */
section('3. 视图模型 / 四枪结构件 / C7 复核');
let vm = null;
try { vm = weapons.buildViewModel(); } catch (e) { console.log('       buildViewModel 抛错: ' + e.message); }
check('buildViewModel() 不抛错', !!vm);
const FIELDS = ['root', 'gun', 'scope', 'knife', 'nade', 'flash', 'armL', 'armR', 'models', 'mags', 'muzzles', 'env'];
check('返回字段 root/gun/scope/knife/nade/flash/armL/armR/models/mags/muzzles/env 保留',
  !!vm && FIELDS.every((f) => vm[f] !== undefined && vm[f] !== null));
check('vm.env.mapping === EquirectangularReflectionMapping',
  !!vm && vm.env.mapping === THREE.EquirectangularReflectionMapping);
for (const wid of ['ak47', 'm4a1', 'awm', 'mp5']) {
  const c = vm && vm.models[wid] ? vm.models[wid].partCount : -1;
  check(`${wid} 结构件 partCount = ${c} >= 25`, c >= 25);
}
vm.root.updateMatrixWorld(true);
const bbox = (o) => new THREE.Box3().setFromObject(o);
const br = bbox(vm.armRrig.group), bl = bbox(vm.armLrig.group);
check('C7 手臂不遮挡画面中央（x 全在右侧 >0.12、y 全在下半屏 <-0.1）',
  br.min.x > 0.12 && bl.min.x > 0.12 && br.max.y < -0.1 && bl.max.y < -0.1);
const op = new THREE.Vector3(); vm.opticRig.getWorldPosition(op);
let maxD = 0;
for (const wid of ['ak47', 'm4a1', 'awm', 'mp5']) {
  const p = new THREE.Vector3(); vm.models[wid].opticMount.getWorldPosition(p);
  maxD = Math.max(maxD, p.distanceTo(op));
}
check('C7 瞄具模型与导轨卡座对齐（最大偏差 ' + maxD.toFixed(3) + ' < 0.06）', maxD < 0.06);
const c7ws = new weapons.WeaponSystem(['ak47']);
c7ws.setAds(true);
for (let i = 0; i < 40; i++) c7ws.update(1 / 60, false);
check('C7 开镜完成后枪托隐藏（stock.visible=false，不糊屏）', vm.models.ak47.stock.visible === false);
c7ws.setAds(false);
for (let i = 0; i < 40; i++) c7ws.update(1 / 60, false);
check('C7 关镜后枪托恢复可见', vm.models.ak47.stock.visible === true);

/* ================================================================
 * 4. C1 结算完整表格 / 剩余时间 / 容错
 * ================================================================ */
section('4. C1 结算与比分时钟');
let hud = null;
try { hud = new uiM.HUD({ isMobile: false }); } catch (e) { console.log('       new HUD 抛错: ' + e.stack); }
check('HUD 实例化不抛错', !!hud && !!hud.root);
let c1ok = true, c1err = '';
try {
  hud.setMatchStats(); hud.setMatchStats(null); hud.setMatchStats({});
  hud.setMatchStats({ kills: 12, deaths: 5, headshots: 0.35, damage: 2400, accuracy: 0.42,
    mvp: 'Alice', myTeam: 'BL', winTeam: 'BL', duration: 375 });
  hud.matchEnd('GR', 'BL');                 // 先 matchEnd 再 setMatchStats
  hud.setMatchStats({ kills: 3 });          // 部分字段优雅降级
  hud.setMatchClock(); hud.setMatchClock(125, 12, 8, 50); hud.setMatchClock(-1, 0, 0, 50);
} catch (e) { c1ok = false; c1err = String((e && e.stack) || e); }
check('C1 setMatchStats/matchEnd/setMatchClock 字段缺失不抛错' + (c1err ? '（' + c1err.split('\n')[0] + '）' : ''), c1ok);
hud.setMatchStats({ kills: 12, deaths: 5, headshots: 0.35, damage: 2400, accuracy: 0.42,
  mvp: 'Alice', myTeam: 'BL', winTeam: 'BL', duration: 375 });
const meHtml = hud.el.matchEnd.innerHTML;
check('C1 结算表格字段齐全（击杀/死亡/爆头率/总伤害/命中率/MVP/经验条/三按钮）',
  ['击杀', '死亡', '爆头率', '总伤害', '命中率', 'MVP', 'meXpFill', '再来一局', '换服务器', '回大厅'].every((s) => meHtml.includes(s)));
check('C1 爆头率格式化（0.35 -> 35.0%）', meHtml.includes('35.0%'));
check('C1 命中率格式化（0.42 -> 42.0%）', meHtml.includes('42.0%'));
check('C1 时长格式化（375 -> 6:15）', meHtml.includes('6:15'));
check('C1 阵营色 + SVG 图标 + 经验条动画', /meCard (bl|gr)/.test(meHtml) && /<svg /.test(meHtml));
check('C1 面板可见（去 hidden）', !hud.el.matchEnd.classList.contains('hidden'));
hud.setMatchStats({});   // 只调 setMatchStats（不调 matchEnd）也应显示完整框架
check('C1 仅 setMatchStats 也能显示且字段降级为 --',
  hud.el.matchEnd.innerHTML.includes('meTable') && hud.el.matchEnd.innerHTML.includes('--'));
hud.matchEnd('BL', 'BL');   // 只调 matchEnd 也能显示
check('C1 仅 matchEnd 也能显示且不抛错', hud.el.matchEnd.innerHTML.includes('meTable'));
hud.setMatchClock(125, 12, 8, 50);
check('C1 剩余时间 mm:ss = 02:05', hud.el.matchClockText.textContent === '02:05');
check('C1 比分/目标同步', hud.el.scoreBL.textContent === 12 && hud.el.scoreGR.textContent === 8 &&
  hud.el.matchTarget.textContent === '50');
check('C1 剩余时间 <=30s 触发 urgent', (() => { hud.setMatchClock(25, 1, 2, 50); return hud.el.matchClock.classList.contains('urgent'); })());
hud.setMatchClock(undefined);
check('C1 时间缺失降级 --:--', hud.el.matchClockText.textContent === '--:--');

/* ================================================================
 * 5. C2 治疗轮盘 / 状态四态 / 治疗环
 * ================================================================ */
section('5. C2 治疗与状态表现');
let picked = null;
const items = [
  { id: 'bandage', name: '绷带', time: 2, count: 4, icon: 'bandage' },
  { id: 'medkit', name: '急救包', time: 3, count: 2, icon: 'medic' },
  { id: 'splint', name: '夹板', time: 3, count: 1, icon: 'bone' },
];
hud.showMedicWheel(items, (id) => { picked = id; });
check('C2 轮盘按传入顺序生成 3 个圆形按钮', hud._medicWheelBtns.length === 3);
check('C2 轮盘按钮含合法 SVG 图标', /<svg /.test(hud._medicWheelBtns[0].el.innerHTML));
check('C2 半透明圆形按钮风格（gbtn-round medicOpt）', /gbtn-round/.test(hud._medicWheelBtns[0].el.className));
hud._medicWheelBtns[0].el.click();
check('C2 点选回调 onPick(id) = bandage', picked === 'bandage');
check('C2 点选后自动隐藏轮盘', hud._medicWheel === null && hud._medicWheelBtns.length === 0);
let c2ok = true;
try { hud.showMedicWheel(null, null); hud.showMedicWheel('x', 123); hud.hideMedicWheel(); hud.hideMedicWheel(); } catch (e) { c2ok = false; }
check('C2 轮盘非法入参容错不抛错', c2ok);
hud.setCondition({ pain: 0.6, fracture: true, bleeding: true, healing: true });
const cl = hud.root.classList;
check('C2 四态 CSS 类全部生效', ['cond-pain', 'cond-fracture', 'cond-bleeding', 'cond-healing'].every((c) => cl.contains(c)));
check('C2 疼痛强度写 CSS 变量 --pain', hud.root.style['--pain'] === '0.6');
hud.setCondition({});
check('C2 setCondition({}) 一键全部清除', ['cond-pain', 'cond-fracture', 'cond-bleeding', 'cond-healing'].every((c) => !cl.contains(c)));
hud.setCondition({ pain: 0.3, fracture: true });
hud.setCondition(null);
check('C2 setCondition(null) 一键全部清除', ['cond-pain', 'cond-fracture', 'cond-bleeding', 'cond-healing'].every((c) => !cl.contains(c)));
hud.setMedicProgress({ p: 0.5, on: true });
check('C2 治疗环复用换弹环（reloadRing on+medic）+ 治疗标签',
  hud.el.reloadRing.classList.contains('on') && hud.el.reloadRing.classList.contains('medic') &&
  hud.el.healLabel.classList.contains('on'));
hud.setCookProgress(0.6, false);
check('C2 治疗期间温雷环让位（不双环叠加）', !hud.el.cookRing.classList.contains('on'));
hud.setMedicProgress(0.3, true);
check('C2 setMedicProgress(p,on) 两参形式容错', hud.el.reloadRing.classList.contains('on'));
hud.setMedicProgress({ p: 0, on: false });
check('C2 治疗结束清除环与标签', !hud.el.reloadRing.classList.contains('on') && !hud.el.healLabel.classList.contains('on'));

/* ================================================================
 * 6. C4 连杀横幅 / UAV / 爆炸白噪
 * ================================================================ */
section('6. C4 连杀奖励表现（HUD）');
let c4ok = true;
try {
  hud.setUAV(true);
  hud.showStreakBanner(3);
  hud.showStreakBanner({ tier: 10, name: '攻击直升机', icon: 'helicopter' });
  check('C4 连杀横幅 SVG 图标 + 档位名', /<svg /.test(hud.el.streakBanner.innerHTML) &&
    hud.el.streakBanner.innerHTML.includes('攻击直升机') && hud.el.streakBanner.classList.contains('show'));
  hud.showStreakBanner(null); hud.showStreakBanner(undefined); hud.showStreakBanner(999);
  hud.explosionFlash(1); hud.explosionFlash(); hud.explosionFlash(null);
} catch (e) { c4ok = false; }
check('C4 HUD 连杀/爆炸方法容错不抛错', c4ok);
check('C4 UAV 雷达高亮类 uav', hud.el.radar.classList.contains('uav'));
check('C4 爆炸白噪类 show', hud.el.concussionFx.classList.contains('show'));
hud.setUAV(false);
check('C4 setUAV(false) 取消高亮', !hud.el.radar.classList.contains('uav'));

/* ================================================================
 * 7. cf:medic / cf:mantle 事件 + 状态机 120 帧
 * ================================================================ */
section('7. 事件联动 / 状态机');
doc.dispatchEvent(new CEvt('cf:medic', { detail: { on: true, p: 0.4, item: 'bandage' } }));
check('cf:medic(on) 事件兜底自动显示治疗环 + 低头动作', hud.el.reloadRing.classList.contains('on'));
doc.dispatchEvent(new CEvt('cf:medic', { detail: { on: false, p: 1 } }));
check('cf:medic(off) 事件清除治疗环', !hud.el.reloadRing.classList.contains('on'));
doc.dispatchEvent(new CEvt('cf:uav', { detail: { on: true } }));
check('cf:uav 事件兜底点亮雷达', hud.el.radar.classList.contains('uav'));
doc.dispatchEvent(new CEvt('cf:streakUnlock', { detail: { tier: 7 } }));
check('cf:streakUnlock 事件兜底显示横幅', hud.el.streakBanner.classList.contains('show'));
doc.dispatchEvent(new CEvt('cf:concussion', { detail: { intensity: 0.8 } }));
check('cf:concussion 事件兜底触发白噪', hud.el.concussionFx.classList.contains('show'));

const ws = new weapons.WeaponSystem(['ak47']);
ws.viewmodel = vm;
let mantleOK = true, mantleErr = '';
try {
  doc.dispatchEvent(new CEvt('cf:mantle', { detail: { t: 0.55 } }));
  for (let i = 0; i < 120; i++) {
    if (i === 20) ws.startReload();
    if (i === 50) ws.setAds(true);
    if (i === 80) { ws.switchSlot(1); ws.setAds(false); }
    if (i === 100) ws.onLand(0.6);
    ws.tryFire(1 / 60, i % 3 === 0, i % 17 === 0);
    ws.update(1 / 60, i % 2 === 0);
    ws.consumeRecoil(1 / 60);
  }
} catch (e) { mantleOK = false; mantleErr = String((e && e.stack) || e); }
check('cf:mantle 后混合换弹/开镜/切枪/开火/落地 120 帧不抛错' + (mantleErr ? '（' + mantleErr.split('\n')[0] + '）' : ''), mantleOK);
// 翻越包络应在约 0.55s 内结束（120 帧 = 2s 后归零）
check('C3 翻越动画 0.55s 后自动归零（不残留）', ws._mantleK === 0 && ws._mantleT === 0);
// 治疗/翻越与换弹互斥：reload 中左手动作让位
ws._medicTarget = 1;
for (let i = 0; i < 20; i++) ws.update(1 / 60, false);
check('C2 治疗渐入包络推进正常（0<_medicK<=1）', ws._medicK > 0 && ws._medicK <= 1);

/* ================================================================
 * 8. Effects C4/C5 对象池 / 抛物线预览
 * ================================================================ */
section('8. Effects 对象池 / 手雷表现');
const scene = new THREE.Scene();
let fx = null;
try { fx = new effectsM.Effects(scene); } catch (e) { console.log('       new Effects 抛错: ' + e.stack); }
check('Effects 构造不抛错', !!fx);
const baseCount = scene.children.length;
let fxok = true, fxerr = '';
try {
  fx.showAirstrikeMark(1, 2, 3);
  fx.showAirstrikeMark();                       // 无参容错
  fx.showAirdrop(0, 0);
  fx.showHelicopter(2, 2);
  fx.showBomber(1, 1);
  fx.fuseSpark(new THREE.Vector3(0, 1, 0), 0.8);
  fx.fuseSpark(new THREE.Vector3(0, 1, 0), 0.1);
  fx.fuseSpark(null, 0.2);                     // 容错
  for (let i = 0; i < 30; i++) fx.update(1 / 60);
  fx.clearAirstrikeMarks();
} catch (e) { fxok = false; fxerr = String((e && e.stack) || e); }
check('C4/C5 Effects 新增方法 + update 容错不抛错' + (fxerr ? '（' + fxerr.split('\n')[0] + '）' : ''), fxok);
check('C4 特效全部对象池（多次生成不新增场景对象）', scene.children.length === baseCount);
check('C4 空袭红圈对象池长度固定', Array.isArray(fx._ksMarks) && fx._ksMarks.length === 4);
check('C4 空投/直升机/小飞机对象池长度固定', Array.isArray(fx._ksProps) && fx._ksProps.length === 4);
const org = new THREE.Vector3(0, 1.5, 0), vel = new THREE.Vector3(2, 5, -6);
for (let i = 0; i < 6; i++) { fx.nadePreview(org, vel, { gravity: 16 }); fx.update(1 / 60); }
check('C5 长按期间抛物线预览持续更新可见', fx.previewLine.visible && fx.previewRing.visible);
fx.hideNadePreview();
check('C5 松手后清理干净（线/落点环/弹跳点隐藏 + drawRange 归零）',
  !fx.previewLine.visible && !fx.previewRing.visible && !fx.previewBounce.visible &&
  fx.previewLine.geometry.drawRange.count === 0);
check('C5 焦痕贴花 scorch 复用贴花池', typeof fx.scorch === 'function' && (() => {
  const b = scene.children.length; fx.scorch(new THREE.Vector3(1, 0, 1)); fx.update(1 / 60);
  return scene.children.length === b;
})());

/* ================================================================
 * 9. C6 横竖屏布局切换往返一致
 * ================================================================ */
section('9. C6 横竖屏布局切换往返一致');
const HL = layoutM.HudLayout;
win.innerWidth = 800; win.innerHeight = 400;         // landscape
HL.setProfile('mobile.landscape');
HL.setControl('btnFire', { x: 33, y: 44, scale: 1.2, alpha: 0.8 });
HL.save();
const snapL = JSON.stringify(HL.getRaw());
check('横屏 setProfile -> mobile.landscape', HL.getRaw().profile === 'mobile.landscape');
win.innerWidth = 400; win.innerHeight = 800;         // portrait
win.dispatchEvent({ type: 'resize' });
check('resize 事件切到 mobile.portrait 并套用对应方案', HL.getRaw().profile === 'mobile.portrait');
HL.setControl('btnFire', { x: 70, y: 20, scale: 0.9, alpha: 0.5 });
HL.save();
check('竖屏独立存档（btnFire.x=70 不影响横屏）', HL.getRaw().controls.btnFire.x === 70);
win.innerWidth = 800; win.innerHeight = 400;         // 切回 landscape
win.dispatchEvent({ type: 'resize' });
check('切回横屏 profile=landscape', HL.getRaw().profile === 'mobile.landscape');
const cf = HL.getRaw().controls.btnFire;
check('往返一致：横屏 btnFire x/y/scale/alpha 完整还原',
  cf.x === 33 && cf.y === 44 && cf.scale === 1.2 && cf.alpha === 0.8);
check('往返 JSON 逐字节一致（layout 100% 还原）', JSON.stringify(HL.getRaw()) === snapL);
win.innerWidth = 400; win.innerHeight = 800;
win.dispatchEvent({ type: 'orientationchange' });
check('orientationchange 切到 mobile.portrait', HL.getRaw().profile === 'mobile.portrait');
win.innerWidth = 800; win.innerHeight = 400;
HL.setProfile('mobile.landscape');
check('setProfile 显式切回横屏仍还原存档', HL.getRaw().controls.btnFire.x === 33);
check('三套独立存档 key 齐全',
  !!layoutM.STORAGE_KEYS['mobile.landscape'] && !!layoutM.STORAGE_KEYS['mobile.portrait'] && !!layoutM.STORAGE_KEYS.pc);

/* ================================================================
 * 10. 事件链 / 批次 1 DOM 契约
 * ================================================================ */
section('10. 事件链 / 批次 1 DOM 契约');
check('事件监听链全程零异常（' + eventErrors.length + ' 处）', eventErrors.length === 0);
const tpl = readSrc('index.template.html');
check('保留 /*__BUNDLE__*/ 占位符', tpl.includes('/*__BUNDLE__*/'));
check('保留 #atmoSelect / #opticSelect / #openLayoutBtn / #layoutPanel',
  ['id="atmoSelect"', 'id="opticSelect"', 'id="openLayoutBtn"', 'id="layoutPanel"'].every((s) => tpl.includes(s)));
check('保留 #atmoSelect data-v=day / #opticSelect data-v=reddot',
  /id="atmoSelect"[^>]*data-v="day"/.test(tpl) && /id="opticSelect"[^>]*data-v="reddot"/.test(tpl));
check('C6 短视口紧凑化媒体查询（max-height:480px + landscape）存在',
  /@media \(max-height: 480px\) and \(orientation: landscape\)/.test(tpl));
check('C6 按钮热区不缩水（min-height:44px）', /min-height: 44px/.test(tpl));
check('C6 保持可滚动 / 无横向溢出', /overflow-y: auto/.test(tpl) && /overflow-x: hidden/.test(tpl));
check('C1~C5 新增样式钩子齐全（meTable/conditionFx/streakBanner/concussionFx/medicWheel/uav）',
  ['.meTable', '#conditionFx', '#streakBanner', '#concussionFx', '.medicWheel', '#radar.uav'].every((s) => tpl.includes(s)));

/* ---------------- 结果 ---------------- */
console.log('\n================================================');
console.log(`结果: ${pass} 通过, ${fail} 失败`);
console.log('================================================');
process.exit(fail > 0 ? 1 : 0);
