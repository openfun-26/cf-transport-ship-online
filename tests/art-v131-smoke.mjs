/* ================================================================
 * 运输船 Online · v1.3.1 · 美术侧冒烟测试（开镜糊屏 / 轮盘层级 / overlay 分级）
 * 运行：cd /workspace/game && node tests/art-v131-smoke.mjs
 *
 * 断言覆盖：
 *   ① ADS 全程 200 帧模拟（reddot + AWM sniper 两路）：
 *      vig/chroma/reticle 三者 visible 恒为 false；
 *      opticRig.position(0,0.10,-0.10)/scale 1 恒为创建值（绝不脱离枪身漂浮）。
 *   ② showMedicWheel 后轮盘 parentNode === document.body 且幂等；
 *      index.template.html 中 .medicWheel 为 position:fixed、.medicOpt 保持 pointer-events:auto。
 *   ③ #scopeOverlay 类切换：解析模板 CSS 按出现顺序级联计算 display——
 *      .scopeCircle 全屏黑圈仅 optic-sniper / optic-acog（弱化 0.55）显示，1× 恒 none；
 *      分划分级：iron=中心点 / reddot=小红点 / holo=圈点 / acog=十字+密位 / sniper=全套。
 *      ui.js 行为：setScope(true/false)、_applyOpticScope(opticId)、cf:ads(optic) 事件切类。
 *   ④ v1.3.0 契约不回归：buildViewModel 字段齐全 / 四枪结构件 ≥25 / 手臂绑定存在 /
 *      换弹·切枪状态机 120 帧往返正常 / 枪托 ADS 隐藏开镜过渡逻辑保持。
 *
 * 手法与 art-v13b-smoke.mjs 一致：mini-DOM stub + 真实 three 场景图，src/*.js 镜像为
 * tests/.cache/*.mjs 后按 ESM 加载，不依赖 jsdom / WebGL / 浏览器。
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

/* ---------------- mini-DOM（与 art-v13b-smoke 同手法） ---------------- */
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
    this.dataset = {}; this.attributes = {}; this.offsetWidth = 0;
    this.width = 0; this.height = 0;
    this.style = makeStyle(); this.classList = makeClassList(this);
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v == null ? '' : v);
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
  getContext() { return ctxStub; }
  focus() {} blur() {} closest() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}
function makeEl(tag) { return new El(tag); }

const doc = new El('#document');
doc.getElementById = (id) => byId.get(id) || null;
doc.createElement = (tag) => makeEl(tag);
doc.documentElement = new El('html');
doc.body = new El('body');
doc.readyState = 'complete';
globalThis.document = doc;

const win = new El('#window');
win.innerWidth = 844; win.innerHeight = 390;             // 手机横屏（A2 自查基准）
win.navigator = { maxTouchPoints: 5, vibrate() {} };
win.AudioContext = undefined;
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

byId.set('hud', makeEl('div'));   // HUD 根（#hud）

/* ---------------- 镜像源码为 .mjs 并按 ESM 加载 ---------------- */
const CACHE = new URL('./.cache/', import.meta.url);
mkdirSync(CACHE, { recursive: true });
const NAMES = ['weapons', 'ui', 'icons'];
for (const name of NAMES) {
  let src = readSrc(`src/${name}.js`);
  src = src.replace(/from '(\.\/[^']+)\.js'/g, "from '$1.mjs'");
  writeFileSync(new URL(`./.cache/${name}.mjs`, import.meta.url), src);
}
const load = (name) => import(pathToFileURL(new URL(`./.cache/${name}.mjs`, import.meta.url).pathname).href);

const tpl = readSrc('index.template.html');

/* ---------------- 简化 CSS 级联计算器（只覆盖本测试关心的选择器形态） ---------------- */
function parseCssRules(css) {
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g; let m;
  while ((m = re.exec(css))) rules.push({ sel: m[1].trim(), props: m[2] });
  return rules;
}
/* 按规则出现顺序应用 display，模拟后写覆盖先写 */
function displayOf(rules, overlayClass, targetCls) {
  let disp = null;
  for (const r of rules) {
    if (!/display\s*:/.test(r.props)) continue;
    let hit = false;
    for (let part of r.sel.split(',')) {
      part = part.trim();
      if (part === '.' + targetCls) hit = true;                       // 形态：.scopeCircle
      const m2 = part.match(/^#scopeOverlay(\.optic-[a-z]+)\s+(?:svg\.)?\.([a-zA-Z]+)$/);
      if (m2 && String(overlayClass).includes(m2[1].slice(1)) && m2[2] === targetCls) hit = true; // 形态：#scopeOverlay.optic-x .cls
    }
    if (hit) { const dm = r.props.match(/display\s*:\s*([a-z]+)/); if (dm) disp = dm[1]; }
  }
  return disp;
}

/* ================================================================
 * ① ADS 全程 200 帧：vig/chroma/reticle 恒隐藏 + opticRig 恒挂枪
 * ================================================================ */
section('① ADS 200 帧：3D 镜内层恒隐藏 / opticRig 恒挂枪');
const icons = await load('icons');
const weapons = await load('weapons');
const uiM = await load('ui');

const vm = weapons.buildViewModel();
check('buildViewModel() 不抛错', !!vm);
const RIG_POS = { x: 0, y: 0.10, z: -0.10 };
let vigChromaReticleOK = true, rigOK = true, frame = 0;
function assertAdsInvariants() {
  frame++;
  for (const key of ['reddot', 'holo', 'acog', 'iron', 'sniper']) {
    const o = vm.optics[key];
    if (!o || !o.userData) continue;
    if (o.userData.vig && o.userData.vig.visible !== false) vigChromaReticleOK = false;
    if (o.userData.chroma && o.userData.chroma.visible !== false) vigChromaReticleOK = false;
    if (o.userData.reticle && o.userData.reticle.visible !== false) vigChromaReticleOK = false;
  }
  const p = vm.opticRig.position, s = vm.opticRig.scale;
  if (p.x !== RIG_POS.x || p.y !== RIG_POS.y || p.z !== RIG_POS.z || s.x !== 1 || s.y !== 1 || s.z !== 1) rigOK = false;
}
const wsR = new weapons.WeaponSystem(['ak47']);
wsR.setAds(true);
for (let i = 0; i < 100; i++) wsR.update(1 / 60, false), assertAdsInvariants();
wsR.setAds(false);                       // 中途关镜再开，覆盖完整 ADS 往返
for (let i = 0; i < 50; i++) wsR.update(1 / 60, false), assertAdsInvariants();
wsR.setAds(true);
for (let i = 0; i < 50; i++) wsR.update(1 / 60, false), assertAdsInvariants();
check(`ADS 往返 ${frame} 帧：vig/chroma/reticle visible 恒为 false（全部 5 种 optic）`, vigChromaReticleOK);
check('ADS 往返全程：opticRig.position 恒为创建值 (0,0.10,-0.10)', rigOK);
check('ADS 往返全程：opticRig.scale 恒为 1', vm.opticRig.scale.x === 1 && vm.opticRig.scale.y === 1 && vm.opticRig.scale.z === 1);
// 材质对象保留（其它引用不报错）
const rd = vm.optics.reddot;
check('vig/chroma/reticle 材质对象保留（userData 引用齐全）',
  !!rd.userData.vig && !!rd.userData.chroma && !!rd.userData.reticle);
// AWM sniper 路径（注意：WeaponSystem 构造函数硬编码 reset(['ak47'])，需显式 reset 切 AWM）
const wsAwm = new weapons.WeaponSystem(['awm']);
wsAwm.reset(['awm']);
check('AWM 显式 reset 后 wid=awm', wsAwm.wid === 'awm');
wsAwm.toggleScope();                     // AWM 狙击镜 scoped
let sniperOK = true;
for (let i = 0; i < 60; i++) { wsAwm.update(1 / 60, false); const o = vm.optics.sniper; if (o.userData.vig.visible || o.userData.chroma.visible || o.userData.reticle.visible) sniperOK = false; }
check('AWM scoped 60 帧：sniper optic vig/chroma/reticle 恒 false', sniperOK);
check('AWM scoped：opticRig 仍恒挂枪', vm.opticRig.position.x === 0 && vm.opticRig.position.y === 0.10 && vm.opticRig.position.z === -0.10);
// 枪托 ADS 隐藏逻辑保持 v1.3.0 行为
check('v1.3.0 保持：ADS 完成后枪托隐藏（不糊屏）', vm.models.ak47.stock.visible === false);
wsR.setAds(false);
for (let i = 0; i < 40; i++) wsR.update(1 / 60, false);
check('v1.3.0 保持：关镜后枪托恢复可见', vm.models.ak47.stock.visible === true);
// 镜片材质保持玻璃质感（lens 仍在，透明度/材质未被删除）
check('镜片 lens 材质保留（高金属低粗糙玻璃质感）', vm.ml.lens && vm.ml.lens.metalness === 0.7 && vm.ml.lens.roughness === 0.08);

/* ================================================================
 * ② 治疗轮盘：挂 body + position:fixed + 幂等
 * ================================================================ */
section('② 治疗轮盘层级（stacking context 修复）');
const hud = new uiM.HUD({ isMobile: true });
check('HUD 实例化不抛错', !!hud && !!hud.root);
let picked = null;
const items = [
  { id: 'bandage', name: '绷带', time: 2, count: 4, icon: 'bandage' },
  { id: 'medkit', name: '急救包', time: 3, count: 2, icon: 'medic' },
  { id: 'splint', name: '夹板', time: 3, count: 1, icon: 'bone' },
];
const wheel = hud.showMedicWheel(items, (id) => { picked = id; });
check('showMedicWheel 后轮盘 parentNode === document.body', wheel.parentNode === doc.body);
check('轮盘不再挂在 #hud 内（脱离其 stacking context）', wheel.parentNode !== hud.root);
check('轮盘 3 个按钮 + 点选回调正常', hud._medicWheelBtns.length === 3 && (() => { hud._medicWheelBtns[1].el.click(); return picked === 'medkit'; })());
check('点选后轮盘移除（parentNode === null）', hud._medicWheel === null && wheel.parentNode === null);
// 幂等：重复 show（先 hide 再建，不抛错、不残留）
let wheel2 = null;
try { hud.showMedicWheel(items, null); wheel2 = hud.showMedicWheel(items, null); } catch (e) { console.log('       重复 show 抛错: ' + e.message); }
check('showMedicWheel 幂等（连续两次不抛错、单实例挂 body）', !!wheel2 && wheel2.parentNode === doc.body &&
  doc.body.children.filter((c) => c.className === 'medicWheel').length === 1);
hud.hideMedicWheel(); hud.hideMedicWheel();
check('hideMedicWheel 幂等（重复调用安全）', hud._medicWheel === null);
// CSS 断言：fixed 定位 + z-index 62 + 按钮 pointer-events:auto
const wheelRule = tpl.match(/\.medicWheel\s*\{[^}]*\}/);
check('.medicWheel 规则存在', !!wheelRule);
check('.medicWheel position: fixed（挂 body 后压过 #touchUI(55)）', !!wheelRule && /position:\s*fixed/.test(wheelRule[0]));
check('.medicWheel z-index: 62 保持', !!wheelRule && /z-index:\s*62/.test(wheelRule[0]));
check('.medicOpt 保持 pointer-events: auto', /#?\.medicOpt[^{}]*\{[^}]*pointer-events:\s*auto/.test(tpl));
check('#lookZone 仍为 pointer-events:auto（触屏视角区不动）', /#lookZone\s*\{[^}]*pointer-events:\s*auto/.test(tpl));

/* ================================================================
 * ③ scopeOverlay 分级：CSS 级联计算 + ui.js 切类行为
 * ================================================================ */
section('③ #scopeOverlay 分级（黑圈挖洞仅狙击/ACOG）');
const rules = parseCssRules(tpl);
const circleBase = tpl.match(/\.scopeCircle\s*\{[^}]*\}/);
check('.scopeCircle 基础规则默认 display:none', !!circleBase && /display:\s*none/.test(circleBase[0]));
check('.scopeCircle 全屏挖洞 box-shadow(300vmax) 保留在基础规则中', !!circleBase && /300vmax/.test(circleBase[0]));
const acogRule = tpl.match(/#scopeOverlay\.optic-acog \.scopeCircle\s*\{[^}]*\}/);
check('optic-acog 黑圈弱化版存在（阴影 alpha≈0.55）', !!acogRule && /display:\s*block/.test(acogRule[0]) && /rgba\(2,3,5,\s*0\.55\)/.test(acogRule[0]));
const snRule = tpl.match(/#scopeOverlay\.optic-sniper \.scopeCircle\s*\{[^}]*\}/);
check('optic-sniper 黑圈全量版存在', !!snRule && /display:\s*block/.test(snRule[0]));
const disp = (cls, t) => displayOf(rules, cls, t);
check('optic-iron   : scopeCircle=none（1× 无全屏黑圈）', disp('optic-iron', 'scopeCircle') === 'none');
check('optic-reddot : scopeCircle=none / srRedDot=block（居中小红点）', disp('optic-reddot', 'scopeCircle') === 'none' && disp('optic-reddot', 'srRedDot') === 'block');
check('optic-reddot : 无十字/密位/黑边框（不混用狙击分划）', disp('optic-reddot', 'srCross') !== 'block' && disp('optic-reddot', 'srMils') !== 'block' && disp('optic-reddot', 'srEdge') !== 'block');
check('optic-holo   : scopeCircle=none / srHolo=block（圈点）', disp('optic-holo', 'scopeCircle') === 'none' && disp('optic-holo', 'srHolo') === 'block');
check('optic-acog   : scopeCircle=block / srCross+srMils=block（十字+密位）', disp('optic-acog', 'scopeCircle') === 'block' && disp('optic-acog', 'srCross') === 'block' && disp('optic-acog', 'srMils') === 'block');
check('optic-sniper : scopeCircle=block / srEdge+srCross+srDot+srMils=block（全套）',
  disp('optic-sniper', 'scopeCircle') === 'block' && disp('optic-sniper', 'srEdge') === 'block' &&
  disp('optic-sniper', 'srCross') === 'block' && disp('optic-sniper', 'srDot') === 'block' && disp('optic-sniper', 'srMils') === 'block');
check('.scopeVignette 保留（1× 弱边缘渐晕仍可用）', /\.scopeVignette\s*\{[^}]*\}/.test(tpl));

/* ---- ui.js 行为：setScope / _applyOpticScope / cf:ads(optic) ---- */
store.set('cf_optic', 'reddot');
hud.setScope(true);
check('setScope(true) 显示 overlay 且按 cf_optic 切类 optic-reddot',
  hud.el.scopeOverlay.style.display === 'block' && hud.el.scopeOverlay.className === 'optic-reddot');
doc.dispatchEvent(new CEvt('cf:ads', { detail: { on: true, optic: 'sniper', mag: 8 } }));
check('cf:ads(optic:sniper) 事件驱动切类 optic-sniper（AWM 固定镜）', hud.el.scopeOverlay.className === 'optic-sniper');
hud.setScope(false);
check('setScope(false) 隐藏 overlay 且不清类', hud.el.scopeOverlay.style.display === 'none' && hud.el.scopeOverlay.className === 'optic-sniper');
hud._applyOpticScope('acog');
check('_applyOpticScope(acog) 显式传参切类', hud.el.scopeOverlay.className === 'optic-acog');
store.set('cf_optic', 'holo');
hud._applyOpticScope();
check('localStorage cf_optic=holo 时回退读取生效', hud.el.scopeOverlay.className === 'optic-holo');
hud._applyOpticScope('__bad__');
check('_applyOpticScope 非法 opticId 回退 cf_optic（不产生无效类）', hud.el.scopeOverlay.className === 'optic-holo');
doc.dispatchEvent(new CEvt('cf:ads', { detail: { on: false, optic: 'reddot' } }));
check('cf:ads(optic:reddot) 关镜事件也按 optic 切类（game.js 契约兼容）', hud.el.scopeOverlay.className === 'optic-reddot');
store.set('cf_optic', 'reddot');

/* ================================================================
 * ④ v1.3.0 契约不回归（静态 + 状态机往返）
 * ================================================================ */
section('④ v1.3.0 契约不回归');
const FIELDS = ['root', 'gun', 'scope', 'knife', 'nade', 'flash', 'armL', 'armR', 'models', 'mags', 'muzzles', 'env'];
check('buildViewModel 返回字段齐全', FIELDS.every((f) => vm[f] !== undefined && vm[f] !== null));
check('新增字段 gunRig/opticRig/optics/armsRig/armRrig/armLrig/muzzlePL/ml 保留',
  ['gunRig', 'opticRig', 'optics', 'armsRig', 'armRrig', 'armLrig', 'muzzlePL', 'ml'].every((f) => vm[f] !== undefined));
for (const wid of ['ak47', 'm4a1', 'awm', 'mp5']) {
  const c = vm.models[wid] ? vm.models[wid].partCount : -1;
  check(`${wid} 结构件 partCount = ${c} >= 25`, c >= 25);
}
vm.root.updateMatrixWorld(true);
const br = new THREE.Box3().setFromObject(vm.armRrig.group);
const bl = new THREE.Box3().setFromObject(vm.armLrig.group);
check('手臂绑定不动（右手在右侧 x>0.12、双手在下半屏 y<-0.1）',
  br.min.x > 0.12 && bl.min.x > 0.12 && br.max.y < -0.1 && bl.max.y < -0.1);
const ws4 = new weapons.WeaponSystem(['ak47']);
let smOK = true, smErr = '';
try {
  ws4.startReload();                                   // 换弹
  for (let i = 0; i < 140; i++) ws4.update(1 / 60, i % 2 === 0);
  const reloaded = ws4.state === 'idle' && ws4.ammo.ak47.mag === 30;
  ws4.switchSlot(2);                                   // 切枪
  for (let i = 0; i < 30; i++) ws4.update(1 / 60, false);
  const switched = ws4.state === 'idle' && ws4.wid === 'mp5';
  ws4.setAds(true);                                    // 开镜
  for (let i = 0; i < 20; i++) ws4.update(1 / 60, false);
  ws4.startReload();                                   // scoped/ads 下换弹被拒（v1.3.0 行为）……
  ws4.setAds(false);
  if (!reloaded || !switched) smOK = false;
} catch (e) { smOK = false; smErr = String((e && e.stack) || e); }
check('换弹/切枪/开镜状态机 140+30+20 帧往返正常' + (smErr ? '（' + smErr.split('\n')[0] + '）' : ''), smOK);
check('事件监听链全程零异常（' + eventErrors.length + ' 处）', eventErrors.length === 0);
check('模板仍含 /*__BUNDLE__*/ 占位符', tpl.includes('/*__BUNDLE__*/'));
check('模板保留 opticSelect（瞄具设置入口不动）', /id="opticSelect"[^>]*data-v="reddot"/.test(tpl));

/* ---------------- 结果 ---------------- */
console.log('\n================================================');
console.log(`结果: ${pass} 通过, ${fail} 失败`);
console.log('================================================');
process.exit(fail > 0 ? 1 : 0);
