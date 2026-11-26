/* 按钮与交互组件系统（v1.3.0 · 第 21 章）
 * 两套 token：
 *   .gbtn        大厅/弹窗（斜切平行四边形，primary/ghost/danger 变体，样式集中在 template）
 *   .gbtn-round  游戏内 HUD/触屏（半透明正圆，禁止继承 clip-path/方角，样式集中在 template）
 * 统一 7 状态：默认 / 悬停扫光 / 按下 / 选中 / 禁用 / 加载 SVG 旋转器 / 键盘焦点。
 * pointerdown 立即响应（≤16ms，不等 click）；震动反馈（开火10/命中15/点击8ms，可关）。
 * 另负责大厅「氛围 / 瞄具」选择器与「自定义布局」入口的 dataset + localStorage 落值，
 * 供工程主程在 main.js 读取（#atmoSelect.dataset.v / #opticSelect.dataset.v / cf_optic）。
 */
import { icon } from './icons.js';

const LS = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } };
const WIN = () => (typeof window !== 'undefined' ? window : null);
const DOC = () => (typeof document !== 'undefined' ? document : null);
const $ = (id) => { const d = DOC(); return d && d.getElementById ? d.getElementById(id) : null; };

export const OPTIC_VALUES = ['iron', 'reddot', 'holo', 'acog'];
export const ATMO_VALUES = ['day', 'dusk', 'night'];

/* ---------- 震动反馈（Vibration API，设置可关） ---------- */
export function vibrate(ms) {
  try {
    const ls = LS();
    if (ls && ls.getItem('cf_vibrate') === '0') return;
    const w = WIN();
    if (w && w.navigator && typeof w.navigator.vibrate === 'function') w.navigator.vibrate(ms);
  } catch (e) { /* 忽略 */ }
}
export const VIB = { fire: 10, hit: 15, click: 8 };

/* ---------- 大厅 .gbtn（供弹窗/未来按钮生成，现有静态按钮由 template 加 .gbtn 类） ---------- */
export function gbtnHtml({ label = '', iconName = '', variant = 'ghost', id = '', extraClass = '', attrs = '' } = {}) {
  const v = ['primary', 'ghost', 'danger'].includes(variant) ? variant : 'ghost';
  const ic = iconName ? `<span class="gbIcon">${icon(iconName, 20)}</span>` : '';
  const idAttr = id ? ` id="${id}"` : '';
  return `<button type="button"${idAttr} class="gbtn ${v} ${extraClass}" ${attrs}>${ic}<span class="gbLabel">${label}</span><span class="gbtnSpin"></span></button>`;
}

/* ---------- 游戏内 .gbtn-round（半透明正圆按钮，DOM 由本模块统一生成） ---------- */
export function makeRoundButton({ id, iconName, size = 60, primary = false, label = '', action = '', title = '' } = {}) {
  const d = DOC();
  if (!d || !d.createElement) return null;
  const b = d.createElement('button');
  if (id) b.id = id;
  b.type = 'button';
  b.className = 'gbtn-round' + (primary ? ' primary' : '');
  b.setAttribute('role', 'button');
  b.setAttribute('aria-label', title || label || (action || iconName || 'button'));
  if (action) b.dataset.action = action;
  if (size) b.style.setProperty('--rbtn-size', (typeof size === 'number' ? size + 'px' : size));
  b.innerHTML =
    `<span class="rbIcon">${icon(iconName || 'close', 24)}</span>` +
    (label ? `<span class="rbLabel">${label}</span>` : '') +
    `<span class="rbSpin">${icon('spinner', 22, 'rbSpinSvg')}</span>`;
  return b;
}

/* ---------- 状态辅助（选中 / 加载 / 禁用） ---------- */
export function setSelected(el, on) { if (el && el.classList) el.classList.toggle('sel', !!on); }
export function setLoading(el, on) {
  if (!el || !el.classList) return;
  el.classList.toggle('loading', !!on);
  if (on) el.setAttribute('aria-busy', 'true'); else el.removeAttribute('aria-busy');
  el.disabled = !!on;
}
export function setDisabled(el, on) { if (el) { el.disabled = !!on; el.classList && el.classList.toggle('disabled', !!on); } }

/* ---------- 指针绑定：pointerdown 立即响应，编辑态冻结游戏动作 ----------
 * opts: { onDown, onUp, holdMs, vibrateMs, repeatOnHold }
 * 编辑态（window.HudLayout.editing === true）时点按钮绝不开火。
 */
export function bindPress(el, opts = {}) {
  if (!el || !el.addEventListener) return () => {};
  const { onDown, onUp, vibrateMs = VIB.click, hold = false } = opts;
  const editing = () => { const w = WIN(); return !!(w && w.HudLayout && w.HudLayout.editing); };
  let down = false;
  const pd = (e) => {
    if (e && e.cancelable) e.preventDefault();
    el.classList.add('pressed');
    down = true;
    vibrate(vibrateMs);
    if (!editing() && onDown) onDown(e);
  };
  const pu = (e) => {
    if (!down) return;
    down = false;
    el.classList.remove('pressed');
    if (!editing() && onUp) onUp(e);
  };
  el.addEventListener('pointerdown', pd, { passive: false });
  el.addEventListener('pointerup', pu);
  el.addEventListener('pointercancel', pu);
  el.addEventListener('lostpointercapture', pu);
  el.addEventListener('pointerleave', (e) => { if (down && !hold) pu(e); });
  // 键盘可达：Enter/Space 激活
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !editing()) { e.preventDefault(); if (onDown) onDown(e); }
  });
  el.addEventListener('keyup', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { if (onUp) onUp(e); }
  });
  return () => { down = false; el.classList.remove('pressed'); };
}

/* ---------- 大厅选择器：data-v 选项组 + localStorage ---------- */
function bindSelect(rootId, storageKey, validValues, fallback, onPick) {
  const root = $(rootId);
  if (!root || !root.querySelectorAll) return;
  const normalize = (v) => (validValues.indexOf(v) >= 0 ? v : fallback);
  const apply = (raw, persist) => {
    const v = normalize(raw);
    root.dataset.v = v;
    root.querySelectorAll('[data-v]').forEach((o) => {
      o.classList.toggle('sel', o.dataset.v === v);
      o.setAttribute('aria-pressed', o.dataset.v === v ? 'true' : 'false');
    });
    if (persist && storageKey) { try { const ls = LS(); if (ls) ls.setItem(storageKey, v); } catch (e) {} }
    if (onPick) onPick(v);
  };
  root.querySelectorAll('[data-v]').forEach((o) => {
    o.setAttribute('role', 'button');
    o.addEventListener('pointerdown', (e) => {
      if (e && e.cancelable) e.preventDefault();
      vibrate(VIB.click);
      apply(o.dataset.v, true);
    }, { passive: false });
  });
  let init = root.dataset.v || fallback;
  if (storageKey) { try { const ls = LS(); const s = ls && ls.getItem(storageKey); if (s) init = s; } catch (e) {} }
  apply(init, true);
}

/* 大厅控件总绑定（bundle 执行时 DOM 已就绪；node stub 下安全跳过） */
export function bindLobbyControls() {
  const d = DOC();
  if (!d || !d.getElementById) return;
  // 瞄具：默认 reddot，写 cf_optic，供 buildViewModel/WeaponSystem 读取生效
  bindSelect('opticSelect', 'cf_optic', OPTIC_VALUES, 'reddot', () => {
    // 统一事件总线：同时通知 document(ui.js) 与 window(weapons.js / layout.js)
    try {
      if (typeof CustomEvent === 'undefined') return;
      const d = DOC(); if (d && d.dispatchEvent) d.dispatchEvent(new CustomEvent('cf:optic'));
      const w = WIN(); if (w && w.dispatchEvent) w.dispatchEvent(new CustomEvent('cf:optic'));
    } catch (e) {}
  });
  // 氛围：创建服务器时选择，默认 day，写 cf_atmo（列表标签由 main.js 渲染 .sv-atmo）
  bindSelect('atmoSelect', 'cf_atmo', ATMO_VALUES, 'day', null);
  // 自定义布局入口
  const openBtn = $('openLayoutBtn');
  if (openBtn && openBtn.addEventListener) {
    openBtn.addEventListener('pointerdown', (e) => {
      if (e && e.cancelable) e.preventDefault();
      vibrate(VIB.click);
      const w = WIN(); if (w && w.HudLayout && w.HudLayout.open) w.HudLayout.open();
    }, { passive: false });
  }
  const doc = DOC();
  if (doc && doc.querySelectorAll) doc.querySelectorAll('[data-layout-close]').forEach((b) => {
    b.addEventListener('pointerdown', () => { const w = WIN(); if (w && w.HudLayout && w.HudLayout.close) w.HudLayout.close(); });
  });
}

function ready(fn) {
  const d = DOC();
  if (!d) return;
  if (d.readyState === 'loading' && d.addEventListener) d.addEventListener('DOMContentLoaded', fn, { once: true });
  else fn();
}

if (DOC()) ready(bindLobbyControls);
