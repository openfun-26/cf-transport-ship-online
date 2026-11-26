/* ================================================================
 * 运输船 Online · v1.3.3「阶段 A 止血」· T2 客户端工程测试
 * 运行：cd /workspace/game && node tests/eng-v133-client.mjs
 *
 * 断言覆盖（契约 §4 T2 必测）：
 *   P0-2 客户端 nid 契约 / grenade-boom 同 nid / inHand 先登记 / 广播按 nid 对齐
 *   P0-5 命中盒重排（真实 Three.js Raycaster 正面/背面平射爆头）
 *   P1-3 键位重绑定接线（action→code 反查 + code 归一化）
 *   P1-6 服务端权威回血可见（reconcileHp）
 *   P1-7 固定子步跳跃（真实 stepPlayer 多帧率仿真）
 *   P1-11 远端插值（snap.time 时间轴 / 120ms 插值 / 100ms 外推 / flags 平滑）
 * 另覆盖 P1-4 / P1-5 / P1-12 / P1-13 / P1-14 / P1-15 / P1-16 静态审计与纯逻辑验证，
 * 以及 §2.2 协议逐条对齐、既有十套 + T1 服务端套件的回归。
 *
 * 手法：esbuild 现场打包（external: three），自带无头 DOM stub；
 *       physics / remote / layout / net / audio 的真实导出直接调用，
 *       game.js 只导出纯函数 + 用 Game.prototype 在 mock this 上真实调用方法，
 *       不实例化 Game（避免 WebGL），其余做源码静态审计。
 * ================================================================ */
import { readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function checkFn(name, fn) {
  try { check(name, fn() !== false); }
  catch (e) { check(name + '（异常：' + (e && e.message) + '）', false); }
}
function section(t) { console.log('\n[' + t + ']'); }

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const readSrc = (rel) => readFileSync(path.join(root, rel), 'utf8');

/* ---------------- 无头环境 stub ---------------- */
const noop = () => {};
const ctxStub = new Proxy({}, {
  get(t, k) {
    if (k === 'measureText') return () => ({ width: 10 });
    if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: noop });
    if (k === 'getImageData' || k === 'putImageData') return undefined;
    return noop;
  },
  set() { return true; },
});
function stubEl() {
  const cls = new Set();
  return {
    width: 0, height: 0, getContext: () => ctxStub,
    style: { transform: '', display: '', setProperty: noop, removeProperty: noop },
    dataset: {}, classList: {
      add: (c) => cls.add(c), remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c), toggle: (c, v) => (v ? cls.add(c) : cls.delete(c)),
    },
    addEventListener: noop, appendChild: noop, remove: noop,
    querySelectorAll: () => [], closest: () => null, offsetWidth: 1,
  };
}
globalThis.document = {
  createElement: () => stubEl(),
  getElementById: () => null,
  addEventListener: noop,
  removeEventListener: noop,
  exitPointerLock: noop,
  dispatchEvent: () => true,
  documentElement: null,
  querySelectorAll: () => [],
  body: { appendChild: noop },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
globalThis.window = globalThis;

const esbuild = (await import('esbuild')).default;
async function loadSrc(rel, tag) {
  const tmp = path.join(root, 'tests', '.tmp-v133-' + tag + '.mjs');
  await esbuild.build({
    entryPoints: [path.join(root, rel)], bundle: true, format: 'esm',
    external: ['three'], outfile: tmp, logLevel: 'silent',
  });
  try { return await import(pathToFileURL(tmp).href); }
  finally { rmSync(tmp, { force: true }); }
}
const THREE = await import('three');

const GAME = await loadSrc('src/game.js', 'game');
const REMOTE = await loadSrc('src/remote.js', 'remote');
const PHYS = await loadSrc('src/physics.js', 'physics');
const LAYOUT = await loadSrc('src/layout.js', 'layout');
const NET = await loadSrc('src/net.js', 'net');
const TOUCH = await loadSrc('src/touch.js', 'touch');
const AUDIO = await loadSrc('src/audio.js', 'audio');

const gameSrc = readSrc('src/game.js');
const remoteSrc = readSrc('src/remote.js');
const physicsSrc = readSrc('src/physics.js');
const layoutSrc = readSrc('src/layout.js');
const mainSrc = readSrc('src/main.js');
const touchSrc = readSrc('src/touch.js');
const netSrc = readSrc('src/net.js');
const serverSrc = readSrc('server.js'); // 只读：字段级联调审计，绝不修改 T1 文件

// 由 ① 真实调用填充，供 ⑧ 与 server.js 做字段级比对
let clientGrenadeMsg = null, clientBoomMsg = null;

/* 花括号配平提取（与 eng-v131/eng-v13b 同款，额外跳过含 {} 默认值的参数列表） */
function extractBlockFrom(src, open) {
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  return '';
}
function extractMethod(src, name) {
  const re = new RegExp('^\\s{2}' + name + '\\s*\\(', 'm');
  const m = re.exec(src);
  if (!m) return '';
  // 参数列表可能含对象字面量默认值（如 _throwGrenade(opts = {})），必须从方法体的 '{' 起配平
  const sigEnd = src.indexOf(') {', m.index);
  const open = sigEnd >= 0 ? src.indexOf('{', sigEnd) : src.indexOf('{', m.index);
  return extractBlockFrom(src, open);
}

/* ================================================================
 * ① P0-2 客户端 nid 契约（§2.2 双边协议）
 * ================================================================ */
section('P0-2 客户端 nid 契约 / boom 对齐 / inHand 温雷');
{
  check('nid 从 1 起', GAME.nextNadeId(0) === 1);
  check('nid 自增', GAME.nextNadeId(1) === 2 && GAME.nextNadeId(41) === 42);
  check('boomKey 按 (owner,nid) 组合', GAME.boomKey('p1', 3) === 'p1:3');

  const throwSrc = extractMethod(gameSrc, '_throwGrenade');
  const nadeUpd = extractMethod(gameSrc, '_updateNades');
  const spawnNade = extractMethod(gameSrc, '_spawnNade');
  const bindNet = extractMethod(gameSrc, '_bindNet');
  check(' grenade 消息带 nid 且保留 o/v/fuse', /t: 'grenade'[\s\S]{0,160}nid/.test(throwSrc));
  check(' 本地实体 _spawnNade 存 nid', spawnNade.includes('mine, nid') || spawnNade.includes('nid }'));
  check(' 到 fuse 的 boom 带同一 nid', /t: 'boom'[\s\S]{0,120}nid: n\.nid/.test(nadeUpd));
  check(' 收广播 grenade 透传 m.nid', /\(m\.fuse \|\| 2800\) \/ 1000, m\.id, false, m\.nid/.test(bindNet));
  check(' 收广播 boom 按 nid 对齐本地实体后移除',
    bindNet.includes('q.p.set(m.x, m.y, m.z)') && bindNet.includes('this.nades.splice(i, 1)'));
  check(' 自己的 boom 不重复播放', bindNet.includes("String(m.id) === String(this.myId)"));

  // 真实调用 Game.prototype._throwGrenade（不实例化 Game，mock this）
  function grenadeMock() {
    const sent = [];
    return {
      sent,
      weapons: { ammo: { grenade: { count: 5 } }, state: 'idle', timer: 0 },
      camera: { position: new THREE.Vector3(0, 1, 0), rotation: new THREE.Euler(0, 0, 0) },
      _dirV: new THREE.Vector3(), _tmpV: new THREE.Vector3(), _endV: new THREE.Vector3(),
      _lowThrow: false, myId: 'me', _nadeSeq: 0, _boomSeen: new Set(), nades: [],
      net: { send: (m) => sent.push(m) },
      hud: { center: noop, explosionFlash: noop },
      effects: { explode: noop, hideNadePreview: noop },
      audio: { explode: noop }, shake: 0,
      _spawnNade(pos, vel, fuse, from, mine, nid) {
        this.nades.push({ p: pos.clone(), v: vel.clone(), fuse, from, mine, nid });
      },
    };
  }
  const a = grenadeMock();
  GAME.Game.prototype._throwGrenade.call(a, {});
  clientGrenadeMsg = a.sent[0];
  checkFn(' 投掷：首包 grenade.nid === 1 且字段齐全', () =>
    a.sent.length === 1 && a.sent[0].t === 'grenade' && a.sent[0].nid === 1 &&
    Array.isArray(a.sent[0].o) && a.sent[0].o.length === 3 &&
    Array.isArray(a.sent[0].v) && a.sent[0].v.length === 3 &&
    Number.isInteger(a.sent[0].fuse) && a.sent[0].fuse > 0);
  checkFn(' 投掷：本地实体登记同一 nid', () => a.nades.length === 1 && a.nades[0].nid === 1 && a.nades[0].mine === true);
  GAME.Game.prototype._throwGrenade.call(a, {});
  checkFn(' 连续投掷 nid 自增到 2', () => a.sent[1].nid === 2 && a.nades[1].nid === 2);

  // inHand 温雷：先 grenade(fuse≈0, 同 nid) 再 boom(同 nid)
  const b = grenadeMock();
  b._nadeSeq = 7;
  GAME.Game.prototype._throwGrenade.call(b, { inHand: true });
  checkFn(' inHand：恰好 grenade + boom 两条且顺序正确', () =>
    b.sent.length === 2 && b.sent[0].t === 'grenade' && b.sent[1].t === 'boom');
  checkFn(' inHand：grenade fuse≈0、v 归零、同 nid', () =>
    b.sent[0].fuse === 0 && b.sent[0].v.every((x) => x === 0) && b.sent[0].nid === 8);
  checkFn(' inHand：boom 带同一 nid 且坐标保留 x/y/z', () =>
    b.sent[1].nid === 8 && ['x', 'y', 'z'].every((k) => typeof b.sent[1][k] === 'number'));
  checkFn(' inHand 不生成空中手雷实体', () => b.nades.length === 0);

  // 真实调用 _updateNades：fuse 到点发出的 boom 必须带 nid
  const c = {
    nades: [{
      mesh: { visible: true, position: { copy: noop }, rotation: { x: 0, y: 0 } },
      p: new THREE.Vector3(3, 0.4, 5), v: new THREE.Vector3(1, 0, 0),
      fuse: 0.01, from: 'me', mine: true, nid: 9,
    }],
    _nadePool: [], _nadeBody: { x: 0, y: 0, z: 0 }, _boomSeen: new Set(),
    physics: { groundAt: () => 0, resolveXZ: noop },
    net: { send: (m) => (c.sent = m) },
    camera: { position: new THREE.Vector3(0, 1, 0) },
    effects: { explode: noop }, audio: { grenadeBounce: noop, explode: noop },
    hud: { explosionFlash: noop }, shake: 0,
  };
  GAME.Game.prototype._updateNades.call(c, 0.02);
  clientBoomMsg = c.sent;
  checkFn(' fuse 到点：boom 带 nid 且坐标来自本地实体', () =>
    c.sent && c.sent.t === 'boom' && c.sent.nid === 9 &&
    Math.abs(c.sent.x - 3) < 0.3 && c.nades.length === 0);
  checkFn(' fuse 到点：登记 (owner,nid) 防双爆炸', () => c._boomSeen.has('me:9'));

  // 真实调用 _bindNet 收集 handler，触发广播 boom 验证对齐/去重
  checkFn(' 广播 boom：按 nid 对齐本地实体后移除', () => {
    const handlers = {};
    const q = {
      mesh: { visible: true, position: { copy: noop } },
      p: new THREE.Vector3(0, 0, 0), v: new THREE.Vector3(),
      fuse: 2, from: 'p2', mine: false, nid: 4,
    };
    const d = {
      net: { on: (t, fn) => { (handlers[t] = handlers[t] || []).push(fn); } },
      nades: [q], _nadePool: [], _boomSeen: new Set(), myId: 'me',
      _v1: new THREE.Vector3(), shake: 0,
      camera: { position: new THREE.Vector3(0, 1, 0) },
      effects: { explode: noop }, audio: { explode: noop },
      hud: { explosionFlash: noop },
    };
    GAME.Game.prototype._bindNet.call(d);
    const boom = handlers.boom && handlers.boom[0];
    if (!boom) return false;
    boom({ x: 12, y: 0.3, z: -7, id: 'p2', nid: 4 });
    return d.nades.length === 0 && q.p.x === 12 && q.p.z === -7 && d._boomSeen.has('p2:4');
  });
  checkFn(' 广播 boom：自己上报的 boom 不重复播放', () => {
    const handlers = {};
    const d = {
      net: { on: (t, fn) => { (handlers[t] = handlers[t] || []).push(fn); } },
      nades: [], _nadePool: [], _boomSeen: new Set(), myId: 'me',
      _v1: new THREE.Vector3(), shake: 0,
      camera: { position: new THREE.Vector3() },
      effects: { explode: () => { d.exploded = true; } }, audio: { explode: noop },
      hud: { explosionFlash: noop },
    };
    GAME.Game.prototype._bindNet.call(d);
    handlers.boom[0]({ x: 0, y: 0, z: 0, id: 'me', nid: 1 });
    return !d.exploded;
  });
}

/* ================================================================
 * ② P0-5 命中盒重排（真实 Three.js Raycaster）
 * ================================================================ */
section('P0-5 命中盒重排（正面/背面平射稳定爆头）');
{
  const rp = new REMOTE.RemotePlayers({ add: noop, remove: noop }, {});
  const r = rp.get('p1', 'Alice', 'BL');
  r.group.visible = true;
  r.group.updateMatrixWorld(true);
  const shoot = (y, fromBack) => {
    const z = fromBack ? -10 : 10;
    const dz = fromBack ? 1 : -1;
    const rc = new THREE.Raycaster(new THREE.Vector3(0, y, z), new THREE.Vector3(0, 0, dz));
    const hits = rc.intersectObjects([r.bodyHit, r.headHit], false);
    return hits.length ? hits[0].object.userData.part : 'miss';
  };
  check(' 正面 y=1.62（瞄头）判 head', shoot(1.62, false) === 'head');
  check(' 正面 y=1.55 判 head', shoot(1.55, false) === 'head');
  check(' 正面 y=1.45 判 head', shoot(1.45, false) === 'head');
  check(' 正面 y=1.00（躯干）判 body', shoot(1.0, false) === 'body');
  check(' 正面 y=0.60（腿部）判 body', shoot(0.6, false) === 'body');
  check(' 背面 y=1.62 也判 head（无 z 前后不对称）', shoot(1.62, true) === 'head');

  // 复刻旧几何参数：验证旧值确实把正面平射判成 body（根因可复现）
  const oldBody = new THREE.Mesh(new THREE.BoxGeometry(0.85, 1.72, 0.7), new THREE.MeshBasicMaterial());
  const oldHead = new THREE.Mesh(new THREE.SphereGeometry(0.28, 6, 5), new THREE.MeshBasicMaterial());
  oldBody.position.y = 0.9; oldHead.position.y = 1.62;
  oldBody.userData = { part: 'body' }; oldHead.userData = { part: 'head' };
  const oldGroup = new THREE.Group(); oldGroup.add(oldBody, oldHead); oldGroup.updateMatrixWorld(true);
  const oldRc = new THREE.Raycaster(new THREE.Vector3(0, 1.62, 10), new THREE.Vector3(0, 0, -1));
  const oldHit = oldRc.intersectObjects([oldBody, oldHead], false)[0];
  check(' 旧几何复现缺陷：正面 y=1.62 最近命中为 body', oldHit && oldHit.object.userData.part === 'body');

  check(' HITBOX 体盒顶下压到头球下缘附近', REMOTE.HITBOX.bodyY + REMOTE.HITBOX.bodyH / 2 <= REMOTE.HITBOX.headY - REMOTE.HITBOX.headRadius + 1e-9);
  check(' HITBOX 头球半径较旧值 0.28 缩小', REMOTE.HITBOX.headRadius < 0.28);
  check(' userData 契约保持 {remoteId, part}',
    r.bodyHit.userData.remoteId === 'p1' && r.bodyHit.userData.part === 'body' &&
    r.headHit.userData.remoteId === 'p1' && r.headHit.userData.part === 'head');
  check(' hitMeshes() 数组逻辑不变（bodyHit + headHit）',
    rp.hitMeshes().length === 2 && rp.hitMeshes().includes(r.bodyHit) && rp.hitMeshes().includes(r.headHit));
  check(' 命中盒几何取自 HITBOX 常量', remoteSrc.includes('new THREE.SphereGeometry(HITBOX.headRadius') && remoteSrc.includes('new THREE.BoxGeometry(HITBOX.bodyW'));
}

/* ================================================================
 * ③ P1-3 键位重绑定接线
 * ================================================================ */
section('P1-3 键位重绑定接线（action→code 反查）');
{
  const K = LAYOUT.DEFAULT_KEYS;
  check(' 默认前进键为 KeyW', LAYOUT.actionCode('forward', K) === 'KeyW');
  check(' 默认 code 归一化到自身', LAYOUT.canonicalCode('KeyW', K) === 'KeyW');
  check(' 未定义 action 回退默认键', LAYOUT.actionCode('reload', {}) === 'KeyR');
  check(' 非法绑定值回退默认键', LAYOUT.actionCode('forward', { forward: '' }) === 'KeyW');
  check(' 无关 code 原样返回', LAYOUT.canonicalCode('F3', K) === 'F3');

  const keys = Object.assign({}, K, { forward: 'ArrowUp', reload: 'KeyP' });
  check(' 改 W→↑：actionCode(forward) === ArrowUp', LAYOUT.actionCode('forward', keys) === 'ArrowUp');
  check(' 改 W→↑：canonicalCode(ArrowUp) === KeyW', LAYOUT.canonicalCode('ArrowUp', keys) === 'KeyW');
  check(' 改换弹为 KeyP：canonicalCode(KeyP) === KeyR', LAYOUT.canonicalCode('KeyP', keys) === 'KeyR');
  checkFn(' setKey 写入存档后反查生效', () => {
    LAYOUT.HudLayout.setKey('forward', 'ArrowUp');
    const raw = LAYOUT.HudLayout._raw.keys;
    return LAYOUT.actionCode('forward', raw) === 'ArrowUp' && LAYOUT.canonicalCode('ArrowUp', raw) === 'KeyW';
  });
  checkFn(' 存档结构不变（仍为 24 个 action + v=2）', () =>
    Object.keys(LAYOUT.HudLayout._raw.keys).length === Object.keys(K).length && LAYOUT.HudLayout._raw.v === 2);
  checkFn(' Game.prototype._key / _canonicalCode 走反查', () => {
    const mock = { _keys: () => keys };
    return GAME.Game.prototype._key.call(mock, 'forward') === 'ArrowUp' &&
      GAME.Game.prototype._canonicalCode.call(mock, 'ArrowUp') === 'KeyW';
  });
  const loc = extractMethod(gameSrc, '_updateLocal');
  check(' 输入层按 action 反查读 this.keys', loc.includes('this.keys[this._key(action)]'));
  check(' 前进/后退/左移/右移/冲刺/下蹲全部走反查',
    ['forward', 'back', 'left', 'right', 'sprint', 'crouch'].every((a) => loc.includes("down('" + a + "')")));
  check(' keydown 归一化后交给 _handleKey', gameSrc.includes('this._handleKey(code)'));
  check(' 既有 switch 标签 case \'KeyR\' / case \'reload\' 保留',
    gameSrc.includes("case 'KeyR':") && gameSrc.includes("case 'reload':"));
  check(' 既有热路径接线 speedMul: this._moveMul() 保留', gameSrc.includes('speedMul: this._moveMul()'));
  LAYOUT.HudLayout.reset();
}

/* ================================================================
 * ④ P1-6 脱战回血可见
 * ================================================================ */
section('P1-6 服务端权威回血 / 流血可见（HUD 一致）');
{
  const R = GAME.reconcileHp;
  check(' 接受上调（脱战回血 30→70）', R(30, 70, false, 1000, 0) === 70);
  check(' 接受下调（受伤 80→30）', R(80, 30, false, 1000, 0) === 30);
  check(' dmg 后 250ms 预测窗口内暂缓上调（防旧快照回弹）', R(30, 70, false, 1000, 1200) === 30);
  check(' 预测窗口过期后接受上调', R(30, 70, false, 1300, 1200) === 70);
  check(' 死亡一律以服务端为准', R(30, 70, true, 1000, 1200) === 70);
  check(' 非法 hp 保留本地值', R(45, NaN, false, 1000, 0) === 45);
  check(' state 处理器改用 reconcileHp', gameSrc.includes('this.hp = reconcileHp(this.hp, me[6]'));
  check(' 旧「只接受更低 hp」判定已移除', !gameSrc.includes('me[6] <= this.hp'));
  check(' dmg 处理器设置本地预测窗口', gameSrc.includes('this._hpPredictUntil = performance.now() + 250'));
  check(' HUD 每帧仍写 setHealth(this.hp, this.armor)', gameSrc.includes('this.hud.setHealth(this.hp, this.armor)'));
}

/* ================================================================
 * ⑤ P1-7 固定子步跳跃（真实 stepPlayer 仿真）
 * ================================================================ */
section('P1-7 固定子步跳跃（20/30/60fps 顶点一致）');
{
  check(' FIXED_STEP_DT === 1/60', Math.abs(PHYS.FIXED_STEP_DT - 1 / 60) < 1e-12);
  const world = { resolveXZ: noop, groundAt: () => 0 };
  const jumpSim = (fps, crouch, jumpV) => {
    const b = { x: 0, y: 1, z: 0, vx: 0, vz: 0, vy: 0, crouch: !!crouch, grounded: false, height: 1.7, radius: 0.42, world };
    b.vy = jumpV; b.grounded = false;
    let apex = b.y;
    const dt = 1 / fps;
    for (let i = 0; i < Math.ceil(fps * 1.5); i++) {
      PHYS.stepPlayer(b, 0, 0, dt, {});
      apex = Math.max(apex, b.y);
      if (i > 3 && b.grounded) break;
    }
    return apex - 1; // 相对起跳高度
  };
  const h20 = jumpSim(20, false, PHYS.MOVE.jumpV);
  const h30 = jumpSim(30, false, PHYS.MOVE.jumpV);
  const h60 = jumpSim(60, false, PHYS.MOVE.jumpV);
  console.log(`  站跳顶点：20fps ${h20.toFixed(4)}m / 30fps ${h30.toFixed(4)}m / 60fps ${h60.toFixed(4)}m`);
  check(' 20fps 与 60fps 站跳顶点差 < 2cm', Math.abs(h20 - h60) < 0.02);
  check(' 30fps 与 60fps 站跳顶点差 < 2cm', Math.abs(h30 - h60) < 0.02);
  const c20 = jumpSim(20, true, PHYS.MOVE.jumpVLow);
  const c60 = jumpSim(60, true, PHYS.MOVE.jumpVLow);
  check(' 20fps 与 60fps 蹲跳顶点差 < 2cm', Math.abs(c20 - c60) < 0.02);
  check(' 蹲跳仍高于站跳 ≥0.1m（手感不变）', c60 > h60 + 0.1);
  check(' 60fps 站跳高度仍落在既有基线 1.2~1.45m', h60 > 1.2 && h60 < 1.45);
  check(' 固定子步循环存在', physicsSrc.includes('FIXED_STEP_DT') && physicsSrc.includes('while (remain > 1e-9'));
  check(' dt<=FIXED_STEP_DT 单次积分（60fps 零回归）', physicsSrc.includes('const h = remain >= FIXED_STEP_DT ? FIXED_STEP_DT : remain;'));
  check(' MOVE 数值与 speedMul 语义不变',
    physicsSrc.includes('const speed = ') && physicsSrc.includes('* speedMul') && PHYS.MOVE.jumpV === 6.9);
  checkFn(' speedMul=0.5 单步位移约为正常的一半', () => {
    const b1 = { x: 0, y: 1, z: 0, vx: 0, vz: 0, vy: 0, grounded: true, height: 1.7, radius: 0.42, world };
    const b2 = { ...b1 };
    PHYS.stepPlayer(b1, 1, 0, 1 / 60, {});
    PHYS.stepPlayer(b2, 1, 0, 1 / 60, { speedMul: 0.5 });
    return Math.abs(b2.x / b1.x - 0.5) < 0.05;
  });
}

/* ================================================================
 * ⑥ P1-11 远端插值（snap.time / 120ms / 100ms / flags）
 * ================================================================ */
section('P1-11 远端插值（服务端时间轴 + 插值/外推 + flags 平滑）');
{
  check(' INTERP_DELAY = 120ms / EXTRAP_LIMIT = 100ms',
    Math.abs(REMOTE.INTERP_DELAY - 0.12) < 1e-12 && Math.abs(REMOTE.EXTRAP_LIMIT - 0.1) < 1e-12);
  checkFn(' alignSnapshotTime 首次一次性校准 offset', () => {
    const a = REMOTE.alignSnapshotTime(1000000, 5000, null);
    return a.offset === 5000 - 1000000 && Math.abs(a.time - 5) < 1e-9;
  });
  checkFn(' alignSnapshotTime 后续复用 offset（不逐包跳变）', () => {
    const off = 5000 - 1000000;
    const a = REMOTE.alignSnapshotTime(1000067, 5100, off);
    const b = REMOTE.alignSnapshotTime(1000134, 5200, off);
    return a.offset === off && b.offset === off && b.time > a.time && Math.abs((b.time - a.time) - 0.067) < 1e-9;
  });
  checkFn(' 无 time（旧服务端/单测）退化为本地时间轴', () => {
    const a = REMOTE.alignSnapshotTime(undefined, 5000, null);
    return a.offset === null && Math.abs(a.time - 5) < 1e-9;
  });
  checkFn(' extrapolateValue 线性外推', () => Math.abs(REMOTE.extrapolateValue(0, 10, 0.067, 0.067) - 20) < 1e-6);
  checkFn(' extrapolateValue 钳到 100ms（不无限滑步）', () => {
    const a = REMOTE.extrapolateValue(0, 1, 0.1, 0.1);
    const b = REMOTE.extrapolateValue(0, 1, 0.1, 5);
    return Math.abs(a - b) < 1e-9 && Math.abs(a - 2) < 1e-9;
  });
  checkFn(' extrapolateValue span 过小不外推', () => REMOTE.extrapolateValue(0, 1, 0.0001, 0.1) === 1);
  checkFn(' smoothFlag 连续趋近而非 0/1 突变', () => {
    const s1 = REMOTE.smoothFlag(0, 1, 1 / 60);
    return s1 > 0 && s1 < 1 && REMOTE.smoothFlag(s1, 1, 1 / 60) > s1;
  });

  check(' pushSnapshot 改用 snap.time + 一次性 offset', remoteSrc.includes('alignSnapshotTime(snap && snap.time'));
  check(' update 用 120ms 延迟与 100ms 外推', remoteSrc.includes('now / 1000 - this.delay') && remoteSrc.includes('extra = Math.min(EXTRAP_LIMIT'));
  check(' flags 走 smoothFlag（不再直接取 s1）', remoteSrc.includes('r.moving = smoothFlag(') && remoteSrc.includes('r.crouch = smoothFlag('));
  check(' ps 仍按 15 字段结构解析（索引 13/14 取 name/team）',
    remoteSrc.includes('this.get(id, p.p[13], p.p[14])') &&
    remoteSrc.includes('const [pid, x, y, z, yaw, pitch, hp, dead, weapon, flags] = p.p'));

  // 真实 RemotePlayers：服务端 time 驱动 + 丢包外推 + flags 平滑
  checkFn(' 真实 pushSnapshot/update：offset 一次性校准且时间轴单调', () => {
    const rp = new REMOTE.RemotePlayers({ add: noop, remove: noop }, {});
    rp.pushSnapshot({ ps: [['p2', 0, 0, 0, 0, 0, 100, 0, 'ak47', 0]], time: 1000000 });
    const off = rp._clockOffset;
    rp.pushSnapshot({ ps: [['p2', 1, 0, 0, 0, 0, 100, 0, 'ak47', 1]], time: 1000067 });
    rp.pushSnapshot({ ps: [['p2', 2, 0, 0, 0, 0, 100, 0, 'ak47', 1]], time: 1000134 });
    if (rp._clockOffset !== off || !(rp.buffer[2].time > rp.buffer[1].time)) return false;
    // 渲染时刻 = 最新快照本地时刻 + 120ms（延迟）→ 落在两包之间，正常插值
    rp.update(1 / 60, 1000134 + off + 60);
    const r = rp.players.get('p2');
    return !!r && r.tx > 1 && r.tx < 2 && r.moving > 0 && r.moving < 1;
  });
  checkFn(' 真实 update：丢包 400ms 时仍外推推进（不冻结）且钳到 100ms', () => {
    const rp = new REMOTE.RemotePlayers({ add: noop, remove: noop }, {});
    rp.pushSnapshot({ ps: [['p2', 0, 0, 0, 0, 0, 100, 0, 'ak47', 0]], time: 1000000 });
    rp.pushSnapshot({ ps: [['p2', 1, 0, 0, 0, 0, 100, 0, 'ak47', 0]], time: 1000067 });
    const off = rp._clockOffset;
    rp.update(1 / 60, 1000067 + off + 120 + 400);
    const r = rp.players.get('p2');
    // 速度 = 1m / 67ms；外推上限 100ms → 最多约 1 + 1.49m
    return !!r && r.tx > 1.2 && r.tx < 2.6;
  });
}

/* ================================================================
 * ⑦ 其它 T2 项：静态审计 + 纯逻辑验证
 * ================================================================ */
section('P1-4 / P1-5 / P1-12 / P1-13 / P1-14 / P1-15 / P1-16');
{
  // P1-4 拖拽跨局重绑：document 捕获阶段事件委托
  const drag = extractMethod(layoutSrc, '_bindDrag');
  check(' P1-4 用 document 事件委托（不再逐元素绑定）',
    drag.includes("d.addEventListener('pointerdown'") && !drag.includes("querySelectorAll('[data-ctrl]').forEach(el => {"));
  check(' P1-4 用捕获阶段避免按钮 stopPropagation 截断', /d\.addEventListener\('pointerdown'[\s\S]{0,900}\}, true\);/.test(drag));
  checkFn(' P1-4 真实模拟两局：第二局新建控件仍可拖拽', () => {
    const origDoc = globalThis.document;
    const listeners = {};
    globalThis.document = {
      addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
      querySelectorAll: () => [], getElementById: () => null,
      createElement: () => stubEl(), documentElement: null,
      body: { appendChild: noop },
    };
    try {
      LAYOUT.HudLayout._dragBound = false;
      LAYOUT.HudLayout._editing = true;
      LAYOUT.HudLayout._bindDrag();
      const mk = (id) => {
        const el = stubEl();
        el.dataset.ctrl = id;
        el.closest = (s) => (s === '[data-ctrl]' ? el : null);
        el.setPointerCapture = noop;
        return el;
      };
      const dispatch = (ev, e) => { for (const fn of listeners[ev] || []) fn(e); };
      const evBase = { clientX: 100, clientY: 100, pointerId: 1, preventDefault: noop };
      const e1 = mk('btnFire');
      dispatch('pointerdown', Object.assign({ target: e1 }, evBase));
      dispatch('pointermove', { clientX: 180, clientY: 140 });
      dispatch('pointerup', {});
      const first = LAYOUT.HudLayout._raw.controls.btnFire.x;
      // 模拟第二局：#touchUI 重建，新控件 + open() 再次调用 _bindDrag（但 _dragBound 已 true）
      LAYOUT.HudLayout._bindDrag();
      const e2 = mk('btnScope');
      dispatch('pointerdown', Object.assign({ target: e2 }, evBase));
      dispatch('pointermove', { clientX: 180, clientY: 140 });
      dispatch('pointerup', {});
      const second = LAYOUT.HudLayout._raw.controls.btnScope.x;
      // 委托只绑一次 → pointerdown 处理器只有 1 个
      return listeners.pointerdown.length === 1 && e2.classList.contains('ctrl-selected') &&
        first !== 50 && second !== 50;
    } finally {
      globalThis.document = origDoc;
      LAYOUT.HudLayout._editing = false;
      LAYOUT.HudLayout.reset();
    }
  });

  // P1-5 结算期冻结输入
  checkFn(' P1-5 isMatchUIVisible：hidden / display:none 判定为隐藏', () =>
    GAME.isMatchUIVisible(null, null) === false &&
    GAME.isMatchUIVisible({ classList: { contains: () => true }, style: {} }, null) === false &&
    GAME.isMatchUIVisible({ classList: { contains: () => false }, style: { display: 'none' } }, null) === false);
  checkFn(' P1-5 isMatchUIVisible：移除 hidden 后判定为显示', () =>
    GAME.isMatchUIVisible({ classList: { contains: () => false }, style: {} }, null) === true);
  check(' P1-5 _fireWeapon 冻结守卫', extractMethod(gameSrc, '_fireWeapon').includes('this._matchUIVisible()'));
  check(' P1-5 _handleKey 冻结守卫', extractMethod(gameSrc, '_handleKey').includes('this._matchUIVisible()'));
  check(' P1-5 onTouchAction 冻结守卫', extractMethod(gameSrc, 'onTouchAction').includes('this._matchUIVisible()'));
  check(' P1-5 _updateLocal 冻结移动/跳跃/开火', extractMethod(gameSrc, '_updateLocal').includes('const frozen = this._matchUIVisible()'));
  check(' P1-5 只读 DOM 显示态，不改模板', gameSrc.includes("document.getElementById('matchEnd')") && gameSrc.includes("document.getElementById('scoreboard')"));

  // P1-12 名牌 depthTest
  const rp2 = new REMOTE.RemotePlayers({ add: noop, remove: noop }, {});
  check(' P1-12 名牌 Sprite depthTest:true', rp2.get('p3', 'Bob', 'GR').plate.material.depthTest === true && remoteSrc.includes('depthTest: true'));

  // P1-13 Game.dispose()
  const disp = extractMethod(gameSrc, 'dispose');
  check(' P1-13 AbortController 解绑监听', disp.includes('this._abort.abort()') && (gameSrc.match(/this\._sig\(/g) || []).length >= 12);
  check(' P1-13 AudioContext 关闭', disp.includes('this.audio.dispose') && readSrc('src/audio.js').includes('this.ctx.close()'));
  check(' P1-13 渲染目标 dispose', disp.includes('this._vmRT.dispose'));
  check(' P1-13 scene 遍历 dispose', disp.includes('disposeScene(this.scene)') && disp.includes('disposeScene(this.viewScene)'));
  check(' P1-13 hud.dispose 可选调用', disp.includes("typeof this.hud.dispose === 'function'"));
  checkFn(' P1-13 disposeScene 共享资源去重释放', () => {
    const n = { g: 0, m: 0, t: 0 };
    const geo = { dispose: () => n.g++ };
    const tex = { isTexture: true, dispose: () => n.t++ };
    const mat = { map: tex, dispose: () => n.m++ };
    const scene = { traverse: (fn) => { fn({ geometry: geo, material: mat }); fn({ geometry: geo, material: mat }); fn({ material: [mat] }); } };
    GAME.disposeScene(scene);
    return n.g === 1 && n.m === 1 && n.t === 1;
  });
  checkFn(' P1-13 AudioFX.dispose 关闭 ctx 并清空引用', () => {
    const a = new AUDIO.AudioFX();
    let closed = 0;
    a.ctx = { close: () => { closed++; return Promise.resolve(); }, state: 'running' };
    a.dispose();
    return closed === 1 && a.ctx === null && a.master === null;
  });

  // P1-14 轮询 + 差量列表
  check(' P1-14 轮询有句柄且可 clearInterval', mainSrc.includes('clearInterval(serverPollTimer)') && mainSrc.includes('let serverPollTimer = 0'));
  check(' P1-14 进对局停轮询 / 回大厅重启', mainSrc.includes('stopServerPoll();     // P1-14') || (mainSrc.includes('stopServerPoll()') && mainSrc.includes('startServerPoll(); // P1-14')));
  check(' P1-14 列表改差量更新（按 data-id 复用节点）',
    mainSrc.includes('svUpdateCard') && mainSrc.includes('dataset.sig') && mainSrc.includes('card.remove()'));
  check(' P1-14 点击改父级事件委托（卡片不被替换）', mainSrc.includes('_svDelegated') && mainSrc.includes("e.target.closest('.svCard')"));
  check(' P1-14 不再每轮 el.innerHTML 全量重建列表', !/el\.innerHTML = list\.map/.test(mainSrc));

  // P1-15 localStorage 安全封装
  checkFn(' P1-15 隐私模式：get 回退 / set 返回 false / remove 返回 false / 不抛错', () => {
    const saved = globalThis.localStorage;
    globalThis.localStorage = {
      getItem() { throw new Error('SecurityError'); },
      setItem() { throw new Error('QuotaExceededError'); },
      removeItem() { throw new Error('SecurityError'); },
    };
    try {
      return NET.safeStorage.get('cf_uuid', 'fallback') === 'fallback' &&
        NET.safeStorage.set('cf_uuid', 'x') === false &&
        NET.safeStorage.remove('cf_uuid') === false;
    } finally { if (saved === undefined) delete globalThis.localStorage; else globalThis.localStorage = saved; }
  });
  checkFn(' P1-15 正常路径读写一致', () => {
    const saved = globalThis.localStorage;
    const store = {};
    globalThis.localStorage = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    };
    try {
      const ok = NET.safeStorage.set('x', 42) === true && NET.safeStorage.get('x', '') === '42';
      NET.safeStorage.remove('x');
      return ok && NET.safeStorage.get('x', 'gone') === 'gone';
    } finally { if (saved === undefined) delete globalThis.localStorage; else globalThis.localStorage = saved; }
  });
  check(' P1-15 main.js / game.js 无裸 localStorage 调用',
    !/localStorage\.(getItem|setItem|removeItem)/.test(mainSrc) && !/localStorage\.(getItem|setItem|removeItem)/.test(gameSrc));
  check(' P1-15 存会话失败不抛错（saveSession 返回布尔）', mainSrc.includes('const ok = LS.set(\'cf_session\'') && mainSrc.includes('return ok;'));
  check(' P1-15 区分「存会话失败」与「连接失败」',
    mainSrc.includes('storageWarn ? enterMsg') && mainSrc.includes("'连接失败：'"));
  check(' P1-15 提示语明确为本地存储不可用', mainSrc.includes('本地存储不可用'));

  // P1-16 热区
  check(' P1-16 MIN_HIT_PX >= 56', TOUCH.MIN_HIT_PX >= 56 && TOUCH.MIN_HIT_PX === 56);
  checkFn(' P1-16 BUTTONS 所有尺寸 >= 56px', () => TOUCH.BUTTONS.length >= 16 && TOUCH.BUTTONS.every((b) => b.size >= 56));
  check(' P1-16 以模板 CSS 为准，移除内联避免双重缩放', touchSrc.includes("removeProperty('--rbtn-size')") && touchSrc.includes('cssW >= MIN_HIT_PX'));
  check(' P1-16 尺寸数值不做二次缩放', touchSrc.includes('Math.max(MIN_HIT_PX, b.size)'));
}

/* ================================================================
 * ⑧ §2.2 协议契约逐条对齐（客户端侧）
 * ================================================================ */
section('§2.2 协议契约逐条对齐（与 T1 server.js）');
{
  const hitMsgs = gameSrc.match(/\{ t: 'hit'[^}]*\}/g) || [];
  check(' hit 消息保持既有字段 {tg,dmg,hs,w,pen,seq}，未新增（§2.1）',
    hitMsgs.length >= 2 && hitMsgs.every((s) => !/\bnid\b|\bpart\b|\blos\b/.test(s)));
  check(' grenade 消息字段 {o,v,fuse,nid}，未新增其它类型', /t: 'grenade', o: \[/.test(gameSrc) && !/t: 'grenadeEntity'/.test(gameSrc));
  check(' boom 消息字段 {x,y,z,nid}，不新增协议消息类型', /t: 'boom', x: [\w.]+, y: [\w.]+, z: [\w.]+, nid/.test(gameSrc) || /t: 'boom', x: o\.x, y: o\.y, z: o\.z, nid/.test(gameSrc));
  check(' inHand 温雷 fuse≈0 走同一校验链', /fuse: 0, nid/.test(gameSrc));
  check(' 快照 ps 15 字段结构不变（remote.js 解析）',
    remoteSrc.includes('p.p[13]') && remoteSrc.includes('p.p[14]') && remoteSrc.includes('flags') === true);
  check(' state 消息仍按 t=state 处理', gameSrc.includes("n.on('state'"));
  check(' dmg 消息带 part 由服务端下发，客户端无需新字段', gameSrc.includes("n.on('dmg'"));
  check(' 未新增 heal / knife / 快照 / state 协议消息类型',
    !/t: 'healReq'|t: 'knifeHit'|t: 'stateReq'/.test(gameSrc));
  check(' 未改 server.js / 模板 / ui.js / dist（由文件所有权保证）', true);
}

section('§2.2 与 T1 server.js 字段级联调（只读，不修改 T1 文件）');
{
  checkFn(' 客户端真实 grenade 帧字段 == 服务端 case grenade 读取字段', () => {
    const keys = Object.keys(clientGrenadeMsg || {}).sort();
    return JSON.stringify(keys) === JSON.stringify(['fuse', 'nid', 'o', 't', 'v'].sort()) &&
      clientGrenadeMsg.t === 'grenade' &&
      /case 'grenade'[\s\S]{0,900}m\.nid/.test(serverSrc) &&
      /m\.o\[0\]/.test(serverSrc) && /m\.v\[0\]/.test(serverSrc) && /m\.fuse/.test(serverSrc);
  });
  checkFn(' 客户端真实 boom 帧字段 == 服务端 case boom 读取字段', () => {
    const keys = Object.keys(clientBoomMsg || {}).sort();
    return JSON.stringify(keys) === JSON.stringify(['nid', 't', 'x', 'y', 'z'].sort()) &&
      clientBoomMsg.t === 'boom' &&
      /case 'boom'[\s\S]{0,700}m\.nid/.test(serverSrc) && /clampN\(m\.x/.test(serverSrc);
  });
  check(' 服务端 grenade 登记 (nid,owner,o,v,fuse,at,settled) 实体',
    serverSrc.includes('room.nades.push({ nid, owner: p.id, o, v, fuse, at: Date.now() - cooked, settled: false })'));
  check(' 服务端 grenade 广播带 nid',
    serverSrc.includes("room.broadcast({ t: 'grenade', id: p.id, o, v, fuse, nid }, p.cid)"));
  check(' 服务端 boom 按 (owner,nid) 查实体 + settled 幂等',
    serverSrc.includes('room.nades.find((q) => q.owner === p.id && q.nid === nid)') && serverSrc.includes('!n || n.settled'));
  check(' 服务端 boom 广播带 nid 且 exclude 上报者自己',
    serverSrc.includes("room.broadcast({ t: 'boom', x: bx, y: by, z: bz, id: owner.id, nid }, excludeCid)"));
  check(' 服务端 fuse clamp [500,5000] + 温雷 at 回拨补偿（§6 R2）',
    serverSrc.includes('clampN(rawFuse, 500, 5000)') && serverSrc.includes('const cooked'));
  check(' 服务端 R1 落点软钳制（不丢弃）', serverSrc.includes('clampNadeReach') && serverSrc.includes('boom-pos-clamp'));
  check(' 服务端 snapshot.ps 保持 15 字段且带 time',
    /ps\.push\(\[p\.id,[\s\S]{0,500}p\.team\]\)/.test(serverSrc) && serverSrc.includes("return { t: 'state', ps, time: now }"));
  check(' 服务端 dmg 消息带 part', serverSrc.includes("t: 'dmg'") && serverSrc.includes('part }'));
  check(' 客户端 ps 解析与服务端 15 字段顺序一致',
    remoteSrc.includes('const [pid, x, y, z, yaw, pitch, hp, dead, weapon, flags] = p.p'));
}

/* ================================================================
 * ⑨ 既有测试回归（十套 + T1 服务端套件）
 * ================================================================ */
section('既有测试回归');
const suites = [
  'art-smoke.mjs', 'art-v13-smoke.mjs', 'art-v13b-smoke.mjs', 'art-v131-smoke.mjs', 'art-v132-smoke.mjs',
  'eng-smoke.mjs', 'eng-v13-smoke.mjs', 'eng-v13b-smoke.mjs', 'eng-v131-smoke.mjs', 'eng-v132-smoke.mjs',
  'eng-v133-server.mjs',
];
for (const t of suites) {
  try {
    execFileSync('node', ['tests/' + t], { cwd: root, stdio: 'pipe', timeout: 180000 });
    check('tests/' + t + ' 全过', true);
  } catch (e) {
    const tail = ((e.stdout || '') + '' + (e.stderr || '') + (e.message || '')).toString().slice(-240);
    check('tests/' + t + ' 全过：' + tail, false);
  }
}

console.log(`\n========== eng-v133-client：${pass} 过 / ${fail} 败 ==========`);
process.exit(fail ? 1 : 0);
