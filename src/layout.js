/* 键位与 HUD 自定义系统（v1.3.0 · 第 31 章）
 * 位置 / 大小 / 透明度全可调；8px 网格吸附、防重叠、安全区回弹、相对百分比存储；
 * 三套独立存档（横屏/竖屏/PC）+ 版本迁移 + 导出导入 JSON + 键位重绑冲突检测；
 * 闲置 3s 淡出、开镜自动隐藏非必要控件、编辑态冻结游戏动作（点按钮绝不开火）。
 * 应用方式：一次性写 CSS 变量 --ctrl-x/--ctrl-y/--ctrl-scale/--ctrl-alpha，拖拽用 transform，不每帧重排。
 * 纯数据层（边界钳制 / 迁移 / 冲突检测 / 往返）不依赖 DOM，可在 Node 中独立验证。
 * 全局暴露 window.HudLayout.apply()/open()/export()/import()/reset() 供工程主程在对局启动时接线。
 */

export const STORAGE_VERSION = 2;
export const STORAGE_KEYS = {
  'mobile.landscape': 'hud.layout.mobile.landscape',
  'mobile.portrait': 'hud.layout.mobile.portrait',
  pc: 'hud.layout.pc',
};

/* ---------- 可调整对象（31.1，一个不漏） ---------- */
/* base = 默认直径 px（热区硬保护基准）；group: button | info */
export const CONTROL_DEFS = {
  joyZone:     { label: '移动摇杆', group: 'button', base: 112, essential: true },
  btnSprint:   { label: '冲刺', group: 'button', base: 60, essential: true },
  btnFire:     { label: '开火主键', group: 'button', base: 78, fire: true, essential: true },
  btnScope:    { label: '开镜', group: 'button', base: 60, essential: true },
  btnJump:     { label: '跳跃', group: 'button', base: 60 },
  btnCrouch:   { label: '下蹲', group: 'button', base: 60 },
  btnProne:    { label: '趴下', group: 'button', base: 60 },
  btnReload:   { label: '换弹', group: 'button', base: 60 },
  btnSwap:     { label: '切枪', group: 'button', base: 60 },
  btnNade:     { label: '手雷', group: 'button', base: 60 },
  btnMelee:    { label: '近战', group: 'button', base: 60 },
  btnMedic:    { label: '治疗', group: 'button', base: 60 },
  btnStreak:   { label: '连杀奖励', group: 'button', base: 60 },
  btnScore:    { label: '计分板', group: 'button', base: 56 },
  btnExit:     { label: '退出对局', group: 'button', base: 56 },
  btnQuickCmd: { label: '快捷指令', group: 'button', base: 56 },
  btnPause:    { label: '暂停菜单', group: 'button', base: 56 },
  hudHealth:   { label: '血条/护甲', group: 'info', base: 236 },
  hudAmmo:     { label: '弹药计数', group: 'info', base: 160 },
  hudRadar:    { label: '小地图/雷达', group: 'info', base: 150 },
  hudKillFeed: { label: '击杀播报', group: 'info', base: 220 },
  hudStreak:   { label: '连杀进度条', group: 'info', base: 220 },
  hudCrosshair:{ label: '准星', group: 'info', base: 40, essential: true },
};

export const DEFAULT_KEYS = {
  forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD',
  jump: 'Space', crouch: 'KeyC', sprint: 'ShiftLeft',
  fire: 'Mouse0', ads: 'Mouse2', reload: 'KeyR',
  slot1: 'Digit1', slot2: 'Digit2', slot3: 'Digit3', slot4: 'Digit4',
  next: 'KeyQ', grenade: 'KeyG', melee: 'KeyV', medic: 'KeyH',
  score: 'Tab', menu: 'Escape', map: 'KeyM', chat: 'Enter', streak: 'KeyT',
};

export const KEY_LABELS = {
  forward: '前进', back: '后退', left: '左移', right: '右移', jump: '跳跃', crouch: '下蹲',
  sprint: '冲刺', fire: '开火', ads: '开镜', reload: '换弹', slot1: '主武器 1', slot2: '武器 2',
  slot3: '近战 3', slot4: '手雷 4', next: '快切', grenade: '手雷', melee: '近战', medic: '治疗',
  score: '计分板', menu: '菜单', map: '地图', chat: '聊天', streak: '连杀',
};

/* P1-3 键位重绑定接线（纯函数，可在 Node 独立验证）：
 * - actionCode(action, keys)：按 action 反查「当前绑定 code」，供输入层读 this.keys；
 * - canonicalCode(code, keys)：把任意按下的 code 归一化到该 action 的默认 code，
 *   使 game.js 既有 _handleKey switch（以默认 code 为 case 标签）无需改结构即可响应重绑定。
 * 存档结构（_raw.keys）与 DEFAULT_KEYS 均不变，缺失/非法绑定一律回退默认键。 */
export function actionCode(action, keys) {
  const k = keys || DEFAULT_KEYS;
  const v = k && k[action];
  return (typeof v === 'string' && v.length > 0 && v.length <= 24) ? v : (DEFAULT_KEYS[action] || '');
}
export function canonicalCode(code, keys) {
  const k = keys || DEFAULT_KEYS;
  if (!code) return code;
  for (const a in DEFAULT_KEYS) if (k[a] === code) return DEFAULT_KEYS[a] || code;
  return code;
}

/* ---------- 边界 / 吸附 / 热区 / 可读性（纯函数，可测） ---------- */
export function clampPos(v) { v = Number(v); return isFinite(v) ? Math.min(100, Math.max(0, Math.round(v * 100) / 100)) : 50; }
export function snap8(px) { return Math.round(px / 8) * 8; }
export function clampScale(v, isFire = false) {
  v = Number(v); if (!isFinite(v)) v = 1;
  const max = isFire ? 1.8 : 1.5;
  return Math.min(max, Math.max(0.7, Math.round(v * 100) / 100));
}
export function clampGlobalScale(v) { v = Number(v); return isFinite(v) ? Math.min(1.2, Math.max(0.85, Math.round(v * 100) / 100)) : 1; }
export function clampAlpha(v) { v = Number(v); return isFinite(v) ? Math.min(1, Math.max(0.2, Math.round(v * 100) / 100)) : 1; }
export function clampGlobalAlpha(v) { v = Number(v); return isFinite(v) ? Math.min(1, Math.max(0.3, Math.round(v * 100) / 100)) : 1; }
/* 可读性保底：控件透明度低于 30% 时图标/文字强制不低于 55% */
export function effectiveIconAlpha(a) { return a < 0.3 ? Math.max(0.55, a) : a; }
/* 热区硬保护：任何缩放组合下可点热区不得小于 44 CSS px */
export function guardHitArea(scale, basePx, globalScale = 1) {
  if (basePx * scale * globalScale >= 44) return scale;
  return Math.min(1.8, 44 / (basePx * globalScale));
}

/* ---------- 默认 / 规范化 / 迁移（纯函数，可测） ---------- */
export function DEFAULT_LAYOUT() {
  const controls = {};
  for (const id in CONTROL_DEFS) controls[id] = { x: 50, y: 50, scale: 1, alpha: 1 };
  return {
    v: STORAGE_VERSION,
    profile: 'pc',
    global: { scale: 1, alpha: 1, idleFade: true, adsHide: true },
    controls,
    keys: Object.assign({}, DEFAULT_KEYS),
    presets: [],
  };
}

function pickCtrl(raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  // 别名兼容（v0 早期结构）
  const x = raw.x !== undefined ? raw.x : (raw.px !== undefined ? raw.px : (raw.pos && raw.pos.x));
  const y = raw.y !== undefined ? raw.y : (raw.py !== undefined ? raw.py : (raw.pos && raw.pos.y));
  const s = raw.scale !== undefined ? raw.scale : (raw.s !== undefined ? raw.s : (raw.size !== undefined ? raw.size : 1));
  const a = raw.alpha !== undefined ? raw.alpha : (raw.a !== undefined ? raw.a : (raw.opacity !== undefined ? raw.opacity : 1));
  return { x: clampPos(x === undefined ? 50 : x), y: clampPos(y === undefined ? 50 : y), scale: s, alpha: a };
}

/* 规范化：幂等（sanitize(sanitize(x)) 与 sanitize(x) 完全一致 → 导出/导入往返一致） */
export function sanitizeLayout(o) {
  o = o && typeof o === 'object' ? o : {};
  const def = DEFAULT_LAYOUT();
  const prof = STORAGE_KEYS[o.profile] ? o.profile : 'pc';
  const g = o.global && typeof o.global === 'object' ? o.global : {};
  const global = {
    scale: clampGlobalScale(g.scale === undefined ? 1 : g.scale),
    alpha: clampGlobalAlpha(g.alpha === undefined ? 1 : g.alpha),
    idleFade: g.idleFade === undefined ? true : !!g.idleFade,
    adsHide: g.adsHide === undefined ? true : !!g.adsHide,
  };
  const src = o.controls && typeof o.controls === 'object' ? o.controls : {};
  const controls = {};
  for (const id in CONTROL_DEFS) {
    const d = CONTROL_DEFS[id];
    const c = pickCtrl(src[id]);
    let scale = clampScale(c.scale, !!d.fire);
    if (d.group === 'button') scale = guardHitArea(scale, d.base, global.scale);
    controls[id] = { x: c.x, y: c.y, scale, alpha: clampAlpha(c.alpha) };
  }
  const ks = o.keys && typeof o.keys === 'object' ? o.keys : {};
  const keys = Object.assign({}, DEFAULT_KEYS);
  for (const k in DEFAULT_KEYS) {
    const v = ks[k];
    if (typeof v === 'string' && v.length > 0 && v.length <= 24) keys[k] = v;
  }
  let presets = [];
  if (Array.isArray(o.presets)) {
    presets = o.presets.slice(0, 3).filter(p => p && typeof p === 'object').map(p => ({
      name: String(p.name || '预设').slice(0, 16),
      raw: sanitizeLayout(p.raw || {}),
    }));
  }
  return { v: STORAGE_VERSION, profile: prof, global, controls, keys, presets };
}

/* 版本迁移：旧数据（无 v / v<2 / 旧字段别名）映射到 v2，绝不重置用户布局 */
export function migrateLayout(o) {
  if (o && o.v === STORAGE_VERSION && o.controls && o.global) return sanitizeLayout(o);
  const src = o && typeof o === 'object' ? o : {};
  // 旧结构可能是扁平的 {pos:{id:[x,y]}, size:{id:s}, opacity:{id:a}}
  const controls = src.controls && typeof src.controls === 'object' ? src.controls : {};
  if (src.pos || src.size || src.opacity) {
    for (const id in CONTROL_DEFS) {
      const p = (src.pos && src.pos[id]) || [];
      controls[id] = {
        x: Array.isArray(p) ? p[0] : (p && p.x),
        y: Array.isArray(p) ? p[1] : (p && p.y),
        scale: src.size ? src.size[id] : 1,
        alpha: src.opacity ? src.opacity[id] : 1,
      };
    }
  }
  return sanitizeLayout({ v: STORAGE_VERSION, profile: src.profile, global: src.global, controls, keys: src.keys, presets: src.presets });
}

/* 键位冲突检测：返回 [{key, actions:[...]}]（同一键被多个动作占用） */
export function detectKeyConflicts(keys) {
  const map = new Map();
  for (const action in (keys || {})) {
    const k = keys[action];
    if (typeof k !== 'string') continue;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(action);
  }
  const out = [];
  for (const [key, actions] of map) if (actions.length > 1) out.push({ key, actions });
  return out;
}

/* ---------- 环境探测 / 存储 ---------- */
const WIN = () => (typeof window !== 'undefined' ? window : null);
const DOC = () => (typeof document !== 'undefined' ? document : null);
const LS = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } };

export function detectProfile() {
  const w = WIN();
  if (!w) return 'pc';
  const touch = (w.navigator && (w.navigator.maxTouchPoints > 0)) || ('ontouchstart' in w);
  if (!touch) return 'pc';
  const h = w.innerHeight || 0, ww = w.innerWidth || 0;
  return h > ww ? 'mobile.portrait' : 'mobile.landscape';
}

/* ---------- HudLayout 主对象 ---------- */
export const HudLayout = {
  _raw: DEFAULT_LAYOUT(),
  _profile: 'pc',
  _editing: false,
  _undo: null,
  _idleTimer: 0,
  _ads: false,
  _panelBuilt: false,
  editing: false,

  /* 当前存档原始结构（规范化后，供测试与导出） */
  getRaw() { return this._raw; },
  setRaw(o) { this._raw = sanitizeLayout(o); },

  _key(profile) { return STORAGE_KEYS[profile || this._profile] || STORAGE_KEYS.pc; },

  load(profile) {
    this._profile = profile || detectProfile();
    const ls = LS();
    let obj = null;
    try { const s = ls && ls.getItem(this._key()); if (s) obj = JSON.parse(s); } catch (e) { obj = null; }
    this._raw = migrateLayout(obj || {});
    this._raw.profile = this._profile;
    return this._raw;
  },

  /* 批次 2 / C6：显式套用某朝向方案（横竖屏切换可靠抓手）。
   * init() 的 resize/orientationchange 也会自动 load(detectProfile())；本方法供工程/测试显式调用，
   * 保证三套独立存档在 landscape <-> portrait 往返切换后 100% 还原。 */
  setProfile(profile) {
    const p = STORAGE_KEYS[profile] ? profile : detectProfile();
    this.load(p);
    this.apply();
    return this._raw;
  },

  save() {
    const ls = LS();
    try { if (ls) ls.setItem(this._key(), JSON.stringify(this._raw)); } catch (e) {}
  },

  /* 应用到 DOM：一次性写 CSS 变量（不每帧计算、不触发重排） */
  apply() {
    const d = DOC();
    if (!d) return this._raw;
    const g = this._raw.global;
    const root = d.documentElement;
    if (root && root.style) {
      root.style.setProperty('--ui-scale', String(g.scale));
      root.style.setProperty('--hud-alpha', String(g.alpha));
    }
    if (!d.querySelectorAll) return this._raw;
    const ctrls = this._raw.controls;
    d.querySelectorAll('[data-ctrl]').forEach((el) => {
      const id = el.dataset ? el.dataset.ctrl : el.getAttribute && el.getAttribute('data-ctrl');
      const c = ctrls[id];
      if (!c) return;
      // 0..100 相对坐标 → 相对默认位置的视口偏移（transform，不重排）
      const ox = ((c.x - 50) * 1).toFixed(2) + 'vw';
      const oy = ((c.y - 50) * 1).toFixed(2) + 'vh';
      el.style.setProperty('--ctrl-x', ox);
      el.style.setProperty('--ctrl-y', oy);
      el.style.setProperty('--ctrl-scale', String(c.scale * g.scale));
      el.style.setProperty('--ctrl-alpha', String(this._effAlpha(id, c)));
      el.style.setProperty('--ctrl-icon-alpha', String(effectiveIconAlpha(c.alpha)));
    });
    return this._raw;
  },

  /* 有效透明度：整体总控 × 闲置淡出(0.6) × 开镜隐藏非必要控件(0.15) */
  _effAlpha(id, c) {
    let a = c.alpha * this._raw.global.alpha;
    if (this._idleFaded && this._raw.global.idleFade) a *= 0.6;
    if (this._ads && this._raw.global.adsHide && !(CONTROL_DEFS[id] && CONTROL_DEFS[id].essential)) a *= 0.15;
    return Math.min(1, Math.max(0, Math.round(a * 100) / 100));
  },

  /* 导出布局码 */
  export() { return JSON.stringify(this._raw); },

  /* 导入（先合法性校验，非法值回退默认；带版本迁移） */
  import(json) {
    let o = json;
    if (typeof json === 'string') { try { o = JSON.parse(json); } catch (e) { return false; } }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    // 合法性：至少含一个已知结构字段，否则视为非法
    if (!(o.controls || o.keys || o.global || o.v || o.pos)) return false;
    this._raw = migrateLayout(o);
    this._profile = this._raw.profile;
    this.save();
    this.apply();
    return true;
  },

  reset() {
    this._raw = DEFAULT_LAYOUT();
    this._raw.profile = this._profile;
    this.save();
    this.apply();
    return this._raw;
  },

  /* 撤销本次修改 */
  undo() {
    if (this._undo) { this._raw = sanitizeLayout(this._undo); this.save(); this.apply(); return true; }
    return false;
  },

  /* 控件单项修改（拖拽/滑杆落定，带吸附与热区保护） */
  setControl(id, patch) {
    const def = CONTROL_DEFS[id];
    if (!def) return false;
    const c = this._raw.controls[id];
    if (!c) return false;
    const g = this._raw.global;
    if (patch.x !== undefined) c.x = clampPos(patch.x);
    if (patch.y !== undefined) c.y = clampPos(patch.y);
    if (patch.scale !== undefined) {
      let s = clampScale(patch.scale, !!def.fire);
      if (def.group === 'button') s = guardHitArea(s, def.base, g.scale);
      c.scale = s;
    }
    if (patch.alpha !== undefined) c.alpha = clampAlpha(patch.alpha);
    this.save(); this.apply();
    return true;
  },

  setGlobal(patch) {
    const g = this._raw.global;
    if (patch.scale !== undefined) g.scale = clampGlobalScale(patch.scale);
    if (patch.alpha !== undefined) g.alpha = clampGlobalAlpha(patch.alpha);
    if (patch.idleFade !== undefined) g.idleFade = !!patch.idleFade;
    if (patch.adsHide !== undefined) g.adsHide = !!patch.adsHide;
    this.save(); this.apply();
  },

  setKey(action, code) {
    if (!(action in DEFAULT_KEYS) || typeof code !== 'string' || !code.length) return false;
    this._raw.keys[action] = code;
    this.save();
    return true;
  },

  conflicts() { return detectKeyConflicts(this._raw.keys); },

  /* 预设：最多 3 套命名方案 */
  savePreset(name) {
    const list = this._raw.presets.filter(p => p.name !== name);
    list.unshift({ name: String(name).slice(0, 16), raw: sanitizeLayout(this._raw) });
    this._raw.presets = list.slice(0, 3);
    this.save();
  },
  applyPreset(name) {
    const p = this._raw.presets.find(x => x.name === name);
    if (!p) return false;
    this._raw = sanitizeLayout(p.raw);
    this.save(); this.apply();
    return true;
  },

  /* ---------- 编辑面板（DOM，环境检测保护） ---------- */
  open() {
    const d = DOC();
    if (!d || !d.getElementById) return;
    this._undo = sanitizeLayout(this._raw);
    this._editing = true; this.editing = true;
    this._buildPanel();
    const panel = d.getElementById('layoutPanel');
    if (panel) { panel.classList.add('open'); panel.style.display = 'flex'; }
    if (d.querySelectorAll) d.querySelectorAll('[data-ctrl]').forEach(el => el.classList.add('ctrl-editing'));
    this._bindDrag();
    this.apply();
  },

  close() {
    const d = DOC();
    this._editing = false; this.editing = false;
    if (d && d.querySelectorAll) {
      d.querySelectorAll('[data-ctrl]').forEach(el => el.classList.remove('ctrl-editing', 'ctrl-conflict', 'ctrl-selected'));
      const panel = d.getElementById('layoutPanel');
      if (panel) { panel.classList.remove('open'); panel.style.display = 'none'; }
    }
    this.save(); this.apply();
    this._toast('布局已保存');
  },

  _toast(msg) {
    const d = DOC(); if (!d || !d.createElement) return;
    let t = d.getElementById('layoutToast');
    if (!t) { t = d.createElement('div'); t.id = 'layoutToast'; t.className = 'layoutToast'; d.body && d.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => t.classList.remove('show'), 1600);
  },

  _buildPanel() {
    const d = DOC(); if (!d || !d.getElementById || this._panelBuilt) return;
    const panel = d.getElementById('layoutPanel');
    if (!panel) return;
    const ctrlRows = Object.keys(CONTROL_DEFS).map(id => {
      const def = CONTROL_DEFS[id];
      return `<div class="lpRow" data-id="${id}"><span class="lpName">${def.label}</span>
        <label>大小<input class="lpScale" type="range" min="70" max="${def.fire ? 180 : 150}" step="5" value="100" data-id="${id}"></label>
        <label>透明<input class="lpAlpha" type="range" min="20" max="100" step="5" value="100" data-id="${id}"></label></div>`;
    }).join('');
    const keyRows = Object.keys(DEFAULT_KEYS).map(k =>
      `<div class="lpKey" data-action="${k}"><span>${KEY_LABELS[k] || k}</span><button type="button" class="lpKeyBtn" data-action="${k}">${this._raw.keys[k]}</button></div>`).join('');
    panel.innerHTML = `
      <div class="lpCard">
        <div class="lpHead"><b>自定义布局</b><button type="button" class="lpX" data-layout-close aria-label="关闭">×</button></div>
        <div class="lpTabs"><span data-tab="ctrl" class="sel">控件</span><span data-tab="keys">键位</span><span data-tab="preset">预设</span></div>
        <div class="lpBody" data-pane="ctrl">
          <div class="lpGlobal"><label>全局缩放<input id="lpGScale" type="range" min="85" max="120" step="5" value="100"></label>
            <label>整体透明<input id="lpGAlpha" type="range" min="30" max="100" step="5" value="100"></label></div>
          <div class="lpCtrlList">${ctrlRows}</div>
          <div class="lpHint">拖拽控件移动（8px 吸附 / 安全区回弹）；方向键微调 1px，Shift+方向键 10px；编辑态点按钮不会开火。</div>
        </div>
        <div class="lpBody hidden" data-pane="keys"><div class="lpKeyList">${keyRows}</div><div class="lpHint" id="lpKeyHint">点击键位按钮后按新键，Esc 中止；冲突会红色描边提示。</div></div>
        <div class="lpBody hidden" data-pane="preset">
          <input id="lpPresetName" class="lpInput" placeholder="方案名称（最多 3 套）" maxlength="16">
          <button type="button" class="lpBtn" id="lpSavePreset">保存当前为预设</button>
          <div id="lpPresetList" class="lpPresetList"></div>
        </div>
        <div class="lpFoot">
          <button type="button" class="lpBtn" id="lpUndo">撤销</button>
          <button type="button" class="lpBtn" id="lpReset">恢复默认</button>
          <button type="button" class="lpBtn" id="lpExport">导出</button>
          <button type="button" class="lpBtn" id="lpImport">导入</button>
          <button type="button" class="lpBtn primary" id="lpDone">完成</button>
        </div>
      </div>`;
    this._panelBuilt = true;
    this._wirePanel(panel);
  },

  _wirePanel(panel) {
    const d = DOC(); if (!d) return;
    const on = (sel, ev, fn) => panel.querySelectorAll(sel).forEach(el => el.addEventListener(ev, fn));
    on('.lpTabs span', 'click', (e) => {
      panel.querySelectorAll('.lpTabs span').forEach(s => s.classList.remove('sel'));
      e.target.classList.add('sel');
      const tab = e.target.dataset.tab;
      panel.querySelectorAll('.lpBody').forEach(b => b.classList.toggle('hidden', b.dataset.pane !== tab));
    });
    on('.lpScale', 'input', (e) => this.setControl(e.target.dataset.id, { scale: (+e.target.value) / 100 }));
    on('.lpAlpha', 'input', (e) => this.setControl(e.target.dataset.id, { alpha: (+e.target.value) / 100 }));
    const gs = panel.querySelector('#lpGScale'), ga = panel.querySelector('#lpGAlpha');
    if (gs) gs.addEventListener('input', () => this.setGlobal({ scale: (+gs.value) / 100 }));
    if (ga) ga.addEventListener('input', () => this.setGlobal({ alpha: (+ga.value) / 100 }));
    on('#lpUndo', 'click', () => this.undo());
    on('#lpReset', 'click', () => this.reset());
    on('#lpDone', 'click', () => this.close());
    on('[data-layout-close]', 'click', () => this.close());
    on('#lpExport', 'click', () => {
      const code = this.export();
      const w = WIN(); if (w && w.prompt) w.prompt('布局码（复制保存）', code);
      this._toast('已生成布局码');
    });
    on('#lpImport', 'click', () => {
      const w = WIN(); const code = w && w.prompt ? w.prompt('粘贴布局码') : null;
      if (code) { const ok = this.import(code); this._toast(ok ? '导入成功' : '布局码非法，已回退'); }
    });
    on('#lpSavePreset', 'click', () => {
      const inp = panel.querySelector('#lpPresetName');
      const name = inp && inp.value.trim();
      if (name) { this.savePreset(name); this._renderPresets(panel); this._toast('预设已保存'); }
    });
    // 键位重绑
    on('.lpKeyBtn', 'click', (e) => {
      const btn = e.target, action = btn.dataset.action;
      btn.classList.add('listening'); btn.textContent = '请按键…';
      const hint = panel.querySelector('#lpKeyHint');
      const handler = (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        if (ev.key === 'Escape') { btn.classList.remove('listening'); btn.textContent = this._raw.keys[action]; d.removeEventListener('keydown', handler, true); return; }
        this.setKey(action, ev.code);
        btn.classList.remove('listening'); btn.textContent = ev.code;
        d.removeEventListener('keydown', handler, true);
        const conf = this.conflicts();
        panel.querySelectorAll('.lpKey').forEach(row => row.classList.remove('conflict'));
        conf.forEach(c => c.actions.forEach(a => { const row = panel.querySelector(`.lpKey[data-action="${a}"]`); if (row) row.classList.add('conflict'); }));
        if (hint) hint.textContent = conf.length ? `键位冲突：${conf.map(c => c.key).join('、')} 被多个动作占用，请二选一` : '键位已保存';
      };
      d.addEventListener('keydown', handler, true);
    });
    this._renderPresets(panel);
  },

  _renderPresets(panel) {
    const list = panel.querySelector('#lpPresetList'); if (!list) return;
    list.innerHTML = this._raw.presets.length
      ? this._raw.presets.map(p => `<button type="button" class="lpBtn" data-preset="${p.name}">${p.name}</button>`).join('')
      : '<div class="lpHint">暂无预设</div>';
    list.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => { this.applyPreset(b.dataset.preset); this._toast('已套用 ' + b.dataset.preset); }));
  },

  /* 拖拽 / 方向键微调（编辑态）
   * P1-4：改为 document 捕获阶段事件委托。旧实现在 open() 时把 pointerdown/move/up 逐个
   * 绑到当时的 [data-ctrl] 元素，并用 _dragBound 一次性标志阻止重复绑定；第二局 #touchUI
   * 重建后新按钮没有任何监听 → 虚线手柄可见却拖不动。委托只在 document 上绑一次，
   * 之后任意时刻新建/重建的控件自动生效；捕获阶段避免被按钮上的 stopPropagation 截断。 */
  _bindDrag() {
    const d = DOC(); if (!d || !d.addEventListener || this._dragBound) return;
    this._dragBound = true;
    let cur = null, sx = 0, sy = 0, bx = 0, by = 0, moved = false;
    const pick = (e) => {
      const t = e && e.target;
      return (t && t.closest) ? t.closest('[data-ctrl]') : null;
    };
    const vp = () => { const w = WIN(); return { vw: (w && w.innerWidth) || 1000, vh: (w && w.innerHeight) || 600 }; };
    d.addEventListener('pointerdown', (e) => {
      if (!this._editing) return;
      const el = pick(e);
      if (!el) return;
      cur = el; moved = false;
      if (d.querySelectorAll) d.querySelectorAll('[data-ctrl]').forEach(x => x.classList.remove('ctrl-selected'));
      el.classList.add('ctrl-selected');
      sx = e.clientX; sy = e.clientY;
      const c = this._raw.controls[el.dataset.ctrl] || { x: 50, y: 50 };
      bx = c.x; by = c.y;
      try { el.setPointerCapture && el.setPointerCapture(e.pointerId); } catch (err) { }
      e.preventDefault();
    }, true);
    d.addEventListener('pointermove', (e) => {
      if (!this._editing || !cur) return;
      const el = cur;
      const { vw, vh } = vp();
      let dx = snap8(e.clientX - sx), dy = snap8(e.clientY - sy);
      let nx = bx + dx / vw * 100, ny = by + dy / vh * 100;
      nx = clampPos(nx); ny = clampPos(ny);
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      // 拖拽过程只改 transform，不每帧重排、不落定变量
      const ox = snap8((nx - 50) / 100 * vw), oy = snap8((ny - 50) / 100 * vh);
      el.style.transform = `translate(${ox}px, ${oy}px) scale(var(--ctrl-scale,1))`;
      this._bubble(el, nx, ny);
    }, true);
    const up = () => {
      if (!this._editing || !cur) return;
      const el = cur;
      const { vw, vh } = vp();
      const m = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(el.style.transform || '');
      const nx = m ? clampPos(50 + (+m[1]) / vw * 100) : bx;
      const ny = m ? clampPos(50 + (+m[2]) / vh * 100) : by;
      // 防重叠：与其它控件中心过近则红色描边 + 抖动提示并弹开
      const conflict = this._overlap(el.dataset.ctrl, nx, ny);
      el.classList.toggle('ctrl-conflict', conflict);
      if (conflict) this._shake(el);
      this.setControl(el.dataset.ctrl, { x: conflict ? clampPos(nx + 6) : nx, y: conflict ? clampPos(ny + 6) : ny });
      el.style.transform = ''; // 松手落定：清除临时 transform，由 CSS 变量接管
      cur = null;
    };
    d.addEventListener('pointerup', up, true);
    d.addEventListener('pointercancel', up, true);
    d.addEventListener('keydown', (e) => {
      if (!this._editing || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const sel = d.querySelector && d.querySelector('.ctrl-selected');
      if (!sel) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const c = this._raw.controls[sel.dataset.ctrl]; if (!c) return;
      const { vw, vh } = vp();
      if (e.key === 'ArrowLeft') c.x = clampPos(c.x - step / vw * 100);
      if (e.key === 'ArrowRight') c.x = clampPos(c.x + step / vw * 100);
      if (e.key === 'ArrowUp') c.y = clampPos(c.y - step / vh * 100);
      if (e.key === 'ArrowDown') c.y = clampPos(c.y + step / vh * 100);
      this.save(); this.apply();
    }, true);
  },

  _overlap(id, x, y) {
    for (const other in this._raw.controls) {
      if (other === id) continue;
      const c = this._raw.controls[other];
      if (Math.abs(c.x - x) < 7 && Math.abs(c.y - y) < 9) return true;
    }
    return false;
  },
  _shake(el) { el.classList.remove('shake'); void (el.offsetWidth || 0); el.classList.add('shake'); },
  _bubble(el, x, y) {
    const d = DOC(); if (!d || !d.getElementById) return;
    let b = d.getElementById('lpBubble');
    if (!b) { b = d.createElement('div'); b.id = 'lpBubble'; b.className = 'lpBubble'; d.body && d.body.appendChild(b); }
    b.textContent = `X ${x.toFixed(1)}% · Y ${y.toFixed(1)}% · ${Math.round((this._raw.controls[el.dataset.ctrl] || {}).scale * 100 || 100)}% · ${Math.round((this._raw.controls[el.dataset.ctrl] || {}).alpha * 100 || 100)}%`;
    b.classList.add('show');
  },

  /* ---------- 事件联动（闲置淡出 / 开镜隐藏 / 横竖屏切换） ---------- */
  init() {
    const w = WIN(), d = DOC();
    if (!w || !d) return;
    this.load();
    this.apply();
    // 开镜联动：weapons.js 在 ads 变化时 dispatch cf:ads
    if (w.addEventListener) {
      w.addEventListener('cf:ads', (e) => { this._ads = !!(e && e.detail && e.detail.on); this.apply(); });
      w.addEventListener('cf:optic', () => this.apply());
      const wake = () => { if (this._idleFaded) { this._idleFaded = false; this.apply(); } this._resetIdle(); };
      ['pointerdown', 'keydown', 'touchstart'].forEach(ev => w.addEventListener(ev, wake, { passive: true }));
      w.addEventListener('resize', () => { const p = detectProfile(); if (p !== this._profile) { this.load(p); } this.apply(); });
      w.addEventListener('orientationchange', () => { this.load(detectProfile()); this.apply(); });
    }
    this._resetIdle();
  },
  _resetIdle() {
    const w = WIN(); if (!w) return;
    clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      if (this._raw.global.idleFade && !this._editing) { this._idleFaded = true; this.apply(); }
    }, 3000);
  },
};

/* 全局暴露（工程主程通过 window.HudLayout.apply() 在对局启动时调用） */
if (typeof window !== 'undefined') {
  window.HudLayout = HudLayout;
  HudLayout.init();
}
