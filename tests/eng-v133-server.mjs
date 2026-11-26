/* ================================================================
 * 运输船 Online · v1.3.3「阶段 A 止血」· 服务端权威判定测试（T1）
 * 运行：cd /workspace/game && node tests/eng-v133-server.mjs
 *
 * 手法（参考 eng-v132-smoke.mjs 的 esbuild 动态加载 + check/section 断言框架）：
 *   ① 用 esbuild.transformSync 动态加载「真实的 server.js」：把源码追加一段测试专用导出口，
 *      再用 new Function 注入 stub 的 require / express / http / ws / fs / process / 定时器 / 时钟，
 *      使 server.js 的启动副作用（listen、setInterval、写日志）全部隔离，拿到内部函数句柄。
 *      断言的是 server.js 真实代码，不是复刻副本。
 *   ② 用 esbuild.build 动态加载 src/medics.js（纯逻辑 ESM），校验 MEDIC_ITEMS.carry 同源；
 *      src/weapons.js 依赖 three，只取其纯数据 WEAPONS 字面量比对 rpm / knife.range。
 *
 * 覆盖：P0-1 / P0-2 / P0-3 / P0-4 / P0-6 / P0-7 / P1-1 / P1-2 / P1-18
 *       + 畸形帧 schema + 逐条 try/catch + 既有工程套件回归。
 * ================================================================ */
import { readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n[' + t + ']'); }

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const realRequire = createRequire(import.meta.url);
const esbuild = (await import('esbuild')).default;

/* ---------------- 0. esbuild 动态加载真实 server.js（IO 全部 stub） ---------------- */
const serverSrc = readFileSync(path.join(root, 'server.js'), 'utf8');
const exportTail = `
;module.exports.__T = {
  handleMessage, snapshot, broadcastState, segmentBlocked, wallFactor, grenadeDamage,
  WEAPON_DEFS, WEAPONS, MEDIC_ITEMS, clampN, r2, applyDamage, logAnomaly, anomalies,
  getRoom, addPlayer, joinRoom, startTick, removePlayer, rooms, clients,
  validFrame, countFrameError, adminGuard, htmlEsc, serveIndex, isLoopback,
  predictNadeLanding, settleBoom, settleKnife, healStockInit,
  TICK_RATE, SNAP_RATE, BLOCKERS, MAP_BOUNDS, app, server, cleanText,
  get frameErrors() { return frameErrors; },
  get indexRaw() { return indexRaw; },
  get indexGz() { return indexGz; },
};
`;
const code = esbuild.transformSync(serverSrc + exportTail, { format: 'cjs', loader: 'js' }).code;

const st = { clock: Date.now(), timers: [], warns: [], errors: [], exited: null, seq: 0 };
const realFs = realRequire('fs');
const fakeFs = Object.assign({}, realFs, {
  mkdirSync: () => { },
  createWriteStream: () => ({ write() { }, end() { }, on() { }, once() { } }),
  existsSync: () => false,
});
const fakeApp = {
  _disabled: [],
  use() { return fakeApp; }, get() { return fakeApp; }, post() { return fakeApp; },
  disable(k) { fakeApp._disabled.push(k); return fakeApp; }, listen() { },
};
const expressFn = () => fakeApp;
expressFn.json = () => ((req, res, next) => { if (next) next(); });
expressFn.text = () => ((req, res, next) => { if (next) next(); });
expressFn.static = () => ((req, res, next) => { if (next) next(); });
const fakeServer = {
  _handlers: {},
  on(ev, cb) { this._handlers[ev] = cb; return this; },
  listen() { },
};
const fakeRequire = (id) => {
  switch (id) {
    case 'express': return expressFn;
    case 'http': return { createServer: () => fakeServer };
    case 'fs': return fakeFs;
    case 'node:zlib': case 'zlib': return realRequire('node:zlib');
    case 'ws': return { WebSocketServer: class { constructor() { } on() { } } };
    default: return realRequire(id); // path / crypto / esbuild / three ...
  }
};
const fakeSetInterval = (cb, ms) => { st.timers.push({ cb, ms }); return ++st.seq; };
const fakeProcess = {
  env: { ...process.env, PORT: '3999', ADMIN_TOKEN: '' },
  on() { }, exit(c) { st.exited = c; }, uptime() { return 0; },
};
const fakeConsole = {
  log() { }, warn(...a) { st.warns.push(a.join(' ')); }, error(...a) { st.errors.push(a.join(' ')); },
};
const fakeDate = { now: () => st.clock };

const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', 'setInterval', 'clearInterval',
  'setTimeout', 'process', 'console', 'Date', code)(
  mod, mod.exports, fakeRequire, root, fakeSetInterval, () => { }, () => 0,
  fakeProcess, fakeConsole, fakeDate);
const T = mod.exports.__T;
check('server.js 经 esbuild 动态加载成功（stub IO，无真实监听）', !!T && typeof T.handleMessage === 'function');

/* ---------------- 0b. 同源数值（esbuild 加载 medics.js / weapons.js 数据块） ---------------- */
const tmpMedics = path.join(root, 'tests/.tmp-v133-server-medics.mjs');
await esbuild.build({ entryPoints: [path.join(root, 'src/medics.js')], bundle: true, format: 'esm', outfile: tmpMedics, logLevel: 'silent' });
const M = await import(pathToFileURL(tmpMedics).href);
rmSync(tmpMedics, { force: true });
const wSrc = readFileSync(path.join(root, 'src/weapons.js'), 'utf8');
const wStart = wSrc.indexOf('export const WEAPONS = ') + 'export const WEAPONS = '.length;
const wEnd = wSrc.indexOf('\n};', wStart) + 2;
const W = new Function('return ' + wSrc.slice(wStart, wEnd))();

section('同源数值与阻断项常量');
check('MEDIC_ITEMS.carry 与 src/medics.js 逐项同源', Object.keys(M.MEDIC_ITEMS).every((k) => T.MEDIC_ITEMS[k] && T.MEDIC_ITEMS[k].carry === M.MEDIC_ITEMS[k].carry));
check('WEAPON_DEFS.rpm 与 src/weapons.js 逐项同源', ['ak47', 'm4a1', 'awm', 'mp5', 'knife'].every((k) => T.WEAPON_DEFS[k].rpm === W[k].rpm));
check('knife.range 与 src/weapons.js 对齐（实际值 2.5）', T.WEAPON_DEFS.knife.range === W.knife.range && T.WEAPON_DEFS.knife.range === 2.5);
check('P0-4 awm.maxDmg === 300（≥300，288 爆头不截断）', T.WEAPON_DEFS.awm.maxDmg === 300);
check('P1-1 SNAP_RATE/TICK_RATE === 0.5', T.SNAP_RATE / T.TICK_RATE === 0.5);
check('app.disable("x-powered-by") 已调用', fakeApp._disabled.indexOf('x-powered-by') >= 0);

/* ---------------- 测试脚手架 ---------------- */
function mkClient(cid) {
  const c = { sent: [], send(o) { this.sent.push(o); }, ws: { readyState: 1 }, sse: null };
  T.clients.set(cid, c);
  return c;
}
function mkPlayer(room, opts) {
  const timersBefore = st.timers.length;
  const r = T.addPlayer(room, { name: opts.name || 'P', team: opts.team || 'BL' });
  // addPlayer 首次会 startTick(room)：记住本房间专属的 tick 回调（每个 room 一份）
  if (st.timers.length > timersBefore && !room._testTickCb) room._testTickCb = st.timers[st.timers.length - 1].cb;
  const p = r.p;
  room.players.delete(p.id);
  p.id = opts.id;
  room.players.set(p.id, p);
  Object.assign(p, opts);
  p.cid = opts.cid || ('c' + p.id);
  p.dead = false; p.respawnAt = 0; p.spawnAt = st.clock - 10000;
  p.hp = opts.hp === undefined ? 100 : opts.hp;
  p.armor = opts.armor === undefined ? 100 : opts.armor;
  p.lastSeen = st.clock;
  mkClient(p.cid);
  return p;
}
function newRoom(name) {
  const room = T.getRoom('t133-' + name);
  if (!room.streaks) room.streaks = { entities: [], tick() { } }; // esbuild 降级时的兜底
  return room;
}
function hasAnom(kind) { return T.anomalies.some((a) => a.kind === kind); }
function clearAnom() { T.anomalies.length = 0; }
function findSent(cid, type) { const c = T.clients.get(cid); return c ? c.sent.filter((m) => m.t === type) : []; }
function clearSent() { for (const c of T.clients.values()) c.sent.length = 0; }
function shotMsg(w, o, d) { return { t: 'shot', o: o || [0, 1, 0], d: d || [0, 0, 1], w: w || 'ak47' }; }
function hitMsg(tg, dmg, w, hs) { return { t: 'hit', tg, dmg, w, hs: !!hs, seq: 1 }; }
function tickCb(room) { return room._testTickCb || null; }

/* ---------------- ① P0-1 hit 三重校验 ---------------- */
section('P0-1 hit 归属 shot / LOS / RPM');
{
  const room = newRoom('p01');
  const a = mkPlayer(room, { id: 101, team: 'BL', x: 15, y: 1, z: -10, yaw: 0 });
  const b = mkPlayer(room, { id: 102, team: 'GR', x: 15, y: 1, z: 0, yaw: 0 });
  check('开阔地测试点 LOS 通畅（前置条件）', T.segmentBlocked(a.x, a.y + 1.2, a.z, b.x, b.y + 1.2, b.z) === false);

  // 注意：现有 25ms 限速在每次通过时都会推进 p.lastHitAt（含最终被丢弃的 hit），
  // 故相邻两条 hit 的时钟必须 >25ms，才能让断言命中「目标校验」而非 25ms 限速。
  clearAnom();
  T.handleMessage(room, a, hitMsg(102, 28, 'ak47')); // t0：无 shot
  check('无 shot 的 hit 被丢弃（hp 不变）', b.hp === 100);
  check('无 shot 记 hit-noshot 异常', hasAnom('hit-noshot'));

  st.clock += 40;
  T.handleMessage(room, a, shotMsg('ak47', [15, 1, -10], [0, 0, 1]));
  check('case shot 记录 lastShotAt/lastShotW/lastShotSeq', a.lastShotAt === st.clock && a.lastShotW === 'ak47' && a.lastShotSeq > 0);
  st.clock += 10; // t0+50
  T.handleMessage(room, a, hitMsg(102, 28, 'ak47'));
  check('合法 shot 绑定的 hit 正常结算', b.hp < 100 && b.hp > 0);
  const hpAfterFirst = b.hp;

  clearAnom();
  st.clock += 30; // t0+80：距上次有效 hit 30ms（>25ms，< minGap=75ms）
  T.handleMessage(room, a, hitMsg(102, 28, 'ak47'));
  check('超 RPM（30ms < 75ms）的 hit 被丢弃', b.hp === hpAfterFirst);
  check('超 RPM 记 hit-rpm 异常', hasAnom('hit-rpm'));

  st.clock += 60; // t0+140：距上次有效 hit 90ms > 75ms，且仍在 shot 350ms 内
  T.handleMessage(room, a, hitMsg(102, 28, 'ak47'));
  check('间隔达标后的 hit 恢复结算', b.hp < hpAfterFirst);

  clearAnom();
  st.clock += 40;
  T.handleMessage(room, a, shotMsg('ak47', [15, 1, -10], [0, 0, 1]));
  st.clock += 30; // 距上一条 hit 70ms > 25ms
  T.handleMessage(room, a, hitMsg(102, 28, 'awm'));
  check('hit 武器与最近 shot 不一致被丢弃', hasAnom('hit-noshot'));
}
{
  // 隔墙：BLOCKERS[0] 中心 (-1.8,-3.2)，两端连线穿过该 OBB
  const room = newRoom('p01-los');
  const a = mkPlayer(room, { id: 103, team: 'BL', x: -1.8, y: 1, z: -8, yaw: 0 });
  const b = mkPlayer(room, { id: 104, team: 'GR', x: -1.8, y: 1, z: 2, yaw: 0 });
  check('隔集装箱测试点 LOS 被阻挡（前置条件）', T.segmentBlocked(a.x, a.y + 1.2, a.z, b.x, b.y + 1.2, b.z) === true);
  clearAnom();
  T.handleMessage(room, a, shotMsg('ak47', [-1.8, 1, -8], [0, 0, 1]));
  T.handleMessage(room, a, hitMsg(104, 28, 'ak47'));
  check('隔墙 hit 被 LOS 校验丢弃（hp 不变）', b.hp === 100);
  check('隔墙记 hit-los 异常', hasAnom('hit-los'));
}

/* ---------------- ② P0-4 AWM 满甲爆头 ---------------- */
section('P0-4 AWM 爆头 288 不被截断');
{
  const room = newRoom('p04');
  const a = mkPlayer(room, { id: 105, team: 'BL', x: 15, y: 1, z: -10, yaw: 0 });
  const b = mkPlayer(room, { id: 106, team: 'GR', x: 15, y: 1, z: 0, yaw: 0, hp: 100, armor: 100 });
  clearAnom();
  T.handleMessage(room, a, shotMsg('awm', [15, 1, -10], [0, 0, 1]));
  T.handleMessage(room, a, hitMsg(106, 288, 'awm', true));
  check('满甲爆头 288 一枪致死（50% 护甲吸收不变）', b.dead === true && b.hp === 0);
  check('288 合法上报不再写 hit-dmg 误报', !hasAnom('hit-dmg'));

  const c = mkPlayer(room, { id: 107, team: 'GR', x: 15, y: 1, z: 1, yaw: 0, hp: 1000, armor: 0 });
  st.clock += 1000;
  T.handleMessage(room, a, shotMsg('awm', [15, 1, -10], [0, 0, 1]));
  T.handleMessage(room, a, hitMsg(107, 288, 'awm', true));
  check('dmg 完整按 288 结算（未被旧 clamp 200 截断）', c.hp === 712);
}

/* ---------------- ③ P0-3 heal 权威计时 / 库存 ---------------- */
section('P0-3 heal dt 上界 + carry 库存');
{
  const room = newRoom('p03-heal');
  const p = mkPlayer(room, { id: 201, team: 'BL', x: 15, y: 1, z: 0, hp: 50 });
  clearAnom();
  T.handleMessage(room, p, { t: 'heal', item: 'medkit', dt: 9999 });
  check('dt=9999 被拒（hp 不变）', p.hp === 50);
  check('dt 越界记 heal-time 异常', hasAnom('heal-time'));
  check('被拒的 heal 不扣库存', p.healStock.medkit === T.MEDIC_ITEMS.medkit.carry);

  T.handleMessage(room, p, { t: 'heal', item: 'medkit', dt: 0.1 });
  check('dt 低于下界仍被拒（保留原 fast-heal）', p.hp === 50 && hasAnom('fast-heal'));

  T.handleMessage(room, p, { t: 'heal', item: 'medkit', dt: 6.0 }); // 6.0s ∈ [4.5, 9.6]
  check('合法 dt 治疗生效（50+60 封顶 100）', p.hp === 100);
  check('治疗扣 1 库存', p.healStock.medkit === 1);
  T.handleMessage(room, p, { t: 'heal', item: 'medkit', dt: 6.0 });
  check('第二次治疗耗尽 carry=2', p.healStock.medkit === 0);
  clearAnom();
  T.handleMessage(room, p, { t: 'heal', item: 'medkit', dt: 6.0 });
  check('库存用尽后拒绝（防无限回血）', hasAnom('heal-stock') && p.healStock.medkit === 0);
  check('healStock 初值与 src/medics.js carry 一致', p.healStock.bandage === 4 && p.healStock.surgical === 1);
}

/* ---------------- ④ P0-3 knife 120ms + 命中绑定 ---------------- */
section('P0-3 knife 120ms 间隔 + 命中绑定');
{
  const room = newRoom('p03-knife');
  const a = mkPlayer(room, { id: 211, team: 'BL', x: 0, y: 1, z: 0, yaw: 0 });
  const b = mkPlayer(room, { id: 212, team: 'GR', x: 1.5, y: 1, z: 0, yaw: 0 });

  // 伪造 knife（无 shot）不结算
  clearAnom();
  T.handleMessage(room, a, { t: 'knife', tg: 212, dmg: 40 });
  check('无 shot 的 knife 命中不结算（pending 暂存）', b.hp === 100 && !!a.pendingKnife);
  a.pendingKnife = null; a.lastKnifeAt = 0;

  // 客户端真实时序：knife 先到、shot(w='knife') 后到（同批），绑定结算
  T.handleMessage(room, a, { t: 'knife', tg: 212, dmg: 40 });
  T.handleMessage(room, a, shotMsg('knife', [0, 1, 0], [0, 0, 1]));
  check('knife → shot(knife) 同批绑定并结算', b.hp < 100 && a.pendingKnife === null);
  const hpAfterKnife = b.hp;

  // 120ms 间隔
  st.clock += 50;
  clearAnom();
  T.handleMessage(room, a, { t: 'knife', tg: 212, dmg: 40 });
  T.handleMessage(room, a, shotMsg('knife', [0, 1, 0], [0, 0, 1]));
  check('50ms 内第二刀被 120ms 间隔丢弃', b.hp === hpAfterKnife && hasAnom('knife-rate'));

  // 距离对齐 2.5（原 3.2 的 3m 命中应被拒）
  const c = mkPlayer(room, { id: 213, team: 'GR', x: 3.0, y: 1, z: 0, yaw: 0 });
  st.clock += 200; a.lastKnifeAt = 0; clearAnom();
  T.handleMessage(room, a, { t: 'knife', tg: 213, dmg: 40 });
  check('3.0m 挥刀被拒（knife.range 对齐 2.5）', c.hp === 100 && hasAnom('knife-range'));
}

/* ---------------- ⑤ P0-2 boom 实体化（§2.2） ---------------- */
section('P0-2 boom 实体化 / nid 幂等 / 引信窗 / R1 可达球软钳制 / 哑弹兜底');
{
  const room = newRoom('p02');
  const a = mkPlayer(room, { id: 301, team: 'BL', x: 0, y: 1, z: 0, yaw: 0 });
  const b = mkPlayer(room, { id: 302, team: 'GR', x: 1, y: 1, z: 0, yaw: 0 });
  clearSent(); clearAnom();

  T.handleMessage(room, a, { t: 'boom', x: 0, y: 0, z: 0, nid: 99 });
  check('未发 grenade 直接 boom → 目标 hp 不变', b.hp === 100);
  check('无实体 boom 记 boom-noentity 异常', hasAnom('boom-noentity'));
  check('无实体 boom 不广播（远程清场被阻断）', findSent(b.cid, 'boom').length === 0);

  // 正常投掷：fuse=1000，落点取服务端粗预测（R1 后已无 >4m 偏差门槛，仅作合法上报示例）
  const t0 = st.clock;
  T.handleMessage(room, a, { t: 'grenade', o: [0, 1, 0], v: [0, 0, 0], fuse: 1000, nid: 1 });
  check('grenade 登记 room.nades 实体', room.nades.length === 1 && room.nades[0].settled === false);
  check('grenade 广播带 nid（T2 双边约定）', findSent(b.cid, 'grenade').some((m) => m.nid === 1));
  // 幂等去重
  T.handleMessage(room, a, { t: 'grenade', o: [0, 1, 0], v: [0, 0, 0], fuse: 1000, nid: 1 });
  check('同一 (owner,nid) 幂等去重', room.nades.length === 1);

  const pred = T.predictNadeLanding(room.nades[0]);
  st.clock = t0 + 1000;
  T.handleMessage(room, a, { t: 'boom', x: pred.x, y: pred.y, z: pred.z, nid: 1 });
  check('正常 grenade→boom 结算伤害（自伤保留/友伤关闭链不变）', b.hp < 100);
  check('boom 广播带 nid 且 id=owner', findSent(b.cid, 'boom').some((m) => m.nid === 1 && m.id === a.id));
  check('结算后 settled=true', room.nades[0].settled === true);
  const hpAfterBoom = b.hp;
  clearAnom();
  T.handleMessage(room, a, { t: 'boom', x: pred.x, y: pred.y, z: pred.z, nid: 1 });
  check('settled 幂等：重复 boom 不再结算', b.hp === hpAfterBoom && hasAnom('boom-noentity'));
  check('owner 自己的 boom 广播被 exclude', findSent(a.cid, 'boom').length === 0);

  // R1/§6：超物理可达球 → 软钳制，不丢弃（原「>4m 丢弃」硬校验已删除）
  // v=[15,0,0] + fuse=1000 → maxR = 15*1 + 6 = 21；上报 x=pred.x+10=25，经 MAP_BOUNDS 裁到 22 > 21
  T.handleMessage(room, a, { t: 'grenade', o: [0, 1, 0], v: [15, 0, 0], fuse: 1000, nid: 2 });
  const n2 = room.nades.find((n) => n.nid === 2);
  const pred2 = T.predictNadeLanding(n2);
  const maxR2 = Math.hypot(n2.v[0], n2.v[2]) * (n2.fuse / 1000) + 6;
  st.clock += 1000;
  clearAnom();
  T.handleMessage(room, a, { t: 'boom', x: pred2.x + 10, y: pred2.y, z: pred2.z, nid: 2 });
  const msg2 = findSent(b.cid, 'boom').find((m) => m.nid === 2);
  check('超 maxR 不丢弃：settled=true 且广播 boom（走完 settleBoom）', n2.settled === true && !!msg2);
  check('超 maxR 记 boom-pos-clamp（不再有 boom-pos）', hasAnom('boom-pos-clamp') && !hasAnom('boom-pos'));
  check('钳制后坐标落在以 n.o 为圆心、maxR 为半径的圆边界上',
    !!msg2 && Math.abs(Math.hypot(msg2.x - n2.o[0], msg2.z - n2.o[2]) - maxR2) < 1e-6);
  check('钳制后坐标确被拉回（非上报原值）、方向不变',
    !!msg2 && Math.abs(msg2.x - (n2.o[0] + maxR2)) < 1e-6 && Math.abs(msg2.z - n2.o[2]) < 1e-6);
  // 钳制点 (21,0,0) 距 b(1,1,0) 超过 7m 伤害半径 → hp 不变，后续「提前引爆」基准保持有效
  check('钳制后不产生远处空爆伤害', b.hp === hpAfterBoom);

  // 提前引爆
  T.handleMessage(room, a, { t: 'grenade', o: [0, 1, 0], v: [0, 0, 0], fuse: 1000, nid: 3 });
  const pred3 = T.predictNadeLanding(room.nades.find((n) => n.nid === 3));
  st.clock += 10;
  clearAnom();
  T.handleMessage(room, a, { t: 'boom', x: pred3.x, y: pred3.y, z: pred3.z, nid: 3 });
  check('引信未到（提前引爆）被丢弃', b.hp === hpAfterBoom && hasAnom('boom-fuse'));

  // 手中温雷 fuse≈0：先 grenade 再 boom，应通过时间窗（at 回拨补偿）
  T.handleMessage(room, a, { t: 'grenade', o: [0, 1, 0], v: [0, 0, 0], fuse: 0, nid: 4 });
  const pred4 = T.predictNadeLanding(room.nades.find((n) => n.nid === 4));
  const hpBeforeCook = b.hp;
  T.handleMessage(room, a, { t: 'boom', x: pred4.x, y: pred4.y, z: pred4.z, nid: 4 });
  check('温雷(fuse≈0) grenade→boom 自爆链生效', b.hp < hpBeforeCook);

  // 哑弹兜底：不发 boom，fuse+1500ms 后 tick 自行结算
  T.handleMessage(room, a, { t: 'grenade', o: [0, 1, 0], v: [0, 0, 0], fuse: 1000, nid: 5 });
  const n5 = room.nades.find((n) => n.nid === 5);
  clearSent();
  st.clock = n5.at + n5.fuse + 1500 + 10;
  a.lastSeen = st.clock; b.lastSeen = st.clock;
  const cb = tickCb(room);
  check('startTick 的 30Hz 定时器已捕获', typeof cb === 'function');
  if (cb) cb();
  check('哑弹兜底：tick 自行结算一次', n5.settled === true && b.hp < hpAfterBoom);
  check('哑弹兜底广播 boom 带 nid', findSent(b.cid, 'boom').some((m) => m.nid === 5));

  // R1/§6：tick 兜底落点同样按该实体 maxR 钳制（构造 o 在 MAP_BOUNDS 外 → predict 被裁回边界，d > maxR）
  T.handleMessage(room, a, { t: 'grenade', o: [100, 1, 0], v: [0, 0, 0], fuse: 1000, nid: 6 });
  const n6 = room.nades.find((n) => n.nid === 6);
  const maxR6 = Math.hypot(n6.v[0], n6.v[2]) * (n6.fuse / 1000) + 6;
  n6.at = st.clock - (n6.fuse + 1500 + 10); // 人工置为超时哑弹，不推进全局时钟
  clearSent();
  const cb6 = tickCb(room);
  if (cb6) cb6();
  const msg6 = findSent(b.cid, 'boom').find((m) => m.nid === 6);
  check('tick 哑弹兜底按同一 maxR 钳制后再 settleBoom',
    n6.settled === true && !!msg6 && Math.abs(Math.hypot(msg6.x - n6.o[0], msg6.z - n6.o[2]) - maxR6) < 1e-6);
}

/* ---------------- ⑥ P0-6 /admin 鉴权 + 转义 + 畸形帧计数 ---------------- */
section('P0-6 /admin 鉴权 / htmlEsc / 异常计数');
{
  const evil = '<img src=x onerror=alert(1)>';
  const esc = T.htmlEsc(evil);
  check('htmlEsc 转义房间名 XSS 载荷（<img 不复现）', esc.indexOf('<') < 0 && esc.indexOf('&lt;img') >= 0);
  check('htmlEsc 对 & < > " \' 全转义', T.htmlEsc('&<>"\'') === '&amp;&lt;&gt;&quot;&#39;');
  check('cleanText 仍保留过滤语义（与 htmlEsc 叠加）', T.htmlEsc(T.cleanText(evil, 40)).indexOf('<img') < 0);

  function mkReq(o) {
    return {
      get(n) {
        if (n === 'x-admin-token') return o.token;
        if (n === 'authorization') return o.bearer;
        if (o.headers && Object.prototype.hasOwnProperty.call(o.headers, n)) return o.headers[n];
        return undefined;
      },
      query: o.query || {}, socket: { remoteAddress: o.ip || '127.0.0.1' }, ip: o.ip || '127.0.0.1',
      headers: o.headers || {},
    };
  }
  function mkRes() { return { _s: null, _body: '', status(c) { this._s = c; return this; }, end(b) { this._body = b; return this; } }; }
  let next = 0; const nx = () => { next++; };
  fakeProcess.env.ADMIN_TOKEN = '';
  // R6/§6：未设 token 一律 401 —— 不看回环 IP，也不看反代头（线上裸奔的根因）
  const denied = [
    { name: '非回环 8.8.8.8', ip: '8.8.8.8' },
    { name: '回环 127.0.0.1（旧 R4 曾放行）', ip: '127.0.0.1' },
    { name: 'IPv6 回环 ::1', ip: '::1' },
    { name: 'IPv4-mapped 回环 ::ffff:127.0.0.1', ip: '::ffff:127.0.0.1' },
    { name: 'X-Forwarded-For/X-Real-IP 伪造 + 回环 socket', ip: '127.0.0.1', headers: { 'x-forwarded-for': '8.8.8.8', 'x-real-ip': '8.8.8.8' } },
    { name: '伪造正确凭据但 env 未设 token', ip: '127.0.0.1', token: 's3cr3t', query: { token: 's3cr3t' }, bearer: 'Bearer s3cr3t' },
  ];
  for (const c of denied) {
    const rr = mkRes(); next = 0; T.adminGuard(mkReq(c), rr, nx);
    check('R6 未设 token → 401（' + c.name + '）', rr._s === 401 && next === 0);
  }
  const rr0 = mkRes(); next = 0; T.adminGuard(mkReq({ ip: '127.0.0.1' }), rr0, nx);
  check('R6 401 响应体不含运维面板/房间数等字样', !/运维面板|房间数|运输船 Online|异常日志/.test(String(rr0._body || '')));
  const guardSrc = serverSrc.slice(serverSrc.indexOf('function adminGuard'), serverSrc.indexOf("app.use('/admin'"));
  const guardCode = guardSrc.replace(/\/\/[^\n]*/g, ''); // 只看实际代码，避开注释里的根因说明文字
  check('R6 源码：adminGuard 不再用 isLoopback / remoteAddress / req.ip 放行',
    guardSrc.length > 0 && !/isLoopback|remoteAddress|req\.ip/.test(guardCode));
  check('R6 启动提示「未设置 ADMIN_TOKEN，运维面板已禁用」', serverSrc.indexOf('未设置 ADMIN_TOKEN，运维面板已禁用') >= 0);
  check('R6 防御纵深保留 htmlEsc 与 app.disable("x-powered-by")',
    serverSrc.indexOf("app.disable('x-powered-by')") >= 0 && serverSrc.indexOf('htmlEsc') >= 0);
  fakeProcess.env.ADMIN_TOKEN = 's3cr3t';
  let r = mkRes(); next = 0; T.adminGuard(mkReq({ ip: '127.0.0.1' }), r, nx);
  check('设了 token 时无凭据即使本地也 401', r._s === 401 && next === 0);
  r = mkRes(); next = 0; T.adminGuard(mkReq({ ip: '8.8.8.8', token: 's3cr3t' }), r, nx);
  check('X-Admin-Token 正确放行', r._s === null && next === 1);
  r = mkRes(); next = 0; T.adminGuard(mkReq({ ip: '8.8.8.8', query: { token: 's3cr3t' } }), r, nx);
  check('?token= 正确放行', next === 1);
  r = mkRes(); next = 0; T.adminGuard(mkReq({ ip: '8.8.8.8', bearer: 'Bearer s3cr3t' }), r, nx);
  check('Bearer 正确放行', next === 1);
  r = mkRes(); next = 0; T.adminGuard(mkReq({ ip: '8.8.8.8', token: 'wrong' }), r, nx);
  check('错误 token → 401', r._s === 401 && next === 0);
  fakeProcess.env.ADMIN_TOKEN = '';

  const before = T.frameErrors;
  T.countFrameError('bad-frame', 'unit-test');
  check('畸形帧异常计数递增（进 /admin）', T.frameErrors === before + 1);
  check('/admin 输出含畸形帧计数', serverSrc.indexOf('畸形帧/处理异常') >= 0 && serverSrc.indexOf('${frameErrors}') >= 0);
}

/* ---------------- ⑦ 畸形帧 schema 校验 ---------------- */
section('畸形帧 schema 校验（字段类型/范围）');
{
  check('shot 的 o 非 vec3 → 拒绝', T.validFrame({ t: 'shot', o: 'bad', d: [0, 0, 1], w: 'ak47' }) === false);
  check('shot 的 d 含字符串 → 拒绝', T.validFrame({ t: 'shot', o: [0, 1, 0], d: [0, 'x', 1], w: 'ak47' }) === false);
  check('pos 的 x 越界/非数 → 拒绝', T.validFrame({ t: 'pos', x: NaN, z: 0 }) === false);
  check('boom 的坐标为字符串 → 拒绝', T.validFrame({ t: 'boom', x: '1', y: 0, z: 0 }) === false);
  check('heal 的 dt 非数 → 拒绝', T.validFrame({ t: 'heal', item: 'medkit', dt: '9999' }) === false);
  check('未知 t → 拒绝', T.validFrame({ t: '__evil__' }) === false);
  check('t 非字符串 → 拒绝', T.validFrame({ t: 123 }) === false);
  check('null / 数组 → 拒绝', T.validFrame(null) === false && T.validFrame([]) === false);
  check('合法 hit 帧通过（含 pen/seq/hs 宽松字段）', T.validFrame({ t: 'hit', tg: 2, dmg: 28, hs: false, w: 'ak47', pen: 'air', seq: 1 }) === true);
  check('合法 grenade 帧通过（含新增 nid）', T.validFrame({ t: 'grenade', o: [0, 1, 0], v: [0, 0, 0], fuse: 1000, nid: 1 }) === true);
  check('合法 boom 帧通过（含新增 nid）', T.validFrame({ t: 'boom', x: 0, y: 0, z: 0, nid: 1 }) === true);
  check('合法 join 帧通过', T.validFrame({ t: 'join', name: 'x', team: 'BL', room: 'default', re: null }) === true);
  check('无字段消息 resync 通过', T.validFrame({ t: 'resync' }) === true);
}

/* ---------------- ⑧ P0-7 快照结构不变 + 坐标裁剪 + UAV ---------------- */
section('P0-7 snapshot 15 字段结构 / 远敌粗化 / UAV 精确');
{
  const room = newRoom('p07');
  const v = mkPlayer(room, { id: 401, team: 'BL', x: 0, y: 1, z: 0, yaw: 0 });
  const ally = mkPlayer(room, { id: 402, team: 'BL', x: 5.35, y: 1, z: 0, yaw: 0 });
  const far = mkPlayer(room, { id: 403, team: 'GR', x: 0.7, y: 1, z: 40.35, yaw: 0 });
  const near = mkPlayer(room, { id: 404, team: 'GR', x: 0.7, y: 1, z: 10.35, yaw: 0 });
  const snap = T.snapshot(room, v);
  check('snapshot 顶层结构 t=state / time 仍在', snap.t === 'state' && typeof snap.time === 'number');
  check('ps 条目数 = 玩家数（全部保留）', snap.ps.length === 4);
  check('每行严格 15 字段（结构完全不变）', snap.ps.every((row) => row.length === 15));
  const rowOf = (id) => snap.ps.find((r) => r[0] === id);
  check('字段顺序契约：name=row[13] / team=row[14] / hp=row[6]', rowOf(403)[13] === far.name && rowOf(403)[14] === 'GR' && rowOf(403)[6] === Math.round(far.hp));
  check('己方/队友坐标保持 0.05 精度', rowOf(402)[1] === 5.35 && rowOf(401)[1] === 0);
  check('近距离敌人（10m）不裁剪', rowOf(404)[1] === 0.7 && rowOf(404)[3] === 10.35);
  check('远敌（>30m 且朝向±60°外）坐标量化到 2m 网格', rowOf(403)[1] === 0 && rowOf(403)[3] === 40 && rowOf(403)[2] === 2);
  check('裁剪只动坐标，hp/dead 等字段保留', rowOf(403)[6] === Math.round(far.hp) && rowOf(403)[7] === 0);

  // 朝向 ±60° 内的远敌不裁剪：yaw=0 视线朝 -z，把敌人放到 z=-40
  far.z = -40.35; far.x = 0.7;
  const snap2 = T.snapshot(room, v);
  check('朝向锥内远敌保持精确', snap2.ps.find((r) => r[0] === 403)[1] === 0.7 && snap2.ps.find((r) => r[0] === 403)[3] === -40.35);
  far.z = 40.35;

  // UAV 激活（本队）→ 精确
  const uav = { id: 9, kind: 'uav', tier: 3, ownerId: 401, team: 'BL', x: 0, z: 0, born: st.clock, until: st.clock + 12000, expire: st.clock + 12000, dead: false };
  room.streaks.entities.push(uav);
  const snap3 = T.snapshot(room, v);
  check('本队 UAV 激活时远敌坐标精确', snap3.ps.find((r) => r[0] === 403)[1] === 0.7 && snap3.ps.find((r) => r[0] === 403)[3] === 40.35);
  uav.team = 'GR';
  const snap4 = T.snapshot(room, v);
  check('敌方 UAV 不使本队透视（仍粗化）', snap4.ps.find((r) => r[0] === 403)[1] === 0);
  room.streaks.entities.splice(room.streaks.entities.indexOf(uav), 1);
  check('snapshot(room) 不带 viewer 时保持全精确（向后兼容）', T.snapshot(room).ps.find((r) => r[0] === 403)[1] === 0.7);
}

/* ---------------- ⑨ P1-1 快照 15Hz（5s 约 75 条） ---------------- */
section('P1-1 snapAcc += SNAP_RATE/TICK_RATE → 15Hz');
{
  const room = newRoom('p11');
  const a = mkPlayer(room, { id: 501, team: 'BL', x: 15, y: 1, z: 0, yaw: 0 });
  const b = mkPlayer(room, { id: 502, team: 'GR', x: 15, y: 1, z: 5, yaw: 0 });
  room.snapAcc = 0;
  clearSent();
  const cb = tickCb(room);
  check('30Hz tick 回调可用', typeof cb === 'function');
  if (cb) {
    for (let i = 0; i < 4; i++) { st.clock += 33; a.lastSeen = st.clock; b.lastSeen = st.clock; cb(); }
  }
  check('4 次 tick → 2 条 state（每 2 tick 一次 = 15Hz）', findSent(a.cid, 'state').length === 2);
  check('按接收者逐人下发，两个玩家各 2 条', findSent(b.cid, 'state').length === 2);
  check('5s≈75 条：150 tick × 0.5 = 75', Math.round(150 * (T.SNAP_RATE / T.TICK_RATE)) === 75);
  check('snapAcc 累加式已修正（源码）', serverSrc.indexOf('room.snapAcc += SNAP_RATE / TICK_RATE') >= 0 && serverSrc.indexOf('room.snapAcc += TICK_RATE / SNAP_RATE') < 0);
}

/* ---------------- ⑩ P1-2 EADDRINUSE 中文提示 + exit(1) ---------------- */
section('P1-2 server.on(error) EADDRINUSE');
{
  check('server.on("error") 已注册', typeof fakeServer._handlers.error === 'function');
  // T4 根因回归：ws 构造时会给 http server 追加 error 转发监听器，wss 无监听器时同步 throw
  // 会截断后续监听器；因此 handler 必须先注册、wss 必须有 error 监听器。
  const iErr = serverSrc.indexOf("server.on('error', handleServerError)");
  const iWss = serverSrc.search(/\bwss\s*=\s*new WebSocketServer\s*\(/); // 只匹配真实构造语句，避开注释文字
  check('P1-2 根因：error handler 注册在 new WebSocketServer 之前（首个监听器）',
    iErr >= 0 && iWss >= 0 && iErr < iWss);
  check('P1-2 根因：wss 已补 error 监听器（转发不再同步 throw 截断调用链）',
    serverSrc.indexOf("wss.on('error'") >= 0);
  st.errors.length = 0; st.exited = null;
  const errBefore = st.errors.length;
  fakeServer._handlers.error({ code: 'ECONNRESET', message: 'reset' });
  check('非 EADDRINUSE 错误不退出进程', st.exited === null);
  check('非 EADDRINUSE 错误留痕（不静默吞掉）', st.errors.length > errBefore);
  fakeServer._handlers.error({ code: 'EADDRINUSE', message: 'address in use' });
  const msg = st.errors.join(' ');
  check('EADDRINUSE 打印中文提示（端口/已被占用）', msg.indexOf('端口') >= 0 && msg.indexOf('已被占用') >= 0);
  check('EADDRINUSE 立即 exit(1)', st.exited === 1);
}

/* ---------------- ⑪ P1-18 gzip 预压与协商 ---------------- */
section('P1-18 node:zlib 预压 / Accept-Encoding / Vary / 统一 Cache-Control');
{
  check('node:zlib 预压产物存在且体积显著下降', !!T.indexGz && !!T.indexRaw && T.indexGz.length < T.indexRaw.length / 2);
  check('源码不引入 compression 依赖', serverSrc.indexOf('require(\'compression\')') < 0);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  check('package.json 未新增依赖', !pkg.dependencies.compression && pkg.version === '1.3.3');
  function mkRes() {
    return {
      _h: {}, _body: null,
      setHeader(k, v) { this._h[k.toLowerCase()] = v; return this; },
      type() { return this; },
      end(b) { this._body = b; return this; },
      send() { return this; }, sendFile() { return this; }, status() { return this; },
    };
  }
  const reqGz = { get(n) { return n === 'accept-encoding' ? 'gzip, deflate' : undefined; } };
  const reqRaw = { get(n) { return n === 'accept-encoding' ? 'identity' : undefined; } };
  let res = mkRes(); T.serveIndex(reqGz, res);
  check('Accept-Encoding:gzip → Content-Encoding: gzip', res._h['content-encoding'] === 'gzip');
  check('回送 .gz 字节与预压产物一致', res._body === T.indexGz && res._h['content-length'] === T.indexGz.length);
  check('Vary: Accept-Encoding + 统一 Cache-Control', res._h['vary'] === 'Accept-Encoding' && res._h['cache-control'] === 'public, max-age=3600');
  res = mkRes(); T.serveIndex(reqRaw, res);
  check('不接受 gzip → 原始字节、无 Content-Encoding', res._body === T.indexRaw && !res._h['content-encoding']);
  check('/ 与 /index.html 同策略（同一 serveIndex，Vary/CC 一致）', res._h['vary'] === 'Accept-Encoding' && res._h['cache-control'] === 'public, max-age=3600');
  check('无 esbuild 降级写日志（源码）', serverSrc.indexOf('未找到 esbuild') >= 0);
}

/* ---------------- ⑫ 既有工程套件回归 ---------------- */
section('既有工程套件回归（4 套）');
for (const t of ['eng-smoke.mjs', 'eng-v13-smoke.mjs', 'eng-v13b-smoke.mjs', 'eng-v131-smoke.mjs']) {
  try {
    execFileSync('node', ['tests/' + t], { cwd: root, stdio: 'pipe', timeout: 120000 });
    check('tests/' + t + ' 全过', true);
  } catch (e) {
    check('tests/' + t + ' 全过：' + (e.stdout || e.message).toString().slice(-200), false);
  }
}

/* ---------------- 汇总 ---------------- */
console.log(`\n========== eng-v133-server：${pass} 过 / ${fail} 败 ==========`);
process.exit(fail ? 1 : 0);
