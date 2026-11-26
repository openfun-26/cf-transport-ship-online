/* 工程冒烟测试（确定性仿真，无随机数）
 * 1) 物理回归：走近集装箱/木箱/箱堆/二楼管道口时位置与 y 收敛稳定，无 NaN/反复弹跳，贴墙滑动顺滑；
 *    跳跃回归（站跳可上 1.2m 木箱、蹲跳更高、STEP_UP 台阶正常）。
 * 2) 服务器系统全链路：起本地端口 3224 真实连 WS 测试
 *    创建→加入→房主退出解散→快速匹配→10 上限→实时列表。
 * 运行：node tests/eng-smoke.mjs
 */
import assert from 'node:assert';

// ---------------- 无头加载 map.js（stub document + canvas 2d context） ----------------
const noop = () => { };
const gradStub = { addColorStop: noop };
const ctxStub = new Proxy({}, {
  get(t, k) {
    if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => gradStub;
    if (k === 'measureText') return () => ({ width: 10 });
    if (typeof k === 'string') return noop;
    return noop;
  },
  set() { return true; },
});
const canvasStub = { width: 0, height: 0, getContext: () => ctxStub };
globalThis.document = { createElement: () => ({ ...canvasStub }) };

const THREE = await import('three');

// src/*.js 处于 commonjs 包中，.mjs 无法直接 import：用 esbuild 打包为临时 ESM（three 保持外部引用）
const esbuild = (await import('esbuild')).default;
const fs = await import('node:fs');
const path = await import('node:path');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
async function loadSrc(rel) {
  const tmp = path.join(root, 'tests', `.tmp-${path.basename(rel)}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(root, rel)], bundle: true, format: 'esm',
    external: ['three'], outfile: tmp, logLevel: 'silent',
  });
  try { return await import(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}
const { buildMap } = await loadSrc('src/map.js');
const { PhysicsWorld, stepPlayer, MOVE } = await loadSrc('src/physics.js');

// ---------------- 仿真工具 ----------------
const DT = 1 / 60;
function makeWorld() {
  const scene = { add: noop };
  const { colliders } = buildMap(scene, 'low', false);
  return new PhysicsWorld(colliders);
}
function makePlayer(world, x, z, y = 0) {
  return {
    x, y, z, vx: 0, vz: 0, vy: 0,
    crouch: false, grounded: true, height: 1.7, radius: 0.42,
    world,
  };
}
// 以朝向 dir 的奔跑输入仿真 n 帧
function simulate(b, wishX, wishZ, frames, opts = {}) {
  const lands = [];
  for (let i = 0; i < frames; i++) {
    stepPlayer(b, wishX, wishZ, DT, {
      walk: !!opts.walk,
      onLand: (v) => lands.push({ frame: i, x: b.x, y: b.y, z: b.z, v }),
    });
    if (opts.jumpAt === i) { b.vy = b.crouch ? MOVE.jumpVLow : MOVE.jumpV; b.grounded = false; }
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z), '位置出现 NaN');
  }
  return lands;
}
// 检测最近 settle 帧内是否静止（相邻帧位移 < tol）且无上下振荡
function assertSettled(b, hist, tol = 1e-4, vTol = 1e-3) {
  const n = hist.length;
  const tail = hist.slice(Math.max(0, n - 30));
  let maxD = 0, minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < tail.length; i++) {
    const a = tail[i - 1], c = tail[i];
    maxD = Math.max(maxD, Math.hypot(c.x - a.x, c.z - a.z));
    minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y);
  }
  assert.ok(maxD < tol, `静止时水平抖动 ${maxD.toExponential(2)} > ${tol}`);
  assert.ok(maxY - minY < vTol, `静止时垂直振荡 ${(maxY - minY).toExponential(2)} > ${vTol} (y∈[${minY.toFixed(4)},${maxY.toFixed(4)}])`);
}
function track(b, hist) { hist.push({ x: b.x, y: b.y, z: b.z }); }

// 起点到箱心的直线接近路径是否畅通（高度 0~1.2 内无其他碰撞体挡路，允许目标箱自身）
function pathClear(world, crate, sx, sz) {
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = sx + (crate.x - sx) * t, z = sz + (crate.z - sz) * t;
    for (const c of world.colliders) {
      if (c === crate) continue;
      if (c.y0 > 1.0 || c.y1 <= 0.05) continue; // 只关心低处障碍（排除甲板/船体等地面）
      const dx = x - c.x, dz = z - c.z;
      if (Math.abs(dx) < c.ex + 0.42 && Math.abs(dz) < c.ez + 0.42) return false;
    }
  }
  return true;
}

// 朝目标点行走 wish 输入
function walkToward(b, tx, tz, frames, opts = {}) {
  const hist = [];
  for (let i = 0; i < frames; i++) {
    let dx = tx - b.x, dz = tz - b.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6) { dx = 0; dz = 0; }
    stepPlayer(b, dx, dz, DT, { walk: !!opts.walk, onLand: opts.onLand });
    if (opts.jumpAt === i) { b.vy = b.crouch ? MOVE.jumpVLow : MOVE.jumpV; b.grounded = false; }
    track(b, hist);
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z), '位置出现 NaN');
  }
  return hist;
}

// ---------------- 测试 1：物理 ----------------
function testPhysics() {
  let section = '';
  const check = (name, fn) => { section = name; try { fn(); } catch (e) { e.message = `[${section}] ${e.message}`; throw e; } };

  // ---- 地图碰撞数据健全性 ----
  const world = makeWorld();
  assert.ok(world.colliders.length > 30, '碰撞体数量异常');

  // 查找一个集装箱（V 左腿 yaw=-25°, top 2.4）与一个可站立的单个木箱（1.2 高、上方无顶箱）
  const cont = world.colliders.find(c => Math.abs(c.y1 - 2.4) < 1e-6 && Math.abs(c.yaw + 25 * Math.PI / 180) < 1e-6);
  const near = (a, b) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;
  const crate = world.colliders.find(c => Math.abs(c.y1 - 1.2) < 1e-6 && Math.abs(c.hw - 0.6) < 1e-6 && Math.abs(c.yaw) < 1e-6
    && !world.colliders.some(o => o !== c && near(o, c) && Math.abs(o.y0 - 1.2) < 1e-6));
  assert.ok(cont && crate, '未找到集装箱/可站立木箱碰撞体');

  // ---- 1a. 多角度走向集装箱：静止贴墙不抖、无嵌入 ----
  check('多角度贴近集装箱', () => {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const dist = 3;
      const sx = cont.x + Math.cos(ang) * dist, sz = cont.z + Math.sin(ang) * dist;
      const b = makePlayer(world, sx, sz);
      const hist = walkToward(b, cont.x, cont.z, 240);
      const last = hist[hist.length - 1];
      // 不嵌入：圆心到 OBB 距离 >= -0.02（允许毫米级重叠）
      const dx = last.x - cont.x, dz = last.z - cont.z;
      const lx = dx * cont.cos + dz * cont.sin, lz = -dx * cont.sin + dz * cont.cos;
      const qx = Math.max(-cont.hw, Math.min(cont.hw, lx)) - lx;
      const qz = Math.max(-cont.hd, Math.min(cont.hd, lz)) - lz;
      const gap = Math.hypot(qx, qz);
      assert.ok(gap >= -0.02, `角度${a}: 嵌入箱体 ${gap.toFixed(3)}m`);
      // 继续顶墙 90 帧：收敛
      walkToward(b, cont.x, cont.z, 90);
      const h2 = [];
      for (let i = 0; i < 60; i++) { walkToward(b, cont.x, cont.z, 1); h2.push({ x: b.x, y: b.y, z: b.z }); }
      assertSettled(b, h2, 2e-3, 1e-3);
    }
  });

  // ---- 1b. 走向相邻木箱+集装箱夹缝（怀疑2：双盒交替推出） ----
  check('箱体夹缝不抖', () => {
    // 全图扫描：找两两距离 < 2.2 的碰撞盒对（顶面同高 2.4 或 1.2 组合），从外侧走向夹缝中点
    const boxes = world.colliders.filter(c => c.y0 === 0 && (Math.abs(c.y1 - 2.4) < 1e-6 || Math.abs(c.y1 - 1.2) < 1e-6) && c.hw < 4 && c.hd < 4);
    let pairs = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      const d = Math.hypot(A.x - B.x, A.z - B.z);
      if (d > 2.4) continue;
      pairs++;
      const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
      // 从四个象限方向走向夹缝
      for (let a = 0; a < 4; a++) {
        const ang = a * Math.PI / 2 + 0.7;
        const b = makePlayer(world, mx + Math.cos(ang) * 4, mz + Math.sin(ang) * 4);
        walkToward(b, mx, mz, 300);
        // 顶住输入时允许 ≤5mm 微动（推离滞回），但不得反复大幅振荡（方向反转 > 8 次即抖动）
        const disp = [];
        for (let k = 0; k < 120; k++) {
          const px = b.x, pz = b.z;
          walkToward(b, mx, mz, 1);
          disp.push([b.x - px, b.z - pz]);
        }
        let rev = 0;
        for (let k = 1; k < disp.length; k++) {
          const d1 = disp[k - 1], d2 = disp[k];
          const m1 = Math.hypot(d1[0], d1[1]), m2 = Math.hypot(d2[0], d2[1]);
          if (m1 > 0.003 && m2 > 0.003 && (d1[0] * d2[0] + d1[1] * d2[1]) < 0) rev++;
        }
        assert.ok(rev <= 8, `角度${a}: 顶缝时方向反转 ${rev} 次（振荡）`);
        // 松开输入后必须硬收敛：静止时相邻帧位移 < 1e-4
        const h2 = [];
        for (let k = 0; k < 120; k++) { stepPlayer(b, 0, 0, DT, {}); h2.push({ x: b.x, y: b.y, z: b.z }); }
        const h3 = [];
        for (let k = 0; k < 60; k++) { stepPlayer(b, 0, 0, DT, {}); h3.push({ x: b.x, y: b.y, z: b.z }); }
        assertSettled(b, h3, 1e-4, 1e-3);
        assert.ok(Number.isFinite(b.y) && b.y >= -0.01 && b.y < 2.5, `夹缝 y 异常 ${b.y}`);
      }
    }
    assert.ok(pairs > 3, `相邻箱对过少(${pairs})，扫描逻辑失效`);
  });

  // ---- 1c. 木箱顶边缘行走/走落：不反复弹跳、不向上瞬移 ----
  check('箱顶边缘不回弹', () => {
    // 站上 1.2 木箱（借跳跃），然后沿朝向箱外的方向缓步走出边缘
    let tried = 0;
    for (let a = 0; a < 8 && tried < 4; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const sx = crate.x - Math.cos(ang) * 2.2, sz = crate.z - Math.sin(ang) * 2.2;
      if (!pathClear(world, crate, sx, sz)) continue; // 接近路径被邻箱挡住：换角度
      tried++;
      const b = makePlayer(world, sx, sz);
      // 跳上木箱
      let landed = false;
      for (let i = 0; i < 240 && !landed; i++) {
        const dx = crate.x - b.x, dz = crate.z - b.z;
        stepPlayer(b, dx, dz, DT, {});
        if (i === 6) { b.vy = MOVE.jumpV; b.grounded = false; }
        if (i > 20 && b.grounded && Math.abs(b.y - 1.2) < 0.02) landed = true;
      }
      assert.ok(landed, `角度${a}: 未能跳上 1.2m 木箱 (y=${b.y.toFixed(3)})`);
      // 沿边缘向外走：越过边缘后应顺滑落地，不出现反复 snap-up
      const hist = walkToward(b, crate.x + Math.cos(ang) * 5, crate.z + Math.sin(ang) * 5, 180);
      // 统计离开箱顶后的 y 轨迹：不允许在 (1.05,1.2) 区间反复上下穿越 > 2 次
      let crossings = 0, above = null;
      for (const p of hist) {
        if (p.y > 1.1) { if (above === false) crossings++; above = true; }
        else if (p.y < 1.0) { if (above === true) crossings++; above = false; }
      }
      assert.ok(crossings <= 2, `角度${a}: 边缘反复弹跳 ${crossings} 次上下穿越`);
      // 终态：静止站立（甲板或邻箱顶均可），不悬空、不抖
      for (let k = 0; k < 90; k++) stepPlayer(b, 0, 0, DT, {});
      const g = world.groundAt(b.x, b.z, b.y + 0.3, 0.42);
      assert.ok(b.grounded && Math.abs(b.y - g) < 0.05, `角度${a}: 终态悬空/异常 y=${b.y.toFixed(3)} g=${g.toFixed(3)}`);
      const h4 = [];
      for (let k = 0; k < 60; k++) { stepPlayer(b, 0, 0, DT, {}); h4.push({ x: b.x, y: b.y, z: b.z }); }
      assertSettled(b, h4, 1e-4, 1e-3);
    }
    assert.ok(tried >= 2, `可用跳跃路径不足(${tried})`);
  });

  // ---- 1d. 舱内台阶 STEP_UP 与二楼管道口 ----
  check('STEP_UP 台阶与管道口', () => {
    // GR 舱台阶贴艉侧升高：z=40.2(0.48) → z=36.2(2.4)；从台阶后端走向船艏方向爬升
    const b = makePlayer(world, 7.9, 40.6);
    walkToward(b, 7.9, 34, 300);
    assert.ok(b.y > 2.3, `未能走上台阶顶 y=${b.y.toFixed(3)}`);
    // 沿管道台行走（BL 台面 y=2.38, x=-8.15；出生在台顶上方避免落在台体内）
    const b2 = makePlayer(world, -8.15, -35, 2.5);
    walkToward(b2, -8.15, -12, 300);
    assert.ok(Math.abs(b2.y - 2.38) < 0.05, `管道台行走 y=${b2.y.toFixed(3)}`);
    const h2 = [];
    for (let k = 0; k < 60; k++) { walkToward(b2, -8.15, -12, 1); h2.push({ x: b2.x, y: b2.y, z: b2.z }); }
    assertSettled(b2, h2, 2e-3, 1e-3);
  });

  // ---- 1e. 跳跃回归 ----
  check('跳跃回归', () => {
    // 站跳高度 ~1.30m
    const b = makePlayer(world, 0, 20);
    let apex = 0;
    for (let i = 0; i < 120; i++) {
      stepPlayer(b, 0, 0, DT, {});
      if (i === 0) { b.vy = MOVE.jumpV; b.grounded = false; }
      apex = Math.max(apex, b.y);
    }
    assert.ok(apex > 1.2 && apex < 1.45, `站跳高度异常 ${apex.toFixed(3)}`);
    // 蹲跳更高
    const b2 = makePlayer(world, 0, 20); b2.crouch = true;
    let apex2 = 0;
    for (let i = 0; i < 120; i++) {
      stepPlayer(b2, 0, 0, DT, {});
      if (i === 0) { b2.vy = MOVE.jumpVLow; b2.grounded = false; }
      apex2 = Math.max(apex2, b2.y);
    }
    assert.ok(apex2 > apex + 0.1, `蹲跳未更高 ${apex2.toFixed(3)} vs ${apex.toFixed(3)}`);
    // 站跳上 1.2m 木箱（边跑边跳，路径畅通的角度）
    let ok = 0, tried2 = 0;
    for (let a = 0; a < 8 && tried2 < 4; a++) {
      const ang = a * Math.PI / 4 + 0.4;
      const sx = crate.x - Math.cos(ang) * 2.0, sz = crate.z - Math.sin(ang) * 2.0;
      if (!pathClear(world, crate, sx, sz)) continue;
      tried2++;
      const b3 = makePlayer(world, sx, sz);
      for (let i = 0; i < 240; i++) {
        const dx = crate.x - b3.x, dz = crate.z - b3.z;
        stepPlayer(b3, dx, dz, DT, {});
        if (i === 8) { b3.vy = MOVE.jumpV; b3.grounded = false; }
        if (i > 20 && b3.grounded && Math.abs(b3.y - 1.2) < 0.02) { ok++; break; }
      }
    }
    assert.ok(ok >= 3, `站跳上木箱成功率为 ${ok}/${tried2}`);
  });

  // ---- 1f. 贴墙滑动顺滑（边界墙 45° 切入） ----
  check('贴墙滑动', () => {
    const b = makePlayer(world, 9, 0);
    // 向 +x 方向墙走，同时带 z 分量：应沿墙滑动
    const hist = [];
    for (let i = 0; i < 180; i++) {
      stepPlayer(b, 1, 0.6, DT, {});
      hist.push({ x: b.x, y: b.y, z: b.z });
    }
    assert.ok(b.x > 10.4, `未抵墙 x=${b.x.toFixed(2)}`);
    const zTravel = hist[hist.length - 1].z - hist[30].z;
    assert.ok(zTravel > 1.5, `未沿墙滑动 dz=${zTravel.toFixed(2)}`);
    assertSettled(b, hist, 0.12, 1e-3); // 移动中允许行进位移，但 y 必须稳定
  });

  // ---- 1g. 静止站在双层箱顶不抖 ----
  check('双层箱顶静止', () => {
    const dbl = world.colliders.find(c => Math.abs(c.y1 - 4.8) < 1e-6);
    assert.ok(dbl, '未找到双层箱顶');
    const b = makePlayer(world, dbl.x, dbl.z, 4.8);
    const hist = [];
    for (let i = 0; i < 120; i++) { stepPlayer(b, 0, 0, DT, {}); hist.push({ x: b.x, y: b.y, z: b.z }); }
    assertSettled(b, hist, 1e-4, 1e-3);
    assert.ok(Math.abs(b.y - 4.8) < 0.05, `双层箱顶 y=${b.y}`);
  });
}

let physFailed = null;
try { testPhysics(); console.log('PHYS OK'); } catch (e) { physFailed = e; console.error('PHYS FAIL:', e.message); }

// ---------------- 测试 2：服务器系统（真实 WS 连接 3224） ----------------
async function testServer() {
  const { spawn } = await import('node:child_process');
  const PORT = 3224;
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', d => log += d);
  srv.stderr.on('data', d => log += d);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const WebSocket = (await import('ws')).default;

  async function until(fn, timeout = 8000, step = 100) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { try { if (await fn()) return; } catch (e) { } await wait(step); }
    throw new Error('等待超时: ' + log.slice(-500));
  }

  try {
    await until(async () => {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/servers`);
      return r.ok;
    });
    // WS 客户端包装
    let cidSeq = 0;
    function client(name, opts = {}) {
      const cid = ++cidSeq;
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
        const c = { ws, name, msgs: [], closed: false, cid };
        ws.on('message', (buf) => {
          const m = JSON.parse(buf.toString());
          if (Array.isArray(m)) { m.forEach(x => c.msgs.push(x)); c.onmsg && c.onmsg(x); }
          else { c.msgs.push(m); c.onmsg && c.onmsg(m); }
          if (m.t === 'welcome') { c.welcome = m; resolve(c); }
          if (m.t === 'err') reject(new Error(m.msg));
        });
        ws.on('close', () => { c.closed = true; });
        ws.on('error', (e) => { if (!c.welcome) reject(e); });
        ws.on('open', () => ws.send(JSON.stringify({ t: opts.quick ? 'quick' : 'join', name, team: opts.team || 'BL', room: opts.room, create: opts.create, serverName: opts.serverName })));
      });
    }
    const send = (c, m) => c.ws.send(JSON.stringify(m));
    const waitMsg = (c, type, timeout = 5000) => new Promise((res, rej) => {
      const found = c.msgs.find(m => m.t === type);
      if (found) return res(found);
      const timer = setTimeout(() => rej(new Error(`等待 ${type} 超时`)), timeout);
      c.onmsg = (m) => { if (m.t === type) { clearTimeout(timer); res(m); } };
    });

    // ---- 2.1 创建服务器 ----
    const owner = await client('房主甲', { create: true, serverName: '甲的战场' });
    assert.ok(owner.welcome.room && owner.welcome.room !== 'default', '创建服务器失败');
    const svrName = owner.welcome.room;
    assert.strictEqual(owner.welcome.isOwner, 1, '创建者应为房主');
    assert.strictEqual(owner.welcome.serverName, '甲的战场', '服务器显示名不符');

    // ---- 2.2 加入 + 实时列表 ----
    const p2 = await client('队员乙', { room: svrName });
    assert.strictEqual(p2.welcome.room, svrName, '加入服务器失败');
    await until(async () => {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
      const s = list.find(x => x.id === svrName);
      return s && s.count === 2 && s.owner === '房主甲' && s.status === 'playing';
    });
    let list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
    assert.ok(list.some(x => x.classic && x.id === 'default'), '经典服务器应在列表中');

    // ---- 2.3 非房主退出对局：服务器不解散 ----
    send(p2, { t: 'leaveServer' });
    await wait(300);
    list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
    assert.ok(list.find(x => x.id === svrName && x.count === 1), '非房主退出后服务器应保留');
    p2.ws.close();

    // ---- 2.4 房主主动退出 → 立即解散 + 广播 ----
    // 重新加入一个队员，再让房主退出
    const p3 = await client('队员丙', { room: svrName });
    send(owner, { t: 'leaveServer' });
    const dis = await waitMsg(p3, 'dissolve', 5000);
    assert.ok(dis, '队员应收到解散通知');
    await until(async () => {
      list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
      return !list.find(x => x.id === svrName);
    });
    p3.ws.close();

    // ---- 2.5 快速匹配：优先人最多的未满服务器，无服务器则自动创建 ----
    const emptyList = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
    const q1 = await client('匹配者1', { quick: true });
    // 无其他动态服务器（可能匹配进经典或新建）—— 有房间即视为通过
    assert.ok(q1.welcome.room, '快速匹配未进入任何服务器');
    // 建两个服务器，人数 2 和 1，快速匹配应进 2 人的
    const hostA = await client('A主', { create: true, serverName: 'A服' });
    await client('A客', { room: hostA.welcome.room });
    const hostB = await client('B主', { create: true, serverName: 'B服' });
    await until(async () => {
      list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
      return list.find(x => x.id === hostA.welcome.room)?.count === 2;
    });
    const q2 = await client('匹配者2', { quick: true });
    assert.strictEqual(q2.welcome.room, hostA.welcome.room, '快速匹配应加入人数最多的未满服务器');
    [q1, hostA, hostB, q2].forEach(c => { try { send(c, { t: 'leaveServer' }); } catch (e) { } });
    await wait(300);
    [q1, hostA, hostB, q2].forEach(c => { try { c.ws.close(); } catch (e) { } });

    // ---- 2.6 动态服务器上限 10 ----
    const hosts = [];
    for (let i = 0; i < 10; i++) hosts.push(await client('队长' + i, { create: true, serverName: 'S' + i }));
    await until(async () => {
      list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
      return list.filter(x => !x.classic).length >= 10;
    });
    let rejected = false;
    try { await client('队长X', { create: true, serverName: 'SX' }); } catch (e) { rejected = /服务器数量已达上限/.test(e.message); }
    assert.ok(rejected, '第 11 个动态服务器应被拒绝且提示上限');
    // 经典 default 仍可加入（不占名额）
    const classicJoin = await client('经典玩家', { room: 'default' });
    assert.strictEqual(classicJoin.welcome.room, 'default', '经典服务器应可加入');
    hosts.forEach(c => { try { send(c, { t: 'leaveServer' }); } catch (e) { } });
    classicJoin.ws.close();
    await wait(300);
    hosts.forEach(c => { try { c.ws.close(); } catch (e) { } });

    // ---- 2.7 伪造房主身份应被拒绝 ----
    const victim = await client('真房主', { create: true, serverName: '防伪测试' });
    const impostor = await client('冒充者', { room: victim.welcome.room });
    send(impostor, { t: 'leaveServer' }); // 非房主尝试解散动作
    await wait(400);
    list = await (await fetch(`http://127.0.0.1:${PORT}/api/servers`)).json();
    assert.ok(list.find(x => x.id === victim.welcome.room), '非房主不能触发解散');
    send(victim, { t: 'leaveServer' });
    await wait(400);
    impostor.ws.close();

    console.log('SERVER OK');
  } finally {
    srv.kill();
  }
}

let srvFailed = null;
try { await testServer(); } catch (e) { srvFailed = e; console.error('SERVER FAIL:', e.message); }

if (physFailed || srvFailed) {
  console.error('\n==== SMOKE FAILED ====');
  if (physFailed) console.error('物理:', physFailed.message);
  if (srvFailed) console.error('服务器:', srvFailed.message);
  process.exit(1);
}
console.log('ALL SMOKE TESTS PASSED');
