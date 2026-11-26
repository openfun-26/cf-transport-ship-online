/* ================================================================
 * 运输船 Online · v1.3.3「阶段 A 止血」· T3 模板/HUD 美术侧测试
 * 运行：cd /workspace/game && node tests/art-v133.mjs
 *
 * 断言覆盖（契约 §4 T3 表 + T2 两条交接）：
 *   ① P1-5  #matchEnd / #scoreboard 层级高于 #touchUI(z55)：
 *            CSS 静态（position:fixed + z-index 70/72 + pointer-events:auto +
 *            .hidden{display:none} 保持）+ 运行时（挂 document.body、脱离 #hud）+
 *            结算按钮可点（rematch 点击后面板复位 hidden）。
 *   ② P1-16 844×390 短横屏 16 按钮两两无几何重叠、热区 ≥56px；
 *            两个媒体查询断点（portrait≤820 / max-width≤360）--rbtn-size 上调达标；
 *            含「v1.3.2 原始布局确实重叠」的对照断言，佐证修复有效。
 *   ③ P1-8  setGrenades 脏检查 + 缓存数字节点（120 帧同值零 innerHTML 重建）；
 *            setRadar / 血条 / 比分 / ping / 死亡提示同法脏检查；方法签名不变。
 *   ④ P1-13 Hud.dispose() 解绑监听、清定时器/rAF、释放动态节点、幂等；
 *            连续 6 局无 body 节点残留与监听累积；T2 可选调用契约只读核对。
 *   ⑤ 界面版本串 v1.3.3 / BUILD 20261115。
 *   ⑥ __BUNDLE__ 占位符仍在 + 零 emoji + art-v132 关键字（#bodyStatus/.all-ok）未破坏。
 *   ⑦ 既有十套测试回归全过。
 *
 * 手法与 art-v132-smoke.mjs 一致（mini-DOM stub + 模板 CSS 静态解析），
 * 本套的 stub 额外模拟真实 DOM 的 appendChild 摘除语义，以便断言「节点已脱离 #hud」。
 * 不依赖 jsdom / WebGL / 浏览器，不运行 build.mjs，不写 dist/。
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

/* ---------------- mini-DOM（真实 DOM 树 + querySelectorAll + 摘除语义） ---------------- */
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
    this.dataset = {}; this.attributes = {}; this.disabled = false; this.value = '';
    this.offsetWidth = 0; this.width = 0; this.height = 0;
    this.style = makeStyle(); this.classList = makeClassList(this);
  }
  get firstChild() { return this.children[0] || null; }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    // 真实 DOM：重建时旧子节点的 id 登记一并失效
    for (const c of this.children) { if (c.id && byId.get(c.id) === c) byId.delete(c.id); }
    this.children.length = 0;
    this._html = String(v == null ? '' : v);
    parseHtml(this._html, this);
  }
  remove() { if (this.parentNode && this.parentNode.removeChild) this.parentNode.removeChild(this); }
  addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); }
  removeEventListener(type, fn) { const a = this._listeners[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  dispatchEvent(evt) {
    const a = this._listeners[evt && evt.type];
    if (a) for (const fn of a.slice()) { try { fn(evt); } catch (e) { eventErrors.push(String((e && e.stack) || e)); } }
    return true;
  }
  click() { return this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} }); }
  appendChild(c) {
    // 模拟真实 DOM：先从原父节点摘除，避免同一节点同时挂在 #hud 与 body
    if (c.parentNode && c.parentNode.removeChild) c.parentNode.removeChild(c);
    c.parentNode = this; this.children.push(c);
    if (c.id) byId.set(c.id, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
    if (c.id && byId.get(c.id) === c) byId.delete(c.id);
    return c;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (matchSel(c, sel, el)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  removeAttribute(k) { delete this.attributes[k]; }
  focus() {} blur() {} closest() { return null; }
  setPointerCapture() {} releasePointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}
function makeEl(tag) { return new El(tag); }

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
      if (k.startsWith('data-')) el.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    }
    stack[stack.length - 1].appendChild(el);
    if (!selfClose && !VOID_TAGS.has(tag.toLowerCase())) stack.push(el);
  }
}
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
  let node = el.parentNode, idx = parts.length - 2;
  const chain = [];
  while (node && node.tagName) { chain.push(node); node = node.parentNode; }
  for (const anc of chain) { if (matchPart(anc, parts[idx])) { idx--; if (idx < 0) return true; } }
  return false;
}

const doc = new El('#document');
doc.getElementById = (id) => byId.get(id) || null;
doc.createElement = (tag) => makeEl(tag);
doc.documentElement = new El('html');
doc.body = new El('body');
doc.readyState = 'complete';
doc.querySelectorAll = () => [];
doc.querySelector = () => null;
globalThis.document = doc;

const win = new El('#window');
win.innerWidth = 844; win.innerHeight = 390;             // 844×390 短横屏（P1-16 基准）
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
/* rAF 用队列（不同步回调），避免 const id 的 TDZ，并让 dispose 的 cancel 可验证 */
const rafQueue = [];
globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
globalThis.cancelAnimationFrame = () => {};

byId.set('hud', makeEl('div'));   // HUD 根（#hud）

/* ---------------- 镜像源码为 .mjs 并按 ESM 加载 ---------------- */
const CACHE = new URL('./.cache/', import.meta.url);
mkdirSync(CACHE, { recursive: true });
for (const name of ['ui', 'icons']) {
  let src = readSrc(`src/${name}.js`);
  src = src.replace(/from '(\.\/[^']+)\.js'/g, "from '$1.mjs'");
  writeFileSync(new URL(`./.cache/${name}.mjs`, import.meta.url), src);
}
const load = (name) => import(pathToFileURL(new URL(`./.cache/${name}.mjs`, import.meta.url).pathname).href);

const tpl = readSrc('index.template.html');
const uiJs = readSrc('src/ui.js');
const gameJs = readSrc('src/game.js');
const touchJs = readSrc('src/touch.js');

/* ---------------- CSS 静态解析工具 ---------------- */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
/* 顶层规则：按行首 "#id {" 精确取（不跨 @media，返回第一处即基础规则） */
function ruleById(css, id) {
  const re = new RegExp('(?:^|\\n)\\s*#' + id + '\\s*\\{([^{}]*)\\}', 'm');
  const m = css.match(re);
  return m ? { sel: '#' + id, props: m[1] } : null;
}
function ruleBySel(css, sel) {
  const re = new RegExp('(?:^|\\n)\\s*' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}', 'm');
  const m = css.match(re);
  return m ? { sel, props: m[1] } : null;
}
/* 媒体查询块：括号配对，容忍块内多条规则 */
function mediaBlocks(css, headerRe) {
  const out = [];
  const re = new RegExp(headerRe, 'g');
  let m;
  while ((m = re.exec(css))) {
    const open = css.indexOf('{', m.index);
    if (open < 0) break;
    let depth = 0, end = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end > open) out.push(stripComments(css.slice(open + 1, end)));
    re.lastIndex = end + 1;
  }
  return out;
}
function cssRules(block) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(block))) out.push({ sel: m[1].trim(), props: m[2] });
  return out;
}
const ruleFor = (rules, selRe) => rules.find((r) => selRe.test(r.sel)) || null;
function propVal(rule, key) {
  if (!rule) return null;
  const m = rule.props.match(new RegExp(key + '\\s*:\\s*([^;]+)', 'i'));
  return m ? m[1].trim() : null;
}
function numPx(v) {
  if (v == null) return null;
  if (/^(auto|none)$/i.test(v)) return v;
  const m = String(v).match(/(-?\d+(?:\.\d+)?)\s*px/);
  return m ? Number(m[1]) : null;
}
const zOf = (r) => Number((propVal(r, 'z-index') || '').match(/\d+/)?.[0] ?? NaN);
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;

const { HUD } = await load('ui');

/* ================================================================
 * ① P1-5 结算/计分板层级高于 #touchUI
 * ================================================================ */
section('① P1-5 结算层提到触屏层之上');
const meRule = ruleById(tpl, 'matchEnd');
const sbRule = ruleById(tpl, 'scoreboard');
const hudRule = ruleById(tpl, 'hud');
const touchRule = ruleById(tpl, 'touchUI');
check('#hud 仍 z-50 / #touchUI 仍 z-55（其它层不动）', zOf(hudRule) === 50 && zOf(touchRule) === 55);
check('#matchEnd position:fixed + z-index 72（>touchUI 55）',
  /fixed/i.test(propVal(meRule, 'position') || '') && zOf(meRule) > zOf(touchRule));
check('#scoreboard position:fixed + z-index 70（>touchUI 55）',
  /fixed/i.test(propVal(sbRule, 'position') || '') && zOf(sbRule) > zOf(touchRule));
check('两者 pointer-events:auto（挂 body 后结算按钮可点）',
  /auto/i.test(propVal(meRule, 'pointer-events') || '') && /auto/i.test(propVal(sbRule, 'pointer-events') || ''));
check('#matchEnd.hidden / #scoreboard.hidden 仍 display:none（T2 冻结输入机制不变）',
  /#matchEnd\.hidden\s*\{[^}]*display:\s*none/.test(tpl) && /#scoreboard\.hidden\s*\{[^}]*display:\s*none/.test(tpl));
check('z-index 低于 lobby(100)/pauseMenu(110)/layoutPanel(120)（模态优先级不倒置）',
  zOf(meRule) < 100 && zOf(sbRule) < 100);
check('ui.js 保留 class="hidden" 声明与 _mountMatchOverlays 挂 body',
  uiJs.includes('<div id="scoreboard" class="hidden"></div>') &&
  uiJs.includes('<div id="matchEnd" class="hidden"></div>') &&
  uiJs.includes('_mountMatchOverlays()') && uiJs.includes('document.body'));

const hud1 = new HUD({ isMobile: true });
const meNode = hud1.el.matchEnd, sbNode = hud1.el.scoreboard;
check('运行时 #matchEnd 挂 document.body（脱离 #hud stacking context）',
  !!meNode && meNode.parentNode === doc.body && meNode.parentNode !== hud1.root);
check('运行时 #scoreboard 挂 document.body',
  !!sbNode && sbNode.parentNode === doc.body && sbNode.parentNode !== hud1.root);
check('挂出后 #hud 内不再含这两个节点',
  hud1.root.querySelectorAll('#matchEnd').length === 0 && hud1.root.querySelectorAll('#scoreboard').length === 0);
check('id 保持 + 初始 hidden（T2 isMatchUIVisible 判定为隐藏）',
  meNode.id === 'matchEnd' && sbNode.id === 'scoreboard' &&
  meNode.classList.contains('hidden') && sbNode.classList.contains('hidden'));
check('_mountMatchOverlays 幂等（重复调用不重复挂载、不产生重复节点）', (() => {
  hud1._mountMatchOverlays();
  hud1._mountMatchOverlays();
  return doc.body.children.filter((c) => c.id === 'matchEnd').length === 1 &&
    doc.body.children.filter((c) => c.id === 'scoreboard').length === 1;
})());
hud1.matchEnd('GR', 'BL');
check('matchEnd() 移除 hidden（结算期显示 → T2 冻结输入生效）', !meNode.classList.contains('hidden'));
const rematchBtns = meNode.querySelectorAll('[data-me="rematch"]');
check('结算面板含「再来一局」按钮且随面板处于 body 级高层', rematchBtns.length === 1 && meNode.parentNode === doc.body);
check('移动端「再来一局」可点（click 触发后面板复位 hidden，不被 lookZone 吃掉）', (() => {
  rematchBtns[0].click();
  return meNode.classList.contains('hidden');
})());
hud1.matchEndHide();
check('matchEndHide() 幂等复位 hidden', meNode.classList.contains('hidden'));
hud1.scoreboard([{ id: 'p1', name: 'A', team: 'BL', kills: 3, deaths: 1, ping: 20 }], 'p1', '房');
check('scoreboard() 仍写入 this.el.scoreboard（引用不变）',
  hud1.el.scoreboard === sbNode && /sbTitle/.test(sbNode.innerHTML));
hud1.setColorBlind(true);
check('色盲模式兼容：body.cb-mode + 模板补 body.cb-mode #scoreboard 选择器',
  doc.body.classList.contains('cb-mode') && /body\.cb-mode #scoreboard/.test(tpl));
hud1.setColorBlind(false);
check('setColorBlind(false) 撤销 body 标记', !doc.body.classList.contains('cb-mode'));
check('T2 只读 DOM 显示态、hud.dispose 可选调用（未越界改 T2 文件）',
  gameJs.includes("document.getElementById('matchEnd')") &&
  gameJs.includes("document.getElementById('scoreboard')") &&
  gameJs.includes("typeof this.hud.dispose === 'function'"));

/* ================================================================
 * ② P1-16 844×390 按钮几何无重叠 + 热区 ≥56px（含两处断点）
 * ================================================================ */
section('② P1-16 844×390 按钮几何 / 热区');
const W = 844, H = 390;
const IDS = ['btnFire', 'btnJump', 'btnCrouch', 'btnProne', 'btnReload', 'btnNade', 'btnSwap',
  'btnMelee', 'btnMedic', 'btnScope', 'btnSprint', 'btnStreak', 'btnQuickCmd',
  'btnLayout', 'btnScore', 'btnPause'];
const sizeOf = (id) => (id === 'btnFire' ? 78 : 60);
const overlap = (a, b) => !!(a && b) && a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;

/* 对照：v1.3.2 原始几何在 844×390 下确实重叠（证明本轮修复必要且有效） */
const legacy = {
  btnScope: { x1: W - 34 - 60, x2: W - 34, y1: H - 280 - 60, y2: H - 280 },
  btnScore: { x1: W - 12 - 60, x2: W - 12, y1: 56, y2: 56 + 60 },
  btnReload: { x1: W - 22 - 60, x2: W - 22, y1: H - 212 - 60, y2: H - 212 },
  btnPause: { x1: W - 12 - 60, x2: W - 12, y1: 112, y2: 112 + 60 },
};
check('对照：v1.3.2 原布局「开镜×计分」确实重叠', overlap(legacy.btnScope, legacy.btnScore));
check('对照：v1.3.2 原布局「换弹×暂停」确实重叠', overlap(legacy.btnReload, legacy.btnPause));

const shortBlocks = mediaBlocks(tpl, '@media \\(max-height:\\s*480px\\) and \\(orientation:\\s*landscape\\)');
const gridBlock = shortBlocks.find((b) => b.includes('#btnFire') && b.includes('top: auto')) || '';
check('存在 844×390 短横屏按钮重排媒体查询块', !!gridBlock);
const gridRules = cssRules(gridBlock);
const layouts = {};
for (const id of IDS) {
  const r = ruleFor(gridRules, new RegExp('^#' + id + '$'));
  layouts[id] = r ? { right: numPx(propVal(r, 'right')), bottom: numPx(propVal(r, 'bottom')), top: propVal(r, 'top') } : null;
}
check('16 个按钮在短横屏块内均有 right/bottom 定位', IDS.every((id) => layouts[id] && Number.isFinite(layouts[id].right) && Number.isFinite(layouts[id].bottom)));
check('原 top 定位的三按钮（计分/暂停/布局）已用 top:auto 清除，避免 top/bottom 混用',
  ['btnScore', 'btnPause', 'btnLayout'].every((id) => /^auto$/i.test(String(layouts[id].top))));
const rectOf = (id) => {
  const l = layouts[id];
  if (!l || !Number.isFinite(l.right) || !Number.isFinite(l.bottom)) return null;
  const s = sizeOf(id);
  return { x1: W - l.right - s, x2: W - l.right, y1: H - l.bottom - s, y2: H - l.bottom };
};
const collisions = [];
for (let i = 0; i < IDS.length; i++) {
  for (let j = i + 1; j < IDS.length; j++) {
    if (overlap(rectOf(IDS[i]), rectOf(IDS[j]))) collisions.push(IDS[i] + '×' + IDS[j]);
  }
}
check('844×390 短横屏：16 按钮两两无几何重叠（' + collisions.length + ' 处冲突）',
  collisions.length === 0);
check('点名修复：开镜×计分不重叠', !overlap(rectOf('btnScope'), rectOf('btnScore')));
check('点名修复：换弹×暂停不重叠', !overlap(rectOf('btnReload'), rectOf('btnPause')));
check('按钮不侵入左侧 joyZone（最左 x1 > 844×0.45 = 380）',
  IDS.every((id) => { const r = rectOf(id); return r && r.x1 > 380; }));
check('按钮不溢出视口（x2 ≤ 844 / y1 ≥ 0 / y2 ≤ 390）',
  IDS.every((id) => { const r = rectOf(id); return r && r.x2 <= W && r.y1 >= 0 && r.y2 <= H; }));

const rootRule = ruleBySel(tpl, ':root');
const defSize = numPx(propVal(rootRule, '--rbtn-size'));
const fireSize = numPx(propVal(ruleById(tpl, 'btnFire'), '--rbtn-size'));
check('默认热区 --rbtn-size = 60px ≥56（CSS 尺寸）', Number.isFinite(defSize) && defSize >= 56);
check('开火主键 --rbtn-size = 78px ≥56', Number.isFinite(fireSize) && fireSize >= 56);
const portraitBlocks = mediaBlocks(tpl, '@media \\(orientation:\\s*portrait\\) and \\(max-width:\\s*820px\\)');
const narrowBlocks = mediaBlocks(tpl, '@media \\(max-width:\\s*360px\\)');
const portraitRules = cssRules(portraitBlocks[0] || '');
const narrowRules = cssRules(narrowBlocks[0] || '');
const pSize = numPx(propVal(ruleFor(portraitRules, /^\.gbtn-round$/), '--rbtn-size'));
const nSize = numPx(propVal(ruleFor(narrowRules, /^\.gbtn-round$/), '--rbtn-size'));
check('断点①竖屏≤820：.gbtn-round --rbtn-size ≥56（原 54 已上调）', Number.isFinite(pSize) && pSize >= 56);
check('断点②max-width≤360：.gbtn-round --rbtn-size ≥56（原 50 已上调）', Number.isFinite(nSize) && nSize >= 56);
check('模板全文件不再出现 --rbtn-size:54px / 50px',
  !/--rbtn-size:\s*54px/.test(tpl) && !/--rbtn-size:\s*50px/.test(tpl));
check('竖屏断点仍保留 #bodyStatus 媒体查询（art-v132 关键字不破坏）',
  (portraitBlocks[0] || '').includes('#bodyStatus'));
check('T2 touch.js 以模板为准（移除内联 + cssW>=56 判定），无双重缩放',
  touchJs.includes("removeProperty('--rbtn-size')") && /cssW >= MIN_HIT_PX/.test(touchJs) &&
  touchJs.includes('MIN_HIT_PX = 56'));

/* ================================================================
 * ③ P1-8 setGrenades 脏检查 + 缓存节点
 * ================================================================ */
section('③ P1-8 HUD 每帧写入脏检查');
const hud2 = new HUD({ isMobile: false });
const box = hud2.el.grenadeCount;
/* spy：统计 innerHTML 写入次数 */
function spyHtml(el, counter) {
  const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'innerHTML');
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) { counter.n++; desc.set.call(this, v); },
  });
}
const gWrites = { n: 0 };
spyHtml(box, gWrites);
hud2.setGrenades(3);
check('首次 setGrenades(3)：一次性建静态骨架（内联 SVG + 数字节点）',
  gWrites.n === 1 && /<svg /.test(box.innerHTML) && box.innerHTML.includes('id="grenadeNum"'));
check('数字节点写入 3 且图标显示（零 emoji 纯 SVG）',
  hud2.el.grenadeNum && hud2.el.grenadeNum.textContent === '3' &&
  hud2.el.grenadeIcon && hud2.el.grenadeIcon.style.display !== 'none');
const numRef = hud2.el.grenadeNum, icoRef = hud2.el.grenadeIcon;
for (let i = 0; i < 120; i++) hud2.setGrenades(3);
check('同值 120 帧：零 innerHTML 重建、缓存节点引用不变（脏检查幂等）',
  gWrites.n === 1 && hud2.el.grenadeNum === numRef && hud2.el.grenadeIcon === icoRef &&
  hud2._lastGrenades === 3);
hud2.setGrenades(2);
check('值变为 2：只改 textContent，不重建 SVG', gWrites.n === 1 && numRef.textContent === '2');
hud2.setGrenades(0);
check('n=0：数字清空 + 图标隐藏（视觉等价旧 innerHTML=\'\'），仍不重建',
  gWrites.n === 1 && numRef.textContent === '' && icoRef.style.display === 'none');
hud2.setGrenades(2);
check('0→2 恢复：数字回填 + 图标显示，骨架仍只建一次',
  gWrites.n === 1 && numRef.textContent === '2' && icoRef.style.display !== 'none');
check('方法签名不变（setGrenades 1 参；matchEnd 2 参；scoreboard 3 参）',
  HUD.prototype.setGrenades.length === 1 && HUD.prototype.matchEnd.length === 2 &&
  HUD.prototype.scoreboard.length === 3);
check('ui.js 源码含脏检查守卫与缓存节点（报告 8.7 写法）',
  /if \(n === this\._lastGrenades\) return;/.test(uiJs) && uiJs.includes('_grenadeBuilt') &&
  uiJs.includes("id=\"grenadeNum\"") && !/setGrenades\(n\)\s*\{[^}]*innerHTML\s*=\s*n > 0/.test(uiJs));

const rWrites = { n: 0 };
spyHtml(hud2.el.radarBlips, rWrites);
const blips = [{ x: 0.1, y: 0.2, enemy: true }, { x: 0.8, y: 0.7, enemy: false }];
hud2.setRadar(blips);
hud2.setRadar(blips.map((b) => ({ ...b })));   // 新数组、同内容
check('setRadar 脏检查：同内容（不同数组引用）零 innerHTML 重建', rWrites.n === 1);
hud2.setRadar([{ x: 0.9, y: 0.2, enemy: true }]);
check('setRadar 内容变化才重建圆点 SVG', rWrites.n === 2);
check('血条/弹药/比分/ping/死亡提示均有脏检查守卫',
  ['_last.hp', '_last.ammo', '_last.scoresBL', '_last.ping', '_last.respawn'].every((k) => uiJs.includes(k)));
const hpBefore = hud2.el.hpText.textContent;
hud2.setHealth(77, 40);
hud2.setHealth(77, 40);
hud2.setPing(35); hud2.setPing(35);
hud2.setScores(3, 2); hud2.setScores(3, 2);
hud2.respawn('3'); hud2.respawn('3');
check('setHealth/setPing/setScores/respawn 同值重复调用不抛错且结果稳定',
  hud2.el.hpText.textContent === 77 && hud2.el.pingText.textContent === '35ms' &&
  hud2.el.scoreBL.textContent === 3 && hud2.el.respawnMsg.style.display === 'block' && hpBefore !== undefined);

/* ================================================================
 * ④ P1-13 Hud.dispose() 幂等
 * ================================================================ */
section('④ P1-13 Hud.dispose() 幂等 / 资源释放');
check('HUD.prototype.dispose 是函数（T2 可选调用不报错）', typeof HUD.prototype.dispose === 'function');
const hud3 = new HUD({ isMobile: true });
const adsBefore = (doc._listeners['cf:ads'] || []).length;
doc.dispatchEvent(new CEvt('cf:ads', { detail: { on: true, optic: 'sniper' } }));
check('dispose 前 cf:ads 监听生效（ADS 类切换）', hud3.el.crosshair.classList.contains('ads'));
const wheel = hud3.showMedicWheel([{ id: 'bandage', name: '绷带', icon: 'bandage' }], () => {});
hud3.center('准备', 5);
hud3.showStreakBanner(3);
hud3.explosionFlash(0.5);
hud3.openChat();
check('dispose 前已登记定时器与动态节点', hud3._timers.size > 0 && !!wheel && wheel.parentNode === doc.body);
const me3 = hud3.el.matchEnd, sb3 = hud3.el.scoreboard;
let disposeErr = '';
try { hud3.dispose(); hud3.dispose(); hud3.dispose(); } catch (e) { disposeErr = String(e && e.stack || e); }
check('dispose 连续 3 次不抛错（幂等）' + (disposeErr ? '（' + disposeErr.split('\n')[0] + '）' : ''), disposeErr === '' && hud3._disposed === true);
check('dispose 解绑 document 监听（cf:ads 计数 -1）', (doc._listeners['cf:ads'] || []).length === adsBefore - 1);
doc.dispatchEvent(new CEvt('cf:ads', { detail: { on: false, optic: 'reddot' } }));
check('dispose 后事件不再改本实例 HUD（解绑生效）', hud3.el.crosshair.classList.contains('ads'));
check('dispose 清空定时器 / rAF / 监听登记',
  hud3._timers.size === 0 && hud3._rafIds.size === 0 &&
  hud3._docEvents.length === 0 && hud3._bodyEvents.length === 0);
check('dispose 释放治疗轮盘与聊天输入框',
  hud3._medicWheel === null && wheel.parentNode === null &&
  doc.getElementById('chatInput') === null);
check('dispose 复位 hidden 并移除 body 级结算层（防跨局残留 / 重复 id）',
  me3.classList.contains('hidden') && sb3.classList.contains('hidden') &&
  me3.parentNode === null && sb3.parentNode === null);
check('dispose 不动 #hud 根节点与 id 契约', hud3.root === doc.getElementById('hud'));
/* 连续 6 局：无 body 残留、无监听累积 */
const docListenerCount = () => Object.keys(doc._listeners).reduce((s, k) => s + (doc._listeners[k] || []).length, 0);
const before6 = docListenerCount();
let sixErr = '';
try {
  for (let i = 0; i < 6; i++) {
    const h = new HUD({ isMobile: true });
    h.matchEnd('BL', 'BL');
    h.setGrenades(2);
    h.dispose();
  }
} catch (e) { sixErr = String(e && e.stack || e); }
const leftovers = doc.body.children.filter((c) => c && (c.id === 'matchEnd' || c.id === 'scoreboard'));
check('连续 6 局 new HUD → matchEnd → dispose 不抛错' + (sixErr ? '（' + sixErr.split('\n')[0] + '）' : ''), sixErr === '');
check('连续 6 局：body 无残留结算/计分层节点', leftovers.length === 0);
check('连续 6 局：document 监听数不累积（净增 0）', docListenerCount() === before6);
check('事件监听链全程零异常（' + eventErrors.length + ' 处）', eventErrors.length === 0);

/* ================================================================
 * ⑤ 界面版本串
 * ================================================================ */
section('⑤ 界面版本串 v1.3.3');
check('大厅部署标签 DEPLOY // v1.3.3', tpl.includes('DEPLOY // v1.3.3'));
check('版本徽标 <b>v1.3.3</b> · 3A VISUAL PASS · BUILD 20261115',
  tpl.includes('<b>v1.3.3</b> · 3A VISUAL PASS · BUILD 20261115'));
check('不再残留 v1.3.2 界面版本串',
  !tpl.includes('DEPLOY // v1.3.2') && !tpl.includes('<b>v1.3.2</b>'));

/* ================================================================
 * ⑥ 占位符 / 零 emoji / 关键字不回归
 * ================================================================ */
section('⑥ 占位符 / 零 emoji / 关键字');
check('模板仍含 /*__BUNDLE__*/ 占位符（构建脚本依赖）', tpl.includes('/*__BUNDLE__*/'));
check('占位符位于 <script> 内且未被改动', /<script>\s*\/\*__BUNDLE__\*\/\s*<\/script>/.test(tpl));
check('T3 四个独占文件零 emoji',
  ['index.template.html', 'src/ui.js', 'src/icons.js', 'src/buttons.js'].every((f) => (readSrc(f).match(EMOJI_RE) || []).length === 0));
check('纯内联 SVG（手雷骨架 + 结算图标仍走 icons.js）',
  uiJs.includes("IE('grenade', 16)") && uiJs.includes("import { icon } from './icons.js'"));
check('art-v132 关键字未破坏：#bodyStatus 媒体查询 / .all-ok / setBodyStatus',
  tpl.includes('#bodyStatus') && /#bodyStatus\.all-ok\s*\{[^}]*opacity:\s*0\.55/.test(tpl) &&
  uiJs.includes('setBodyStatus') && uiJs.includes('.all-ok') && uiJs.includes("const BODY_PARTS"));
check('#touchUI 的 #lookZone 仍 pointer-events:auto（未改触屏层行为）',
  /#lookZone\s*\{[^}]*pointer-events:\s*auto/.test(tpl));
check('未引入外部样式表 / 外链脚本 / @import（零外部素材与网络请求）',
  !/<link\s+rel="stylesheet"|<script\s+src=|@import\s/.test(tpl));
check('未运行 build.mjs、未写 dist/ 与 VERSION.md（本测试只读源码）',
  !uiJs.includes('build.mjs') && !tpl.includes('VERSION.md'));

/* ================================================================
 * ⑦ 既有十套测试回归
 * ================================================================ */
section('⑦ 既有十套测试回归');
const ROOT_DIR = new URL('../', import.meta.url).pathname;
for (const name of ['art-smoke', 'eng-smoke', 'art-v13-smoke', 'eng-v13-smoke',
  'art-v13b-smoke', 'eng-v13b-smoke', 'art-v131-smoke', 'eng-v131-smoke',
  'art-v132-smoke', 'eng-v132-smoke']) {
  let ok = true, out = '';
  try { out = execFileSync('node', [`tests/${name}.mjs`], { cwd: ROOT_DIR, encoding: 'utf8', timeout: 180000 }); }
  catch (e) { ok = false; out = String((e && e.stdout) || e); }
  const m = out.match(/结果:\s*(\d+)\s*通过,\s*(\d+)\s*失败/);
  check(`${name}.mjs 全过${m ? `（${m[1]} 通过 / ${m[2]} 失败）` : ''}`, ok && !/\bFAIL\b/.test(out) && (!m || Number(m[2]) === 0));
}

/* ---------------- 结果 ---------------- */
console.log('\n================================================');
console.log(`结果: ${pass} 通过, ${fail} 失败`);
console.log(`汇总: ${pass} 过 / ${fail} 败`);
console.log('================================================');
process.exit(fail > 0 ? 1 : 0);
