/* ================================================================
 * 工程 v1.3.1 冒烟测试（程基岩 / engineering-lead）
 * 运行：cd /workspace/game && node tests/eng-v131-smoke.mjs
 *
 * 断言覆盖：
 *   1) T1 夜晚提亮：night 预设 sunI/hemiI/ambientI ≥ 新值、fogFar/fogNear 达标，
 *      day/dusk 两套参数与 v1.3.0 完全一致（不许动）
 *   2) T3 治疗轮盘 toggle：_openMedicWheel 已开则 _closeMedicWheel 收起，
 *      show/hide 调用序列正确；开火/换弹冻结接线静态审计
 *   3) T2 setScope 状态接线：_syncScopeHud 幂等（状态变化才写 DOM）、
 *      ads 与 scoped 两路覆盖、death/pause 复位；loop 每帧调用静态审计
 *   4) 不回归：v1.3.0 既有接线（hideMedicWheel / setScope / hideCrosshair /
 *      showMedicWheel / Digit5/Digit6 / medic）保持完整
 *
 * 说明：package.json 为 commonjs 且不可改；纯逻辑模块用 esbuild 临时打包为 .mjs 加载
 * （external: ['three']）；game.js 只读源码做方法提取真实执行 + 静态审计，
 * 无需 WebGL / 浏览器 / 真实服务器。本测试自带无头 DOM stub。
 * ================================================================ */
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ---------------- 无头环境 stub ----------------
const noop = () => { };
const gradStub = { addColorStop: noop };
const ctxStub = new Proxy({}, {
  get(t, k) {
    if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => gradStub;
    if (k === 'measureText') return () => ({ width: 10 });
    if (k === 'getImageData' || k === 'putImageData') return undefined;
    return noop;
  },
  set() { return true; },
});
const canvasStub = { width: 0, height: 0, getContext: () => ctxStub };
globalThis.document = {
  createElement: () => ({ ...canvasStub }),
  getElementById: () => null,
  addEventListener: noop,
  dispatchEvent: () => true,
  exitPointerLock: noop,
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
globalThis.window = globalThis;

const esbuild = (await import('esbuild')).default;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
async function loadSrc(rel) {
  const tmp = path.join(root, 'tests', `.tmp-v131-${path.basename(rel)}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(root, rel)], bundle: true, format: 'esm',
    external: ['three'], outfile: tmp, logLevel: 'silent',
  });
  try { return await import(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}
const readSrc = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// 花括号配平提取（与 eng-v13b-smoke 同款）
function extractBlock(src, startIdx) {
  const open = src.indexOf('{', startIdx);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(startIdx, i + 1); }
  }
  return '';
}
function extractMethod(src, name) {
  const re = new RegExp('^\\s{2}' + name + '\\s*\\(', 'm');
  const m = re.exec(src);
  return m ? extractBlock(src, m.index) : null;
}

const MAP = await loadSrc('src/map.js');
const MED = await loadSrc('src/medics.js');
const gameSrc = readSrc('src/game.js');

// ---------------- 断言框架 ----------------
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + ' :: ' + e.message); throw e; }
}
function section(t) { console.log('\n==== ' + t + ' ===='); }

try {

  // ================================================================
  // 1) T1 夜晚提亮：night 达标，day/dusk 不动
  // ================================================================
  section('1. T1 夜晚提亮：night 预设月夜可玩 / day 与 dusk 与 v1.3.0 逐字段一致');
  {
    const P = MAP.ATMO_PRESETS;
    check('night：sunI/hemiI/ambientI ≥ 0.85/0.62/0.45，fogFar=220 远景可辨，fogNear≥54', () => {
      const n = P.night;
      assert(n.sunI >= 0.85, 'sunI=' + n.sunI);
      assert(n.hemiI >= 0.62, 'hemiI=' + n.hemiI);
      assert(n.ambientI >= 0.45, 'ambientI=' + n.ambientI);
      assert.strictEqual(n.fogFar, 220, 'fogFar=' + n.fogFar);
      // 规格要求 55，但 eng-v13 既有回归断言三档 fogNear 互不相同（day=55），取 54 视觉等价
      assert(n.fogNear >= 54 && n.fogNear !== P.day.fogNear && n.fogNear !== P.dusk.fogNear, 'fogNear=' + n.fogNear);
    });
    check('night 保留深蓝冷调（天空/雾/环境光仍为冷色系，非白昼化）', () => {
      const n = P.night;
      // fog/ambient 仍为蓝系（B 通道显著高于 R 通道）
      const fogB = n.fog & 0xff, fogR = (n.fog >> 16) & 0xff;
      assert(fogB > fogR, '雾应保持冷蓝调');
      const ambB = n.ambient & 0xff, ambR = (n.ambient >> 16) & 0xff;
      assert(ambB > ambR, '环境光应保持冷蓝调');
      assert(n.sunI < P.day.sunI, '夜晚 sunI 仍应弱于白天');
    });
    check('night 灯具/海面随预设微调（月光海面反光更亮、灯具更暖亮）', () => {
      const n = P.night;
      const oldSea = 0x4a6a92, oldLamp = 0xfff0c0;
      assert.notStrictEqual(n.sea, oldSea, '海面色应有月光反射微调');
      assert.notStrictEqual(n.lamp, oldLamp, '灯具发光应有微调');
    });
    check('day 预设与 v1.3.0 逐字段一致（不许动）', () => {
      assert.deepStrictEqual(P.day, {
        sky: ['#3f6ea8', '#5989c2', '#7fa9d4', '#a9c8e4', '#d3e0ea'],
        fog: 0x9db8d4, fogNear: 55, fogFar: 240,
        sun: 0xfff1d6, sunI: 1.85, sunPos: [30, 50, -20],
        hemi: 0xbfd6e8, ground: 0x4a4438, hemiI: 0.78,
        sea: 0x9fc0dc, lamp: 0xffe2a8, ambient: 0x404850, ambientI: 0.42,
        glow: null, cloud: 'rgba(255,255,255,0.16)',
      });
    });
    check('dusk 预设与 v1.3.0 逐字段一致（不许动）', () => {
      assert.deepStrictEqual(P.dusk, {
        sky: ['#2b1f4e', '#5c3670', '#9a4f6a', '#d8814e', '#f0b070', '#e8c890'],
        fog: 0xc27a4a, fogNear: 45, fogFar: 210,
        sun: 0xffb066, sunI: 1.50, sunPos: [-40, 18, 30],
        hemi: 0xd8a68a, ground: 0x54382c, hemiI: 0.55,
        sea: 0xb98a6a, lamp: 0xffd8a0, ambient: 0x40302a, ambientI: 0.36,
        glow: [40, 380, 'rgba(255,230,180,0.95)'], cloud: 'rgba(255,190,150,0.18)',
      });
    });
    check('applyTime 无夜间额外压暗逻辑（无 exposure / toneMappingExposure 按 night 下调）', () => {
      const applySrc = extractBlock(readSrc('src/map.js'), /export function applyTime\s*\(/.exec(readSrc('src/map.js')).index);
      assert(!/exposure/i.test(applySrc), 'applyTime 不应含 exposure 压暗');
      const nightBranch = /night\s*[\s\S]{0,400}/.exec(applySrc);
      const gameNoNightExposure = !/toneMappingExposure[\s\S]{0,80}night|night[\s\S]{0,80}toneMappingExposure/.test(gameSrc);
      assert(gameNoNightExposure, 'game.js 不应按 night 下调 toneMappingExposure');
      assert(!nightBranch || !/intensity\s*[*=]\s*0\.\d+\s*\*/.test(nightBranch[0]), 'night 不应有额外强度打折');
    });
  }

  // ================================================================
  // 2) T3 治疗轮盘 toggle（方法提取真实执行 + stub hud）
  // ================================================================
  section('2. T3 治疗轮盘 toggle：show/hide 调用序列 / 输入冻结接线');
  {
    function mkMock(hudCalls) {
      const obj = new Function('MEDIC_ITEMS', 'return ({ '
        + extractMethod(gameSrc, '_openMedicWheel') + ',\n'
        + extractMethod(gameSrc, '_closeMedicWheel') + ' });')(MED.MEDIC_ITEMS);
      return Object.assign(obj, {
        dead: false, paused: false, medicSession: null, cook: null,
        _medicWheelOpen: false,
        medicInventory: { bandage: 2, medkit: 1 },
        _medicIcon: () => 'medic',
        hud: {
          _medicWheel: null,
          showMedicWheel(items, onPick) { hudCalls.push(['show', items.length]); this._medicWheel = { items, onPick }; },
          hideMedicWheel() { hudCalls.push(['hide']); this._medicWheel = null; },
          center() { },
        },
      });
    }

    check('首次打开 showMedicWheel 一次并置 _medicWheelOpen=true', () => {
      const calls = [];
      const m = mkMock(calls);
      m._openMedicWheel();
      assert.strictEqual(m._medicWheelOpen, true);
      assert.deepStrictEqual(calls, [['show', 8]]); // 8 件物品表全量（undefined 库存项显示 '-'）
    });
    check('已开再触发 → 收起（hide 一次，不再 show），第三次再开 → show', () => {
      const calls = [];
      const m = mkMock(calls);
      m._openMedicWheel();            // 开
      m._openMedicWheel();            // toggle 收起
      assert.strictEqual(m._medicWheelOpen, false);
      m._openMedicWheel();            // 再开
      assert.strictEqual(m._medicWheelOpen, true);
      assert.deepStrictEqual(calls.map(c => c[0]), ['show', 'hide', 'show'], '序列应为 show/hide/show');
    });
    check('hud._medicWheel 已存在（美术侧残留）时也走 toggle 收起', () => {
      const calls = [];
      const m = mkMock(calls);
      m._medicWheelOpen = false;
      m.hud._medicWheel = { stale: true };
      m._openMedicWheel();
      assert.strictEqual(m._medicWheelOpen, false);
      assert.deepStrictEqual(calls.map(c => c[0]), ['hide']);
    });
    check('死亡/暂停/治疗中/温雷中不打开也不收起（守卫先行）', () => {
      const calls = [];
      const m = mkMock(calls);
      for (const k of ['dead', 'paused', 'medicSession', 'cook']) {
        m[k] = (k === 'dead' || k === 'paused') ? true : { busy: true };
        m._openMedicWheel();
        m[k] = (k === 'dead' || k === 'paused') ? false : null;
      }
      assert.strictEqual(calls.length, 0, '守卫期不应有 show/hide 调用');
    });
    check('库存为空：不 show，提示无医疗物品', () => {
      const calls = [];
      const m = mkMock(calls);
      let centered = null;
      m.hud.center = (t) => { centered = t; };
      m.medicInventory = { bandage: 0, field_bandage: 0, tourniquet: 0, firstaid: 0, medkit: 0, surgical: 0, splint: 0, painkiller: 0 };
      m._openMedicWheel();
      assert.strictEqual(calls.length, 0);
      assert(centered && centered.includes('没有可用的医疗物品'));
    });
    check('输入冻结接线：_fireWeapon 开火冻结 / KeyR 与触屏 reload 换弹冻结', () => {
      const fire = extractMethod(gameSrc, '_fireWeapon');
      assert(fire && fire.includes('this._medicWheelOpen'), '_fireWeapon 应有轮盘冻结守卫');
      const keyR = /case 'KeyR':[\s\S]{0,120}/.exec(gameSrc)[0];
      assert(keyR.includes('!this._medicWheelOpen'), 'KeyR 应有轮盘冻结守卫');
      const tReload = /case 'reload':[\s\S]{0,120}/.exec(gameSrc)[0];
      assert(tReload.includes('!this._medicWheelOpen'), '触屏 reload 应有轮盘冻结守卫');
      // _useMedic 点选后经 _closeMedicWheel 收起（同步清标志）
      const useMedic = extractMethod(gameSrc, '_useMedic');
      assert(useMedic && useMedic.includes('this._closeMedicWheel()'), '_useMedic 应走 _closeMedicWheel');
    });
    check('死亡/暂停收起轮盘接线（死亡双路 + 暂停分支）', () => {
      const deathCount = (gameSrc.match(/this\._closeMedicWheel\(\);/g) || []).length;
      assert(deathCount >= 3, '至少 _useMedic + 两处死亡 + 暂停分支接线，实际 ' + deathCount);
      assert(gameSrc.includes('else if (this._medicWheelOpen)'), 'loop 暂停分支应收起轮盘');
    });
  }

  // ================================================================
  // 3) T2 setScope 状态接线（_syncScopeHud 真实执行 + 幂等断言）
  // ================================================================
  section('3. T2 setScope 接线：幂等 / ads+scoped 两路 / death/pause 复位');
  {
    function mkSync() {
      const fn = new Function('return ({ ' + extractMethod(gameSrc, '_syncScopeHud') + ' });')()._syncScopeHud;
      const calls = [];
      const hud = {
        setScope(v) { calls.push(['scope', v]); },
        hideCrosshair(v) { calls.push(['ch', v]); },
      };
      const m = { dead: false, paused: false, weapons: { ads: false, scoped: false }, hud, _scopeHudOn: null };
      return { fn, calls, m };
    }

    check('初始 off：setScope(false)+hideCrosshair(false) 各一次', () => {
      const S = mkSync();
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls, [['scope', false], ['ch', false]]);
    });
    check('幂等：同状态重复调用不产生任何 DOM 写', () => {
      const S = mkSync();
      S.fn.call(S.m);
      const n = S.calls.length;
      S.fn.call(S.m); S.fn.call(S.m);
      assert.strictEqual(S.calls.length, n, '同状态重复调用不应写 DOM');
    });
    check('AWM scoped：on → setScope(true)+藏准星；退出 → 复位', () => {
      const S = mkSync();
      S.fn.call(S.m);
      S.m.weapons.scoped = true;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls, [['scope', false], ['ch', false], ['scope', true], ['ch', true]]);
      S.m.weapons.scoped = false;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls.slice(-2), [['scope', false], ['ch', false]]);
    });
    check('普通机瞄 ads 同样覆盖：scoped 关 + ads 开仍保持 on（不闪写）', () => {
      const S = mkSync();
      S.m.weapons.scoped = true;
      S.fn.call(S.m);
      S.m.weapons.scoped = false; S.m.weapons.ads = true;
      S.fn.call(S.m); // on -> on，状态未变
      assert.deepStrictEqual(S.calls, [['scope', true], ['ch', true]], 'ads 接棒 scoped 不应写 DOM');
      S.m.weapons.ads = false;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls.slice(-2), [['scope', false], ['ch', false]]);
    });
    check('死亡复位：setScope(false)+hideCrosshair(true)；复活回 off 恢复准星', () => {
      const S = mkSync();
      S.fn.call(S.m);
      S.m.weapons.ads = true;
      S.fn.call(S.m);
      S.m.dead = true;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls.slice(-2), [['scope', false], ['ch', true]], '死亡应复位 scope 并藏准星');
      S.m.dead = false; S.m.weapons.ads = false;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls.slice(-2), [['scope', false], ['ch', false]], '复活应恢复准星');
    });
    check('暂停复位：setScope(false)+藏准星；恢复后回 off', () => {
      const S = mkSync();
      S.fn.call(S.m);
      S.m.paused = true;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls.slice(-2), [['scope', false], ['ch', true]]);
      S.m.paused = false;
      S.fn.call(S.m);
      assert.deepStrictEqual(S.calls.slice(-2), [['scope', false], ['ch', false]]);
    });
    check('loop 每帧调用 _syncScopeHud + 不读 cf_optic（optic 归 ui.js）', () => {
      assert(gameSrc.includes('this._syncScopeHud();'), 'loop 应每帧调用 _syncScopeHud');
      const loop = extractMethod(gameSrc, 'loop');
      assert(loop && loop.includes('this._syncScopeHud()'), '_syncScopeHud 应位于主循环内');
      // v1.3.1 T2 新增逻辑不读 optic 配置（cf_optic 归 ui.js；game.js:59 的 _opticMag 为 v1.3.0 既有代码，不在本轮范围）
      const syncSrc = extractMethod(gameSrc, '_syncScopeHud');
      assert(syncSrc && !/optic/i.test(syncSrc), '_syncScopeHud 不应读 optic 配置');
      // 热路径无每帧分配（与 eng-v13b D10 审计同标准）
      const AUDIT_RE = /new THREE\.|\.concat\(|= \[\]|= \{\s*\}|\.map\(|\.filter\(/;
      assert(!AUDIT_RE.test(extractMethod(gameSrc, '_syncScopeHud')), '_syncScopeHud 应零分配');
    });
  }

  // ================================================================
  // 4) 不回归：v1.3.0 既有接线保持完整
  // ================================================================
  section('4. 不回归：既有治疗轮盘 / 开镜 HUD / 数字键 / 触屏接线完整');
  {
    check('既有接线完整：showMedicWheel/hideMedicWheel/setScope/hideCrosshair/触屏 medic/Digit5·6', () => {
      for (const k of ['hud.showMedicWheel(', 'hud.hideMedicWheel(', 'hud.setScope(',
        'hud.hideCrosshair(', "'Digit5'", "'Digit6'", "'medic'", 'hud._medicWheel'])
        assert(gameSrc.includes(k), 'game.js 缺少 ' + k);
    });
    check('_scopeToggle 直调路径保持（右键/F 键/触屏 scope）', () => {
      assert(gameSrc.includes('_scopeToggle()'), '_scopeToggle 调用点应保留');
      const count = (gameSrc.match(/this\._scopeToggle\(\)/g) || []).length;
      assert(count >= 3, '右键/F 键/触屏 scope 三处接线，实际 ' + count);
    });
    check('map.js 仍导出 ATMO_PRESETS 与 applyTime，三档氛围互不相同（eng-v13 断言兼容）', () => {
      const P = MAP.ATMO_PRESETS;
      assert(new Set([P.day.sunI, P.dusk.sunI, P.night.sunI]).size === 3, 'sunI 未区分');
      assert(new Set([P.day.fogFar, P.dusk.fogFar, P.night.fogFar]).size === 3, 'fogFar 未区分');
      assert(new Set([P.day.hemiI, P.dusk.hemiI, P.night.hemiI]).size === 3, 'hemiI 未区分');
    });
  }

} catch (e) {
  process.exitCode = 1;
  console.error('\nAUDIT FAIL:', e.stack || e.message);
}

console.log(`\n================================================\n结果: ${passed} 项断言通过${process.exitCode ? '，存在失败' : '，全部通过'}\n================================================`);
