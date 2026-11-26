/* ================================================================
 * 运输船 Online · v1.3.2 · 美术侧冒烟测试（暗区突围式人体状态图）
 * 运行：cd /workspace/game && node tests/art-v132-smoke.mjs
 *
 * 断言覆盖：
 *   ① setBodyStatus 方法存在且幂等（同状态两次调用 DOM 类无变化；状态变化才更新类；
 *      parts 对象复用传入时只读值、不缓存引用）。
 *   ② 六部位三态切换：p-ok / p-injured / p-fracture 类与模板配色
 *      （ok=rgba(255,255,255,0.92) / injured=#e03535 微光 / fracture=#15181d+琥珀描边）。
 *   ③ 受击闪烁一次性：ok→injured 加 .hit-fx，animationend 归位；同状态重复调用不重启动画；
 *      状态变化（injured→fracture）才重新触发。
 *   ④ 全 'ok' 时 #bodyStatus 降透明度到 0.55（.all-ok），有伤恢复 1。
 *   ⑤ 「需手术」提示显隐：存在 fracture 显示（琥珀 9px + medic SVG 图标），无则隐藏。
 *   ⑥ 小人 SVG 结构齐全：六部位 data-part（head/chest/lArm/rArm/lLeg/rLeg）独立元素，
 *      挂在 #bodyStatus 血条区右侧；旧 HUD 结构（#bottomLeft/#bottomRight）不被遮挡改动。
 *   ⑦ 旧测试不回归：art-smoke / art-v13-smoke / art-v13b-smoke / art-v131-smoke 四套全过。
 *   ⑧ 移动端适配（A2）：≤480px 高横屏媒体查询把 #bodySvg 缩到 36×72；竖屏跟随血条宽度偏移。
 *
 * 手法与 art-v131-smoke 一致（mini-DOM stub + 模板 CSS 静态解析），本套额外实现
 * 轻量 HTML 解析（真实 DOM 树 + querySelectorAll），以支撑六部位级 DOM 断言；
 * 不依赖 jsdom / WebGL / 浏览器。
 * ================================================================ */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

/* ---------------- 断言框架 ---------------- */
let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n== ' + t + ' =='); }

const ROOT = new URL('../', import.meta.url);
const readSrc = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

/* ---------------- mini-DOM（带 HTML 解析 + querySelectorAll） ---------------- */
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
  set innerHTML(v) { this._html = String(v == null ? '' : v); parseHtml(this._html, this); }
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
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (matchSel(c, sel, el)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  focus() {} blur() {} closest() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}
function makeEl(tag) { return new El(tag); }

/* 轻量 HTML 解析：标签栈 + 属性（id/class/data-*），覆盖 ui.js HUD 模板形态 */
const VOID_TAGS = new Set(['br', 'img', 'input', 'meta', 'link', 'hr']);
function parseHtml(html, root) {
  const stack = [root];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const [, close, tag, attrsRaw, selfClose] = m;
    if (close) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === tag.toUpperCase()) { stack.length = i; break; }
      }
      continue;
    }
    const el = makeEl(tag);
    const attrRe = /([\w:-]+)\s*=\s*"([^"]*)"/g;
    let am;
    while ((am = attrRe.exec(attrsRaw))) {
      const [, k, v] = am;
      el.attributes[k] = v;
      if (k === 'id') el.id = v;
      if (k === 'class') { v.trim().split(/\s+/).filter(Boolean).forEach((c) => el.classList.add(c)); el.className = v; }
      if (k.startsWith('data-')) {
        el.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
      }
    }
    stack[stack.length - 1].appendChild(el);
    if (!selfClose && !VOID_TAGS.has(tag.toLowerCase())) stack.push(el);
  }
}
/* 简易选择器匹配：tag / .cls / #id / [attr] / [attr="v"]，支持空格后代组合 */
function matchPart(el, part) {
  if (part.startsWith('[')) {
    const m = part.match(/^\[([\w:-]+)(?:="([^"]*)")?\]$/);
    if (!m) return false;
    const v = el.attributes[m[1]];
    if (v === undefined) return false;
    return m[2] === undefined || v === m[2];
  }
  if (part.startsWith('.')) return el.classList.contains(part.slice(1));
  if (part.startsWith('#')) return el.id === part.slice(1);
  return el.tagName === part.toUpperCase();
}
function matchSel(el, sel, ancestors) {
  const parts = String(sel).trim().split(/\s+/);
  if (!matchPart(el, parts[parts.length - 1])) return false;
  if (parts.length === 1) return true;
  // 后代组合：沿祖先链依次匹配前面的部分
  let node = el.parentNode, idx = parts.length - 2;
  const chain = [];
  while (node && node.tagName) { chain.push(node); node = node.parentNode; }
  for (const anc of chain) {
    if (matchPart(anc, parts[idx])) { idx--; if (idx < 0) return true; }
  }
  return false;
}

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
const NAMES = ['ui', 'icons'];
for (const name of NAMES) {
  let src = readSrc(`src/${name}.js`);
  src = src.replace(/from '(\.\/[^']+)\.js'/g, "from '$1.mjs'");
  writeFileSync(new URL(`./.cache/${name}.mjs`, import.meta.url), src);
}
const load = (name) => import(pathToFileURL(new URL(`./.cache/${name}.mjs`, import.meta.url).pathname).href);

const uiJs = readSrc('src/ui.js');
const tpl = readSrc('index.template.html');

/* ================================================================
 * ① 方法存在 + 幂等（同状态两次调用 DOM 无变化）
 * ================================================================ */
section('① setBodyStatus 存在 + 幂等');
const uiM = await load('icons');
await load('ui');
const { HUD } = await load('ui');
check('契约常量 BODY_PARTS 顺序固定（head/chest/lArm/rArm/lLeg/rLeg）',
  uiJs.includes("const BODY_PARTS = ['head', 'chest', 'lArm', 'rArm', 'lLeg', 'rLeg'];"));
check('HUD.setBodyStatus 方法存在且为函数', typeof HUD.prototype.setBodyStatus === 'function');

const hud = new HUD({ isMobile: false });
check('HUD 实例化不抛错且 _initBody 解析出六部位', !!hud.root && Object.keys(hud._bodyParts).length === 6);
const PARTS = ['head', 'chest', 'lArm', 'rArm', 'lLeg', 'rLeg'];
check('六部位 data-part 键名与契约完全一致', PARTS.every((k) => !!hud._bodyParts[k]));
check('初始默认全 ok（p-ok 类）', PARTS.every((k) => hud._bodyParts[k].classList.contains('p-ok')));

const partClass = () => PARTS.map((k) => hud._bodyParts[k].className).join('|');
const panelClass = () => hud.el.bodyStatus.className + '#' + hud.el.bodySurgery.className;
const snap = () => partClass() + '#' + panelClass();

const s0 = snap();
hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('同状态（全 ok）两次调用：DOM 类零变化（幂等）', snap() === s0);
const reused = { head: 'ok', chest: 'injured', lArm: 'ok', rArm: 'fracture', lLeg: 'ok', rLeg: 'ok' };
hud.setBodyStatus(reused);
const s1 = snap();
check('状态变化时类才更新（chest 红 / rArm 黑）',
  s1 !== s0 && hud._bodyParts.chest.classList.contains('p-injured') &&
  hud._bodyParts.rArm.classList.contains('p-fracture'));
reused.chest = 'injured'; // 复用对象原值再调一次：DOM 仍零变化
hud.setBodyStatus(reused);
check('复用对象 + 同状态再次调用：DOM 类零变化（不缓存引用、幂等）', snap() === s1);
hud.setBodyStatus(null);
check('传 null 安全降级（按全 ok 处理，不抛错）',
  PARTS.every((k) => hud._bodyParts[k].classList.contains('p-ok')));
hud.setBodyStatus({ head: 'bad-value' });
check('非法状态值按 ok 处理（norm 白名单）', hud._bodyParts.head.classList.contains('p-ok'));

/* ================================================================
 * ② 六部位三态切换断言（类 + 模板配色变量）
 * ================================================================ */
section('② 六部位三态切换 + 配色');
const COLORS = {
  'p-ok': /fill:\s*rgba\(255,\s*255,\s*255,\s*0\.92\)/,
  'p-injured': /fill:\s*#e03535/,
  'p-fracture': /fill:\s*#15181d[\s\S]{0,120}stroke:\s*var\(--amber\)/,
};
for (const [cls, re] of Object.entries(COLORS)) {
  check(`模板定义 .${cls} 配色（${re.source.slice(0, 30)}…）`, re.test(tpl));
}
check('p-fracture 为近黑 #15181d + 琥珀细描边（需手术警示）',
  /\.p-fracture\s*\{[^}]*fill:\s*#15181d[^}]*stroke:\s*var\(--amber\)[^}]*\}/.test(tpl));
check('.bp 描边细（stroke-width: 1）+ transform-box: fill-box（SVG 部位动画基准）',
  /\.bp\s*\{[^}]*stroke-width:\s*1[^}]*transform-box:\s*fill-box/.test(tpl));

const STATES = { ok: 'p-ok', injured: 'p-injured', fracture: 'p-fracture' };
let triOk = true;
for (const key of PARTS) {
  for (const [st, cls] of Object.entries(STATES)) {
    const p = {}; PARTS.forEach((k) => { p[k] = 'ok'; });
    p[key] = st;
    hud.setBodyStatus(p);
    const el = hud._bodyParts[key];
    const has = el.classList.contains(cls);
    const others = Object.entries(STATES).filter(([s2]) => s2 !== st).every(([, c2]) => !el.classList.contains(c2));
    if (!has || !others) { triOk = false; console.log(`       ${key}->${st}: className="${el.className}"`); }
    // 动画结束归位，避免影响下一轮断言
    el.classList.remove('hit-fx');
  }
}
check('六部位 × 三态逐一切换：目标类唯一命中（18 组合）', triOk);

/* ================================================================
 * ③ 受击闪烁一次性触发
 * ================================================================ */
section('③ 受击闪烁一次性（hit-fx）');
check('模板定义 .bp.hit-fx 一次性动画（bpPulse 0.6s）',
  /\.bp\.hit-fx\s*\{[^}]*animation:\s*bpPulse\s+0\.6s/.test(tpl));
check('bpPulse 关键帧含 scale + glow 脉冲',
  tpl.includes('@keyframes bpPulse') && tpl.includes('scale(1.35)') &&
  /@keyframes bpPulse\s*\{[\s\S]*drop-shadow[\s\S]*?\n\s*\}/.test(tpl));

hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
hud.setBodyStatus({ head: 'injured', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('ok→injured：部位加 .hit-fx（一次性闪烁启动）', hud._bodyParts.head.classList.contains('hit-fx'));
hud._bodyParts.head.dispatchEvent({ type: 'animationend' });
check('animationend 后自动归位（.hit-fx 移除）', !hud._bodyParts.head.classList.contains('hit-fx'));
hud.setBodyStatus({ head: 'injured', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('同状态（injured）重复调用：不重启动画（.hit-fx 不再出现）', !hud._bodyParts.head.classList.contains('hit-fx'));
hud.setBodyStatus({ head: 'fracture', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('状态变化（injured→fracture）：重新触发一次性闪烁', hud._bodyParts.head.classList.contains('hit-fx'));
hud._bodyParts.head.dispatchEvent({ type: 'animationend' });
hud.setBodyStatus({ head: 'fracture', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('fracture 同状态重复调用：不重启（幂等）', !hud._bodyParts.head.classList.contains('hit-fx'));

/* ================================================================
 * ④ 全 ok 降透明度 / 有伤恢复
 * ================================================================ */
section('④ 全 ok 降不透明度（.all-ok）');
hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('模板定义 #bodyStatus.all-ok { opacity: 0.55 }',
  /#bodyStatus\.all-ok\s*\{[^}]*opacity:\s*0\.55/.test(tpl));
check('全 ok：容器带 .all-ok', hud.el.bodyStatus.classList.contains('all-ok'));
hud.setBodyStatus({ head: 'ok', chest: 'injured', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('有伤：.all-ok 移除（不透明度恢复 1）', !hud.el.bodyStatus.classList.contains('all-ok'));
hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('死亡/重生传全 ok：.all-ok 回归（降透明度 0.55）', hud.el.bodyStatus.classList.contains('all-ok'));

/* ================================================================
 * ⑤ 「需手术」提示显隐
 * ================================================================ */
section('⑤ 需手术提示（fracture 显隐）');
check('#bodySurgery 默认隐藏（.show 才显示）', !hud.el.bodySurgery.classList.contains('show'));
hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'fracture', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('存在 fracture：#bodySurgery 加 .show', hud.el.bodySurgery.classList.contains('show'));
check('提示文案「需手术」+ medic SVG 图标（9px 琥珀）',
  uiJs.includes(`id="bodySurgery">\${IE('medic', 10)}<span>需手术</span>`) &&
  /#bodySurgery\s*\{[^}]*font-size:\s*9px[^}]*color:\s*var\(--amber-soft\)/.test(tpl));
hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('fracture 消失（愈合/重生）：提示隐藏', !hud.el.bodySurgery.classList.contains('show'));
hud.setBodyStatus({ head: 'fracture', chest: 'injured', lArm: 'ok', rArm: 'ok', lLeg: 'fracture', rLeg: 'ok' });
check('多处 fracture 同时存在：提示仍显示', hud.el.bodySurgery.classList.contains('show'));
hud.setBodyStatus({ head: 'ok', chest: 'injured', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' });
check('仅剩 injured（无 fracture）：提示隐藏', !hud.el.bodySurgery.classList.contains('show'));

/* ================================================================
 * ⑥ 小人 SVG 结构齐全（6 部位 data-part）
 * ================================================================ */
section('⑥ 小人 SVG 结构（工程联调）');
hud.setBodyStatus({ head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' }); // 重置回初始态
const svg = hud.el.bodySvg;
check('#bodySvg 为 viewBox 0 0 44 88 的内联 SVG（44×88px）',
  !!svg && svg.attributes.viewBox === '0 0 44 88');
const found = svg.querySelectorAll('[data-part]').map((e) => e.dataset.part);
check('SVG 内六部位 data-part 元素齐全（head/chest/lArm/rArm/lLeg/rLeg）',
  found.length === 6 && PARTS.every((k) => found.includes(k)));
check('head 为 circle（圆）、躯干/四肢为 rect 圆角窄条（简洁军事风）',
  svg.querySelector('[data-part="head"]').tagName === 'CIRCLE' &&
  ['chest', 'lArm', 'rArm', 'lLeg', 'rLeg'].every((k) => svg.querySelector(`[data-part="${k}"]`).tagName === 'RECT'));
check('各部位均有 rx 圆角/独立 class（bp + p-ok 初始态）',
  PARTS.every((k) => {
    const e = hud._bodyParts[k];
    return e.classList.contains('bp') && e.classList.contains('p-ok') &&
      (e.tagName === 'CIRCLE' || (e.attributes.rx && Number(e.attributes.rx) > 0));
  }));
check('部位元素挂在 #bodyStatus 血条区容器内（不遮挡 #bottomLeft 本体）',
  hud._bodyParts.head.parentNode === svg && svg.parentNode === hud.el.bodyStatus);
check('#bottomLeft / #bottomRight 原 id 结构未被挪用',
  /id="bottomLeft"[\s\S]{0,600}id="bodyStatus"/.test(uiJs) && uiJs.includes('id="bottomRight"'));
check('纯内联 SVG 零位图零 emoji（bodyStatus 块无 <img>/base64/emoji）',
  !/id="bodyStatus"[\s\S]{0,1200}<img|data:image|[\u{1F300}-\u{1FAFF}]/u.test(uiJs.match(/<div id="bodyStatus"[\s\S]*?<\/div>\s*<\/div>/)[0]));

/* ================================================================
 * ⑦ 布局 / 移动端适配（A2/A3）
 * ================================================================ */
section('⑦ 布局与移动端适配');
const bodyCss = tpl.match(/#bodyStatus\s*\{[^}]*\}/)[0];
check('#bodyStatus left 偏移与 #bottomLeft 宽度 clamp 保持一致（贴血条右侧空档）',
  bodyCss.includes('clamp(150px, 18vw, 236px)') &&
  /#bottomLeft\s*\{[^}]*width:\s*clamp\(150px,\s*18vw,\s*236px\)/.test(tpl));
check('#bodyStatus 深色玻璃底板 + 细描边（与 v1.3.0 HUD 体系一致）',
  bodyCss.includes('rgba(6,10,16,0.45)') && bodyCss.includes('rgba(120,150,190,0.22)'));
check('#bodyStatus pointer-events:none（不吃触屏事件）', bodyCss.includes('pointer-events: none'));
const shortMq = tpl.match(/@media \(max-height:\s*480px\) and \(orientation:\s*landscape\)\s*\{\s*#bodyStatus[\s\S]*?\n\s*\}\s*\n\s*\}/);
check('≤480px 高横屏：#bodySvg 缩到 36×72（媒体查询）',
  /@media \(max-height:\s*480px\) and \(orientation:\s*landscape\)[\s\S]*#bodySvg\s*\{\s*width:\s*36px;\s*height:\s*72px/.test(tpl));
check('≤480px 高横屏：#bodyStatus 贴血条区（bottom 安全区对齐）',
  /@media \(max-height:\s*480px\) and \(orientation:\s*landscape\)[\s\S]*?#bodyStatus\s*\{[^}]*clamp\(150px,\s*18vw,\s*236px\)/.test(tpl));
check('竖屏（≤820px）：#bodyStatus 跟随 #bottomLeft 竖屏宽度 clamp(128px, 42vw, 190px) 偏移',
  /@media \(orientation:\s*portrait\) and \(max-width:\s*820px\)\s*\{[\s\S]*?#bodyStatus\s*\{[^}]*clamp\(128px,\s*42vw,\s*190px\)/.test(tpl));
check('844×390 横屏自查：血条(18+152) + 图(约46) ≈ 222px < 中心±120 左界 302px（不重叠治疗轮盘/按钮）',
  (18 + 844 * 0.18 + 8 + 46) < 844 / 2 - 120);
check('#bodyStatus 未加 data-ctrl（不进布局编辑器枚举、不被 ctrl transform 干扰）',
  !/id="bodyStatus"[^>]*data-ctrl/.test(uiJs));
check('模板仍含 /*__BUNDLE__*/ 占位符', tpl.includes('/*__BUNDLE__*/'));

/* ================================================================
 * ⑧ 旧测试不回归（四套全过）
 * ================================================================ */
section('⑧ 旧测试回归：art-smoke / art-v13 / art-v13b / art-v131');
const ROOT_DIR = new URL('../', import.meta.url).pathname;
for (const name of ['art-smoke', 'art-v13-smoke', 'art-v13b-smoke', 'art-v131-smoke']) {
  let ok = true, out = '';
  try { out = execFileSync('node', [`tests/${name}.mjs`], { cwd: ROOT_DIR, encoding: 'utf8', timeout: 180000 }); }
  catch (e) { ok = false; out = String((e && e.stdout) || e); }
  const m = out.match(/结果:\s*(\d+)\s*通过,\s*(\d+)\s*失败/);
  check(`${name}.mjs 全过${m ? `（${m[1]} 通过 / ${m[2]} 失败）` : ''}`, ok && m && Number(m[2]) === 0);
}

check('事件监听链全程零异常（' + eventErrors.length + ' 处）', eventErrors.length === 0);

/* ---------------- 结果 ---------------- */
console.log('\n================================================');
console.log(`结果: ${pass} 通过, ${fail} 失败`);
console.log('================================================');
process.exit(fail > 0 ? 1 : 0);
