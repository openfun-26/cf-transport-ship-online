/* ================================================================
 * 运输船 Online · v1.3.0 批次 1 · 美术侧冒烟测试
 * 运行：cd /workspace/game && node tests/art-v13-smoke.mjs
 *
 * 断言覆盖（用户验证要求）：
 *   1. src/icons.js 全部图标存在且是合法 SVG（24×24 / stroke=currentColor / 线宽 1.75）
 *   2. 全局零 emoji：ui.js / touch.js / index.template.html 及全部美术侧源文件
 *      Unicode 正则扫描 = 0；game.js 按契约 9 归属工程主程（未清除则 WARN 外部待办）
 *   3. buildViewModel() 返回字段齐全且 env.mapping === EquirectangularReflectionMapping
 *   4. 四把枪每把结构件数量 >= 25（真实 three 场景图 traverse 计数）
 *   5. WeaponSystem 全部动作状态机连续驱动不抛错
 *   6. layout.js 位置/缩放/透明度边界 + 导入导出往返一致 + 版本迁移 + 键位冲突
 *   7. 用真实 three（node_modules 已装）跑纯场景图计算
 *
 * 说明：package.json 为 commonjs 且不可改动；源码用 ESM import，直接 import .js 会被
 * 按 CJS 解析。这里把 src/*.js 镜像为 tests/.cache/*.mjs，并把相对 import 的
 * './x.js' 改写为 './x.mjs' 后按 ESM 加载（裸导入 'three' 正常解析）。
 * ================================================================ */
import * as THREE from 'three';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/* ---------------- 断言框架 ---------------- */
let pass = 0, fail = 0;
const warns = [];
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function warn(msg) { warns.push(msg); console.log('  WARN ' + msg); }
function section(t) { console.log('\n== ' + t + ' =='); }

const ROOT = new URL('../', import.meta.url);
const readSrc = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

/* ---------------- 最小 DOM stub ----------------
 * weapons.js 用 canvas 2d 画环境贴图/铭文；layout.js / buttons.js 顶层对
 * document 做能力探测（getElementById/querySelectorAll 需可调用）。
 * 故意不定义 window/localStorage，令 layout.js 的 init()、vibrate 等浏览器分支跳过。 */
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
const elStub = () => ({
  width: 0, height: 0, style: { setProperty() {}, removeProperty() {} },
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  dataset: {}, setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
  addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {},
  setPointerCapture() {}, releasePointerCapture() {},
  getContext: () => ctxStub, innerHTML: '', textContent: '',
  querySelector() { return null; }, querySelectorAll() { return []; },
  focus() {}, blur() {}, click() {}, closest() { return null; },
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; },
});
globalThis.document = {
  createElement: () => elStub(),
  getElementById: () => null,
  querySelectorAll: () => [],
  querySelector: () => null,
  addEventListener() {}, removeEventListener() {},
  readyState: 'complete',
  documentElement: { style: { setProperty() {} } },
  body: { appendChild() {} },
};

/* ---------------- 镜像源码为 .mjs 并按 ESM 加载 ---------------- */
const CACHE = new URL('./.cache/', import.meta.url);
mkdirSync(CACHE, { recursive: true });
const NAMES = ['weapons', 'remote', 'effects', 'audio', 'ui', 'touch', 'layout', 'icons', 'buttons'];
for (const name of NAMES) {
  let src = readSrc(`src/${name}.js`);
  src = src.replace(/from '(\.\/[^']+)\.js'/g, "from '$1.mjs'");
  writeFileSync(new URL(`./.cache/${name}.mjs`, import.meta.url), src);
}
const cacheHref = (name) => pathToFileURL(new URL(`./.cache/${name}.mjs`, import.meta.url).pathname).href;
const load = (name) => import(cacheHref(name));

/* 合法 SVG 片段判定：不含脚本/外部引用，含可见图元标签 */
const SVG_BODY_OK = (s) =>
  typeof s === 'string' && s.length > 0 &&
  /<(path|circle|rect|line|polyline|polygon|ellipse|g)\b/.test(s) &&
  !/<script|onerror=|onload=|href=|url\(/i.test(s);

/* 全局 emoji 正则：主 emoji 平面 + 杂项符号(含 U+2630 三横线) + 变体选择符。
 * 排除 U+2190-21FF 箭头区段（→ 是普通文本符号，非 emoji，源码注释中广泛使用）。 */
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
const emojiHits = (text) => text.match(EMOJI_RE) || [];

/* ================================================================
 * 1. 模块加载完整性（新模块均经 ui.js/touch.js 链进入 bundle 的间接验证）
 * ================================================================ */
section('1. 模块加载完整性');
const icons = await load('icons');
const weapons = await load('weapons');
const layout = await load('layout');
const buttonsMod = await load('buttons');
const uiMod = await load('ui');
const touchMod = await load('touch');
const effectsMod = await load('effects');
const audioMod = await load('audio');
const remoteMod = await load('remote');
check('icons.js 可 ESM 加载并导出 ICONS', icons && typeof icons.ICONS === 'object' && !!icons.ICONS);
check('weapons.js 导出 buildViewModel / WeaponSystem / WEAPONS / SLOT_ORDER',
  typeof weapons.buildViewModel === 'function' && typeof weapons.WeaponSystem === 'function' &&
  !!weapons.WEAPONS && !!weapons.SLOT_ORDER);
check('layout.js 导出纯数据层与 HudLayout', typeof layout.sanitizeLayout === 'function' && !!layout.HudLayout);
check('ui.js / touch.js / effects.js / audio.js / remote.js 主类齐全',
  typeof uiMod.HUD === 'function' && typeof touchMod.TouchControls === 'function' &&
  typeof effectsMod.Effects === 'function' && typeof audioMod.AudioFX === 'function' &&
  typeof remoteMod.RemotePlayers === 'function');
check('buttons.js 导出 OPTIC_VALUES / ATMO_VALUES',
  Array.isArray(buttonsMod.OPTIC_VALUES) && Array.isArray(buttonsMod.ATMO_VALUES));

/* ================================================================
 * 2. icons.js 全部图标合法 SVG
 * ================================================================ */
section('2. icons.js 图标库');
const { ICONS, ICON_VIEWBOX, icon, iconNames } = icons;
check('ICON_VIEWBOX === "0 0 24 24"', ICON_VIEWBOX === '0 0 24 24');
const keys = Object.keys(ICONS);
check('ICONS 数量 >= 40（覆盖需求清单 A4）', keys.length >= 40);
// 需求 A4 必备图标（按 icons.js 实际 key 名）
const REQUIRED = [
  'fire', 'scope', 'jump', 'crouch', 'prone', 'reload', 'swap', 'grenade', 'melee', 'medic',
  'scoreboard', 'pause', 'exit', 'refresh', 'create', 'match', 'lock', 'users', 'day', 'dusk',
  'night', 'headshot', 'hit', 'health', 'armor', 'radar', 'settings', 'close', 'check',
  'warning', 'spinner', 'uav', 'airstrike', 'helicopter', 'airdrop', 'mag', 'optic', 'volume',
];
const missingIcons = REQUIRED.filter((k) => !(k in ICONS));
check('A4 必备图标全部存在（缺失则列出：' + missingIcons.join(',') + '）', missingIcons.length === 0);
let allBodiesOK = true, allBodiesNoEmoji = true;
for (const k of keys) {
  if (!SVG_BODY_OK(ICONS[k])) { allBodiesOK = false; console.log('       非法 SVG 片段: ' + k); }
  if (emojiHits(ICONS[k]).length) { allBodiesNoEmoji = false; console.log('       含 emoji: ' + k); }
}
check('每个 ICONS[key] 均为合法 SVG 图元片段（无 script/外部引用）', allBodiesOK);
check('每个 ICONS[key] 零 emoji', allBodiesNoEmoji);
// icon(name,size) 返回完整合法 SVG
const sample = icon('fire', 24);
check('icon("fire",24) 返回完整 <svg> 且含 stroke="currentColor" / 线宽 1.75 / 圆角端点',
  /^<svg /.test(sample) && /viewBox="0 0 24 24"/.test(sample) &&
  /stroke="currentColor"/.test(sample) && /stroke-width="1.75"/.test(sample) &&
  /stroke-linecap="round"/.test(sample) && /<\/svg>$/.test(sample));
check('icon("fire",24) 含 width/height=24 且零外部请求',
  /width="24"/.test(sample) && /height="24"/.test(sample) && !/href=|url\(/i.test(sample));
const unknown = icon('__no_such_icon__', 18);
check('icon(未知名) 回退为合法 SVG 且不抛错', /^<svg /.test(unknown) && /width="18"/.test(unknown));
check('iconNames() 与 ICONS 键一致', JSON.stringify(iconNames()) === JSON.stringify(keys));

/* ================================================================
 * 3. 全局零 emoji（Unicode 正则）
 * ================================================================ */
section('3. 全局零 emoji 扫描');
const OWNED = [
  'src/ui.js', 'src/touch.js', 'index.template.html',
  'src/weapons.js', 'src/effects.js', 'src/audio.js', 'src/remote.js',
  'src/icons.js', 'src/buttons.js', 'src/layout.js',
];
for (const f of OWNED) {
  const h = emojiHits(readSrc(f));
  check(`${f} emoji = 0${h.length ? '（命中 ' + h.join('') + '）' : ''}`, h.length === 0);
}
// game.js：契约 9 明确 src/game.js:386 的爆头提示归工程主程，本测试严禁改动该文件。
// 已清除则 PASS；若仍为已知项（U+1F4A5 爆头 emoji）则记为外部待办 WARN，不计入失败；
// 出现任何其它新 emoji 则 FAIL。
const gHits = emojiHits(readSrc('src/game.js'));
if (gHits.length === 0) {
  check('src/game.js emoji = 0（工程主程已清除）', true);
} else if (gHits.every((c) => c === '\u{1F4A5}')) {
  check('src/game.js emoji 仅剩契约 9 已知项（工程主程待办）', true);
  warn(`src/game.js 仍有 ${gHits.length} 处 U+1F4A5（爆头提示 L386），按契约 9 归工程主程；` +
       `本美术侧测试无权改动，记为外部待办，等其合并后本项自动转为全绿。`);
} else {
  check('src/game.js 出现非预期 emoji', false);
}
// template 关键 DOM 契约
const tpl = readSrc('index.template.html');
check('template 保留 <script>/*__BUNDLE__*/</script> 占位符', tpl.includes('/*__BUNDLE__*/'));
check('template 含 #atmoSelect data-v="day"（3 项）/ #opticSelect data-v="reddot"（4 项）',
  /id="atmoSelect"[^>]*data-v="day"/.test(tpl) && /id="opticSelect"[^>]*data-v="reddot"/.test(tpl));
check('template 含 #openLayoutBtn / #layoutPanel / openLayoutBtn 入口',
  /id="openLayoutBtn"/.test(tpl) && /id="layoutPanel"/.test(tpl));
check('template 保留全部既有 DOM id（connStatus/.../vol2Val）',
  ['connStatus','createServerBtn','desktopTip','exitBtn','fov','fovVal','gameCanvasWrap','hud',
   'keysHelp','lobby','mobileTip','nameInput','pauseMenu','quickMatchBtn','quitBtn','reconnect',
   'reconnectQuit','reconnectText','resumeBtn','sens','sens2','sens2Val','sensVal','serverList',
   'serverNameInput','startBtn','svCap','vol','vol2','vol2Val','volVal']
    .every((id) => tpl.includes(`id="${id}"`)));
check('template 含 .sv-atmo 氛围标签 CSS 与 .gbtn / .gbtn-round 按钮样式',
  tpl.includes('.sv-atmo') && tpl.includes('.gbtn-round') && tpl.includes('border-radius: 50% !important'));
check('template 含 A11 样式钩子（安全区/色盲/低端机/小屏/横竖屏）',
  /@media \(max-width: 360px\)/.test(tpl) && /orientation: portrait/.test(tpl) &&
  /\.cb-mode/.test(tpl) && /\.low-end/.test(tpl) && /safe-area-inset/.test(tpl));

/* ================================================================
 * 4. buildViewModel 字段 / env.mapping（真实 three 场景图）
 * ================================================================ */
section('4. buildViewModel 契约（真实 three）');
const { buildViewModel, WeaponSystem, OPTICS } = weapons;
let vm = null;
try { vm = buildViewModel(); } catch (e) { console.log('        buildViewModel 抛错: ' + e.message); }
check('buildViewModel() 不抛错且返回对象', !!vm && typeof vm === 'object');
const FIELDS = ['root', 'gun', 'scope', 'knife', 'nade', 'flash', 'armL', 'armR', 'models', 'mags', 'muzzles', 'env'];
check('返回字段 root/gun/scope/knife/nade/flash/armL/armR/models/mags/muzzles/env 全部保留',
  !!vm && FIELDS.every((f) => vm[f] !== undefined && vm[f] !== null));
check('vm.root 为真实 THREE.Object3D', !!vm && vm.root instanceof THREE.Object3D);
check('vm.env.mapping === THREE.EquirectangularReflectionMapping',
  !!vm && vm.env.mapping === THREE.EquirectangularReflectionMapping);
check('vm.env.isCanvasTexture === true（程序化环境贴图，零外部请求）', !!vm && vm.env.isCanvasTexture === true);
check('vm.mags / vm.muzzles 覆盖四把枪',
  !!vm && ['ak47','m4a1','awm','mp5'].every((w) => vm.mags[w] && vm.muzzles[w]));
// 真实场景图计算：统计灯光 / Mesh / 枪口焰挂载
let dirLights = 0, meshCount = 0;
if (vm) vm.root.traverse((o) => { if (o.isDirectionalLight) dirLights++; if (o.isMesh) meshCount++; });
check('场景图 traverse：root 下 >= 2 盏 DirectionalLight 补光', dirLights >= 2);
check('场景图 traverse：Mesh 总数 >= 100（拟真建模非占位）', meshCount >= 100);
// flash 初始挂在 root，需经 WeaponSystem._vmTick 驱动后自动重挂到当前武器 muzzle
const _flashWs = new WeaponSystem(['ak47']);
_flashWs.switchSlot(2);   // 切到 mp5
_flashWs.update(1 / 60);  // 驱动 _vmTick
check('vm.flash 经 _vmTick 驱动后自动挂到当前武器(mp5) muzzle（旧契约）',
  !!vm && vm.flash.parent === vm.muzzles.mp5);
check('OPTICS 含 iron/reddot/holo/acog/sniper 且各带独立倍率/开镜/后坐参数',
  !!OPTICS && ['iron','reddot','holo','acog','sniper'].every((k) =>
    OPTICS[k] && typeof OPTICS[k].mag === 'number' && typeof OPTICS[k].adsTime === 'number' &&
    typeof OPTICS[k].recoilMul === 'number'));

/* ================================================================
 * 5. 每把枪结构件 >= 25
 * ================================================================ */
section('5. 枪械结构件数量（A2 >= 25）');
for (const wid of ['ak47', 'm4a1', 'awm', 'mp5']) {
  const c = vm && vm.models[wid] ? vm.models[wid].partCount : -1;
  check(`${wid} 结构件 partCount = ${c} >= 25`, c >= 25);
}

/* ================================================================
 * 6. WeaponSystem 状态机连续驱动不抛错
 * ================================================================ */
section('6. WeaponSystem 状态机');
const ws = new WeaponSystem(['ak47']);
ws.viewmodel = vm; // 双保险（_vmTick 实际取模块级 VM，已由 buildViewModel 设置）
let smOK = true, smErr = '';
try {
  ws.reset(['ak47']);
  void ws.weapon; void ws.wid; void ws.optic; void ws.opticMag;
  ws.switchSlot(1); ws.switchSlot(2); ws.switchSlot(3); ws.switchSlot(4); ws.switchSlot(1);
  ws.next(); ws.next();
  ws.setAds(true); ws.setAds(false); ws.toggleScope(); ws.toggleScope();
  ws.startReload();
  ws.addRecoil(1, false, false);
  ws.consumeRecoil(0.016);
  ws.onLand(0.5);
  void ws.spread(ws.weapon, false, false, false, false);
  ws._vmTick(0.016, false);
  ws._vmTick(0.016);          // 兼容只传 dt 的旧调用
  // 连续 240 帧：开火 / 换弹 / 开镜 / 移动 / 切枪 混合，驱动完整状态机
  for (let i = 0; i < 240; i++) {
    if (i === 20) ws.startReload();
    if (i === 40) ws.setAds(true);
    if (i === 90) { ws.switchSlot(1); ws.setAds(false); }
    if (i === 120) ws.switchSlot(4); // 手雷
    if (i === 150) ws.switchSlot(3); // 刀
    if (i === 170) ws.switchSlot(1);
    if (i === 190) ws.onLand(0.8);
    ws.tryFire(0.016, i % 3 === 0, i % 17 === 0);
    ws.update(0.016, i % 2 === 0);
    ws.consumeRecoil(0.016);
    if (i % 30 === 0) ws.addRecoil(1, false, i % 60 === 0);
  }
} catch (e) { smOK = false; smErr = e && e.stack ? e.stack.split('\n')[0] : String(e); }
check('reset/switchSlot/next/startReload/setAds/toggleScope/update/_vmTick/tryFire/' +
      'consumeRecoil/addRecoil/spread + getter 连续 240 帧不抛错' + (smErr ? '（' + smErr + '）' : ''), smOK);

/* ================================================================
 * 7. layout.js 边界 / 迁移 / 冲突 / 导入导出往返
 * ================================================================ */
section('7. layout.js 数据层');
const {
  clampPos, snap8, clampScale, clampGlobalScale, clampAlpha, clampGlobalAlpha,
  effectiveIconAlpha, guardHitArea, DEFAULT_LAYOUT, sanitizeLayout, migrateLayout,
  detectKeyConflicts, HudLayout, STORAGE_VERSION, STORAGE_KEYS,
} = layout;

check('clampPos 边界：负数->0 / >100->100 / NaN->50',
  clampPos(-5) === 0 && clampPos(150) === 100 && clampPos(NaN) === 50 && clampPos(37.456) === 37.46);
check('snap8 网格吸附：13->16 / 11->8 / 20->24', snap8(13) === 16 && snap8(11) === 8 && snap8(20) === 24);
check('clampScale：0.1->0.7 / 9->1.5 / 9(开火)->1.8',
  clampScale(0.1) === 0.7 && clampScale(9) === 1.5 && clampScale(9, true) === 1.8);
check('clampGlobalScale 全局 0.85~1.2', clampGlobalScale(0.1) === 0.85 && clampGlobalScale(9) === 1.2);
check('clampAlpha 单控件 0.2~1', clampAlpha(0) === 0.2 && clampAlpha(2) === 1);
check('clampGlobalAlpha 全局 0.3~1', clampGlobalAlpha(0) === 0.3 && clampGlobalAlpha(2) === 1);
check('effectiveIconAlpha 可读性保底：低透明时图标 >= 0.55',
  effectiveIconAlpha(0.1) >= 0.55 && effectiveIconAlpha(1) === 1);
check('guardHitArea 保证热区 >= 44px',
  guardHitArea(0.7, 60, 1) * 60 >= 44 - 1e-9 && guardHitArea(1, 78, 1) === 1);
check('detectKeyConflicts 检测同键占用',
  detectKeyConflicts({ a: 'KeyW', b: 'KeyW', c: 'KeyA' }).some((c) => c.key === 'KeyW' && c.actions.length === 2) &&
  detectKeyConflicts({ a: 'KeyW', b: 'KeyA' }).length === 0);
check('STORAGE_KEYS 含横屏/竖屏/PC 三套独立存档',
  !!STORAGE_KEYS['mobile.landscape'] && !!STORAGE_KEYS['mobile.portrait'] && !!STORAGE_KEYS.pc);

// 幂等性
const dirty = {
  v: STORAGE_VERSION, profile: 'mobile.landscape',
  global: { scale: 9, alpha: -1, idleFade: false, adsHide: false },
  controls: { btnFire: { x: 150, y: -3, scale: 9, alpha: 0 }, joyZone: { x: 33.333, y: 66.666, scale: 0.4, alpha: 2 } },
  keys: { forward: 'KeyZ', jump: 'Space' }, presets: [{ name: 'A', raw: {} }],
};
const once = sanitizeLayout(dirty);
const twice = sanitizeLayout(once);
check('sanitizeLayout 幂等（sanitize(sanitize(x)) 深度一致）', JSON.stringify(once) === JSON.stringify(twice));
check('sanitizeLayout 钳制越界值（x<=100 / scale<=1.8 / alpha>=0.2）',
  once.controls.btnFire.x === 100 && once.controls.btnFire.scale <= 1.8 &&
  once.controls.btnFire.alpha >= 0.2 && once.global.scale === 1.2 && once.global.alpha === 0.3);
check('DEFAULT_LAYOUT 字段完整（v/profile/global/controls/keys/presets）',
  ['v','profile','global','controls','keys','presets'].every((k) => k in DEFAULT_LAYOUT()));

// 版本迁移：旧扁平结构
const oldFlat = { pos: { btnFire: [30, 40] }, size: { btnFire: 2 }, opacity: { btnFire: 0.5 }, keys: { forward: 'KeyW' } };
const mig = migrateLayout(oldFlat);
check('migrateLayout 旧结构（pos/size/opacity）迁移到 v2 且保留 x/y',
  mig.v === STORAGE_VERSION && mig.controls.btnFire.x === 30 && mig.controls.btnFire.y === 40);
check('migrateLayout 结果已规范化（幂等）', JSON.stringify(migrateLayout(mig)) === JSON.stringify(sanitizeLayout(mig)));
check('migrateLayout(null/垃圾) 回退默认且不抛错', migrateLayout(null).v === STORAGE_VERSION && migrateLayout('x').controls.btnFire);

// HudLayout 导入导出往返
HudLayout.setRaw(dirty);
const codeA = HudLayout.export();
const okImport = HudLayout.import(codeA);
const codeB = HudLayout.export();
check('HudLayout.import(export()) 返回 true', okImport === true);
check('导出 -> 导入 -> 导出 往返完全一致（JSON 逐字节相同）', codeA === codeB);
check('HudLayout.import(非法字符串) 返回 false', HudLayout.import('not-json') === false);
check('HudLayout.import({}) 返回 false（无结构字段）', HudLayout.import({}) === false);
check('HudLayout.import([数组]) 返回 false', HudLayout.import([]) === false);
check('HudLayout.reset() 恢复默认且 profile 归位', (() => { const r = HudLayout.reset(); return r.v === STORAGE_VERSION && r.controls.btnFire.scale === 1; })());
check('window.HudLayout 契约方法齐全（apply/open/export/import/reset）',
  ['apply','open','export','import','reset'].every((m) => typeof HudLayout[m] === 'function'));

/* ---------------- 结果 ---------------- */
console.log('\n================================================');
if (warns.length) { console.log('外部待办 WARN（不计入失败）:'); for (const w of warns) console.log('  - ' + w); }
console.log(`结果: ${pass} 通过, ${fail} 失败, ${warns.length} WARN`);
console.log('================================================');
if (fail > 0) process.exit(1);
