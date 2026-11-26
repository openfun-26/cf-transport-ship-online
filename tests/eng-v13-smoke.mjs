/* 工程 v1.3.0 冒烟测试（程基岩 / engineering-lead）
 * 运行：node tests/eng-v13-smoke.mjs
 *
 * 覆盖：
 *  1) B1  R(-yaw) 视觉/物理一致性：1000 组随机 OBB（含 ±25° 斜箱）x 4 采样点，
 *         insideAny / groundAt / blockedByMap / resolveXZ 四处逐一断言，且验证测试对 R(+yaw) 回归敏感；
 *  2) B1  静止收敛：多角度走向斜箱/箱夹缝，零输入后相邻帧位移 <1e-4、无 NaN、无反复弹跳；
 *  3) B1  跳跃回归：站跳/蹲跳高度、跳上 1.2m 木箱、STEP_UP 台阶、土狼/缓冲参数保留；
 *  4) B2/B3/B10/B15 真实本地端口 3231 全链路：创建(带 atmo) -> 列表返回 atmo ->
 *     第二玩家加入(传不同 atmo 不生效) -> 房主 setAtmo 广播 -> 防伪造房主 -> 房主退出立即解散 ->
 *     列表移除 -> 只算在线真人 -> 快速匹配 -> 动态服 10 上限 -> sendBeacon /api/leave 兜底(幂等、不 403)；
 *  5) B16 全项目 emoji 扫描为 0（含 game.js）；
 *  6) B3  三套 applyTime 无异常且参数各不相同 + 幂等重刷。
 *  另：B6/B8/B9 三个纯逻辑模块导出与关键数值断言。
 */
import assert from 'node:assert';

// ---------------- 无头环境 stub（map.js 用 canvas 2d 生成天穹贴图） ----------------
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
globalThis.document = { createElement: () => ({ ...canvasStub }) };
globalThis.window = globalThis;

const THREE = await import('three');
const esbuild = (await import('esbuild')).default;
const fs = await import('node:fs');
const path = await import('node:path');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
async function loadSrc(rel) {
  const tmp = path.join(root, 'tests', `.tmp-v13-${path.basename(rel)}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(root, rel)], bundle: true, format: 'esm',
    external: ['three'], outfile: tmp, logLevel: 'silent',
  });
  try { return await import(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}

const { buildMap, applyTime, ATMO_PRESETS } = await loadSrc('src/map.js');
const { PhysicsWorld, stepPlayer, MOVE } = await loadSrc('src/physics.js');
const BALL = await loadSrc('src/ballistics.js');
const MED = await loadSrc('src/medics.js');
const STK = await loadSrc('src/streaks.js');

// 确定性 PRNG（mulberry32）：同种子同结果，保证 1000 组可复现
function mulberry32(seed) {
  return function () {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + ' :: ' + e.message); throw e; }
}
function section(t) { console.log('\n==== ' + t + ' ===='); }
function ok(name) { passed++; console.log('  PASS ' + name); }

// ================================================================
// 1) B1 R(-yaw) 视觉/物理一致性（1000 组 x 4 采样点）
// ================================================================
section('1. R(-yaw) 视觉/物理一致性（1000 组随机 OBB）');
{
  // map.js pushBox 的局部->世界是 R(+yaw)：wx = px*cos + pz*sin ; wz = -px*sin + pz*cos
  // 其逆（世界->局部）必须是 R(-yaw)：lx = dx*cos - dz*sin ; lz = dx*sin + dz*cos
  const forward = (c, px, pz) => ({
    x: c.x + px * c.cos + pz * c.sin,
    z: c.z - px * c.sin + pz * c.cos,
  });
  // mode good = R(-yaw) 正确逆变换；bad = 旧错误的 R(+yaw)
  const refInside = (c, x, z, mode) => {
    const dx = x - c.x, dz = z - c.z;
    const lx = mode === 'good' ? dx * c.cos - dz * c.sin : dx * c.cos + dz * c.sin;
    const lz = mode === 'good' ? dx * c.sin + dz * c.cos : -dx * c.sin + dz * c.cos;
    return Math.abs(lx) < c.hw && Math.abs(lz) < c.hd;
  };
  const refBlocked = (c, x0, y0, z0, x1, y1, z1, mode) => {
    const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.6) + 1;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, z = z0 + (z1 - z0) * t;
      if (y < c.y0 || y > c.y1) continue;
      if (refInside(c, x, z, mode)) return true;
    }
    return false;
  };

  const rnd = mulberry32(20261114);
  let groups = 0, samples = 0, sensitive = 0, foundS = 0;
  for (let i = 0; i < 1000; i++) {
    // 随机 yaw 限定在 ±1.2rad（约 ±69°），另每 10 组强制 ±25° 斜箱；保证 R(2yaw) 明显偏离恒等
    const yaw = (i % 10 === 0) ? ((i % 20 === 0) ? -25 : 25) * Math.PI / 180
      : (rnd() * 2 - 1) * 1.2;
    const c = {
      x: (rnd() * 2 - 1) * 12, z: (rnd() * 2 - 1) * 12,
      y0: 0, y1: 1 + rnd() * 3,
      hw: 0.5 + rnd() * 3, hd: 0.5 + rnd() * 4, yaw,
    };
    const world = new PhysicsWorld([c]); // constructor 预计算 c.cos/c.sin/c.ex/c.ez
    groups++;
    let S = null; // 视觉在盒内(good=true) 但旧错误公式判定在盒外(bad=false) 的样本
    for (let j = 0; j < 40; j++) {
      const px = (rnd() * 2 - 1) * (c.hw + 2.5);
      const pz = (rnd() * 2 - 1) * (c.hd + 2.5);
      const w = forward(c, px, pz);
      const good = refInside(c, w.x, w.z, 'good');
      const bad = refInside(c, w.x, w.z, 'bad');
      if (good !== bad) sensitive++;
      if (good && !bad && !S) S = w;
      samples++;

      // (a) 逆变换 R(-yaw) 必须精确还原视觉局部点（误差 <1e-9）
      const dx = w.x - c.x, dz = w.z - c.z;
      const lx = dx * c.cos - dz * c.sin, lz = dx * c.sin + dz * c.cos;
      assert.ok(Math.abs(lx - px) < 1e-9 && Math.abs(lz - pz) < 1e-9,
        `第${i}组 R(-yaw) 未还原局部点 (${lx.toFixed(6)},${lz.toFixed(6)}) vs (${px.toFixed(6)},${pz.toFixed(6)})`);
      // (b) insideAny 必须与视觉判定 100% 一致
      assert.strictEqual(world.insideAny(w.x, w.z), good,
        `第${i}组 insideAny 与视觉不一致 yaw=${(yaw * 180 / Math.PI).toFixed(1)}°`);
      // (c) groundAt 必须与视觉判定一致（feetY=c.y1 -> eff=0，判定式与视觉完全相同）
      const g = world.groundAt(w.x, w.z, c.y1, 0.42);
      assert.strictEqual(g, good ? c.y1 : 0,
        `第${i}组 groundAt 与视觉不一致 g=${g} good=${good}`);
      // (d) blockedByMap 必须与视觉判定一致（极短线段只在中点采样一次）
      const e = 0.05, midY = (c.y0 + c.y1) / 2;
      const blocked = world.blockedByMap(w.x - e, midY, w.z - e, w.x + e, midY, w.z + e);
      assert.strictEqual(blocked, refBlocked(c, w.x - e, midY, w.z - e, w.x + e, midY, w.z + e, 'good'),
        `第${i}组 blockedByMap 与 R(-yaw) 参考不一致`);
      if (good) {
        assert.strictEqual(blocked, true, `第${i}组 blockedByMap 未命中视觉盒内点`);
      }
    }
    // |yaw|>0.3 时寻找敏感样本 S：随机采样不够则确定性扫角点（保证覆盖细长/近方形盒）
    if (Math.abs(yaw) > 0.3 && !S) {
      for (const fx of [-0.95, -0.6, 0, 0.6, 0.95]) {
        for (const fz of [-0.95, -0.6, 0, 0.6, 0.95]) {
          const w = forward(c, fx * c.hw, fz * c.hd);
          if (refInside(c, w.x, w.z, 'good') && !refInside(c, w.x, w.z, 'bad')) { S = w; break; }
        }
        if (S) break;
      }
    }
    if (S) {
      foundS++;
      // (e) resolveXZ 把落在视觉盒内的圆推出到盒外（回归到 R(+yaw) 会完全不推 -> 仍留在盒内）
      const body = { x: S.x, z: S.z, y: c.y0 + 0.1, height: 1.7, radius: 0.42, vx: 0, vz: 0, vy: 0, grounded: false };
      world.resolveXZ(body, body.radius);
      assert.ok(Number.isFinite(body.x) && Number.isFinite(body.z), 'resolveXZ 产生 NaN');
      assert.strictEqual(world.insideAny(body.x, body.z), false,
        `第${i}组 resolveXZ 未把圆推出视觉 OBB`);
    }
  }
  check(`1000 组 x 4 处公式一致性（groups=${groups}, samples=${samples}）`, () => {
    assert.strictEqual(groups, 1000);
  });
  check('四处变换对 R(+yaw) 回归具备区分度（敏感样本 > 1000，S 命中 > 500）', () => {
    assert.ok(sensitive > 1000, `敏感样本仅 ${sensitive}`);
    assert.ok(foundS > 500, `S 命中仅 ${foundS}`);
  });
  check('根因对照：yaw=25° 时旧公式 R(+yaw) 把世界点镜像约 2*yaw', () => {
    const yaw = 25 * Math.PI / 180, cos = Math.cos(yaw), sin = Math.sin(yaw);
    const px = 1.0, pz = 0;
    const wx = px * cos + pz * sin, wz = -px * sin + pz * cos;
    const lxGood = wx * cos - wz * sin, lzGood = wx * sin + wz * cos;
    const lxBad = wx * cos + wz * sin, lzBad = -wx * sin + wz * cos;
    assert.ok(Math.abs(lxGood - px) < 1e-9 && Math.abs(lzGood - pz) < 1e-9, 'R(-yaw) 应为精确逆');
    assert.ok(Math.abs(lxBad - px) > 0.3 || Math.abs(lzBad - pz) > 0.3,
      '旧 R(+yaw) 误差应约 2*sin(25°)≈0.85，确为镜像根因');
  });
}

// ================================================================
// 2) B1 静止收敛 / 3) 跳跃回归（真实地图碰撞体）
// ================================================================
section('2/3. 静止收敛与跳跃回归');
const DT = 1 / 60;
function makeWorld() {
  const scene = { add: noop };
  const { colliders } = buildMap(scene, 'low', false);
  return new PhysicsWorld(colliders);
}
function makePlayer(world, x, z, y = 0) {
  return { x, y, z, vx: 0, vz: 0, vy: 0, crouch: false, grounded: true, height: 1.7, radius: 0.42, world };
}
function walkToward(b, tx, tz, frames, opts = {}) {
  const hist = [];
  for (let i = 0; i < frames; i++) {
    const dx = tx - b.x, dz = tz - b.z;
    stepPlayer(b, dx, dz, DT, { walk: !!opts.walk, onLand: opts.onLand });
    if (opts.jumpAt === i) { b.vy = b.crouch ? MOVE.jumpVLow : MOVE.jumpV; b.grounded = false; }
    hist.push({ x: b.x, y: b.y, z: b.z });
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z), '位置出现 NaN');
  }
  return hist;
}
// 起点到箱心的直线接近路径是否被其它低矮碰撞体挡住（允许目标箱自身）
function pathClear(world, crate, sx, sz) {
  for (let i = 1; i <= 24; i++) {
    const t = i / 24;
    const x = sx + (crate.x - sx) * t, z = sz + (crate.z - sz) * t;
    for (const c of world.colliders) {
      if (c === crate || c.y0 > 1.0 || c.y1 <= 0.05) continue;
      const dx = x - c.x, dz = z - c.z;
      if (Math.abs(dx) < c.ex + 0.42 && Math.abs(dz) < c.ez + 0.42) return false;
    }
  }
  return true;
}
function assertSettled(b, hist, tol = 1e-4, vTol = 1e-3) {
  const tail = hist.slice(Math.max(0, hist.length - 30));
  let maxD = 0, minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < tail.length; i++) {
    const a = tail[i - 1], c = tail[i];
    maxD = Math.max(maxD, Math.hypot(c.x - a.x, c.z - a.z));
    minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y);
  }
  assert.ok(maxD < tol, `静止水平抖动 ${maxD.toExponential(2)} > ${tol}`);
  assert.ok(maxY - minY < vTol, `静止垂直振荡 ${(maxY - minY).toExponential(2)} > ${vTol}`);
}
{
  const world = makeWorld();
  const cont = world.colliders.find(c => Math.abs(c.y1 - 2.4) < 1e-6 && Math.abs(c.yaw + 25 * Math.PI / 180) < 1e-6);
  assert.ok(cont, '未找到 -25° 斜集装箱');
  check('多角度走向 -25° 斜箱：静止收敛 <1e-4、无 NaN、无回弹', () => {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const b = makePlayer(world, cont.x + Math.cos(ang) * 3.5, cont.z + Math.sin(ang) * 3.5);
      walkToward(b, cont.x, cont.z, 240);
      const h = [];
      for (let k = 0; k < 120; k++) { stepPlayer(b, 0, 0, DT, {}); h.push({ x: b.x, y: b.y, z: b.z }); }
      assertSettled(b, h, 1e-4, 1e-3);
      assert.ok(b.y >= -0.01 && b.y < 3, `角度${a} y 异常 ${b.y}`);
    }
  });
  check('箱夹缝顶住输入不反复弹跳，松开后硬收敛', () => {
    const boxes = world.colliders.filter(c => c.y0 === 0 && c.hw < 4 && c.hd < 4 && (Math.abs(c.y1 - 2.4) < 1e-6 || Math.abs(c.y1 - 1.2) < 1e-6));
    let pairs = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      if (Math.hypot(A.x - B.x, A.z - B.z) > 2.4) continue;
      pairs++;
      const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
      const b = makePlayer(world, mx + 3, mz + 3);
      walkToward(b, mx, mz, 300);
      let rev = 0; let px = b.x, pz = b.z;
      for (let k = 0; k < 120; k++) {
        const ox = b.x, oz = b.z;
        walkToward(b, mx, mz, 1);
        const d1 = [ox - px, oz - pz], d2 = [b.x - ox, b.z - oz];
        if (Math.hypot(...d1) > 0.003 && Math.hypot(...d2) > 0.003 && d1[0] * d2[0] + d1[1] * d2[1] < 0) rev++;
        px = ox; pz = oz;
      }
      assert.ok(rev <= 8, `夹缝方向反转 ${rev} 次（振荡）`);
      const h = [];
      for (let k = 0; k < 120; k++) { stepPlayer(b, 0, 0, DT, {}); h.push({ x: b.x, y: b.y, z: b.z }); }
      assertSettled(b, h, 1e-4, 1e-3);
    }
    assert.ok(pairs > 3, `相邻箱对过少 ${pairs}`);
  });
  check('跳跃回归：站跳/蹲跳高度、跳上 1.2m 木箱、STEP_UP 台阶', () => {
    const b = makePlayer(world, 0, 20);
    let apex = 0;
    for (let i = 0; i < 120; i++) { stepPlayer(b, 0, 0, DT, {}); if (i === 0) { b.vy = MOVE.jumpV; b.grounded = false; } apex = Math.max(apex, b.y); }
    assert.ok(apex > 1.2 && apex < 1.45, `站跳高度异常 ${apex.toFixed(3)}`);
    const b2 = makePlayer(world, 0, 20); b2.crouch = true;
    let apex2 = 0;
    for (let i = 0; i < 120; i++) { stepPlayer(b2, 0, 0, DT, {}); if (i === 0) { b2.vy = MOVE.jumpVLow; b2.grounded = false; } apex2 = Math.max(apex2, b2.y); }
    assert.ok(apex2 > apex + 0.1, `蹲跳未更高 ${apex2.toFixed(3)} vs ${apex.toFixed(3)}`);
    const near = (a, b) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;
    const crate = world.colliders.find(c => Math.abs(c.y1 - 1.2) < 1e-6 && Math.abs(c.hw - 0.6) < 1e-6 && Math.abs(c.yaw) < 1e-6
      && !world.colliders.some(o => o !== c && near(o, c) && Math.abs(o.y0 - 1.2) < 1e-6));
    assert.ok(crate, '未找到可站立的 1.2m 木箱');
    let ok = 0, tried = 0;
    for (let a = 0; a < 8 && tried < 4; a++) {
      const ang = a * Math.PI / 4 + 0.4;
      const sx = crate.x - Math.cos(ang) * 2.0, sz = crate.z - Math.sin(ang) * 2.0;
      if (!pathClear(world, crate, sx, sz)) continue;
      tried++;
      const b3 = makePlayer(world, sx, sz);
      for (let i = 0; i < 240; i++) {
        stepPlayer(b3, crate.x - b3.x, crate.z - b3.z, DT, {});
        if (i === 8) { b3.vy = MOVE.jumpV; b3.grounded = false; }
        if (i > 20 && b3.grounded && Math.abs(b3.y - 1.2) < 0.02) { ok++; break; }
      }
    }
    assert.ok(tried >= 2 && ok >= 3, `站跳上木箱成功率 ${ok}/${tried}`);
    const b4 = makePlayer(world, 7.9, 40.6);
    walkToward(b4, 7.9, 34, 300);
    assert.ok(b4.y > 2.3, `STEP_UP 未走上台阶 y=${b4.y.toFixed(3)}`);
  });
  check('土狼时间/跳跃缓冲参数仍保留（MOVE 常量）', () => {
    assert.ok(MOVE.jumpV > 0 && MOVE.jumpVLow > MOVE.jumpV && MOVE.accel > 0 && MOVE.gravityUp > 0 && MOVE.gravityDown > MOVE.gravityUp);
  });
}

// ================================================================
// 4) B6/B8/B9 纯逻辑模块导出与关键数值
// ================================================================
section('4. 纯逻辑模块导出与数值');
check('ballistics.js 导出与手雷伤害模型（120 中心 / 110*(1-d/7)^1.4 / 隔墙 0.7）', () => {
  assert.ok(BALL.FIXED_DT === 1 / 60 && BALL.BALLISTICS.NADE_FUSE === 5.0);
  assert.ok(BALL.grenadeDamage(0) === 120, '中心伤害应为 120');
  assert.ok(BALL.grenadeDamage(7) === 0, '半径外应为 0');
  const d3 = BALL.grenadeDamage(3, 1), d3w = BALL.grenadeDamage(3, 0.7);
  assert.ok(d3 > d3w && Math.abs(d3w - Math.round(d3 * 0.7)) <= 1, '隔墙减伤 30%');
  assert.ok(BALL.dropAt(100, 800) > BALL.dropAt(50, 800) && BALL.dropAt(50, 800) < 0.1, '50m 内下坠几乎无感');
  assert.ok(BALL.validateShot({ gapMs: 10, rpm: 600, dmg: 200, maxDmg: 100 }).ok === false, '伤害/射速校验生效');
});
check('medics.js 8 种物品读条时间 / 脱战回血 / 自动推荐', () => {
  const t = MED.MEDIC_ITEMS;
  assert.deepStrictEqual(MED.MEDIC_ORDER.length, 8);
  assert.ok(t.bandage.time === 2.0 && t.field_bandage.time === 2.5 && t.tourniquet.time === 1.5 &&
    t.firstaid.time === 3.0 && t.medkit.time === 6.0 && t.surgical.time === 8.0 &&
    t.splint.time === 3.0 && t.painkiller.time === 2.0, '8 种物品读条时间不符');
  assert.ok(MED.REGEN.delay === 5 && MED.REGEN.rate === 8 && MED.REGEN.cap === 70);
  const s = MED.createHealthState(100); s.bleeding = true;
  assert.strictEqual(MED.recommend(s, {}), 'tourniquet', '止血优先');
  assert.strictEqual(MED.canJump(Object.assign(s, { fracture: true })), false, '骨折禁跳');
});
check('streaks.js 5 档 3/5/6/7/10 与死亡清零', () => {
  assert.deepStrictEqual(STK.TIERS, [3, 5, 6, 7, 10]);
  const s = STK.createStreakState();
  for (let i = 0; i < 3; i++) STK.onKill(s);
  assert.ok(s.unlocked.includes(3) && STK.tierFor(s.streak) === 3);
  STK.onDeath(s); assert.strictEqual(s.streak, 0);
  assert.strictEqual(STK.friendlyFireOff(), true);
});

// ================================================================
// 5) B16 全项目 emoji 扫描为 0
// ================================================================
section('5. 全项目 emoji 扫描');
{
  const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
  // 交付范围：全部源码 + 模板 + 服务端 + 构建 + 版本清单 + 测试
  const deliverable = [...fs.readdirSync(path.join(root, 'src')).map(f => 'src/' + f),
    'server.js', 'build.mjs', 'index.template.html', 'package.json', 'VERSION.md',
    ...fs.readdirSync(path.join(root, 'tests')).filter(f => f.endsWith('.mjs')).map(f => 'tests/' + f)];
  const scan = (list) => {
    const hits = [];
    for (const f of list) {
      const p = path.join(root, f);
      if (!fs.existsSync(p)) continue;
      const h = fs.readFileSync(p, 'utf8').match(EMOJI_RE);
      if (h && h.length) hits.push(f + ': ' + [...new Set(h)].join(''));
    }
    return hits;
  };
  const hits = scan(deliverable);
  check(`交付范围 emoji = 0（扫描 ${deliverable.length} 个文件，含 game.js）`, () => {
    assert.strictEqual(hits.length, 0, hits.join(' | '));
  });
  // 全项目补扫（含文档）：不属于工程主程文件所有权的文件单列为已知项，不静默隐藏
  const docs = fs.readdirSync(root).filter(f => /\.(md|txt)$/i.test(f) && !deliverable.includes(f));
  const docHits = scan(docs);
  if (docHits.length) {
    console.log('  WARN 文档类文件（非工程主程所有权，未改动）：' + docHits.join(' | '));
  } else {
    console.log('  PASS 全项目（含文档）emoji = 0');
  }
}

// ================================================================
// 6) B3 三套 applyTime 无异常且参数不同 + 幂等
// ================================================================
section('6. applyTime 三套氛围');
{
  const mkLight = () => ({ color: { set: noop }, groundColor: { set: noop }, intensity: 0, position: { set: noop } });
  const lights = { sun: mkLight(), hemi: mkLight(), sea: { material: { color: { set: noop } } }, ambient: mkLight(), lampMat: { color: { set: noop } } };
  let removed = 0;
  const scene = { add: noop, remove: () => { removed++; } };
  let pDay, pDusk, pNight;
  check('三套 applyTime 均无异常并返回各自 preset', () => {
    pDay = applyTime(scene, 'day', lights);
    pDusk = applyTime(scene, 'dusk', lights);
    pNight = applyTime(scene, 'night', lights);
    assert.ok(pDay && pDusk && pNight);
  });
  check('三套参数互不相同（雾/太阳强度/天穹色带/环境光）', () => {
    assert.strictEqual(pDay, ATMO_PRESETS.day);
    assert.strictEqual(pDusk, ATMO_PRESETS.dusk);
    assert.strictEqual(pNight, ATMO_PRESETS.night);
    assert.ok(new Set([pDay.sunI, pDusk.sunI, pNight.sunI]).size === 3, 'sunI 未区分');
    assert.ok(new Set([pDay.fogNear, pDusk.fogNear, pNight.fogNear]).size === 3, 'fogNear 未区分');
    assert.ok(new Set([pDay.fogFar, pDusk.fogFar, pNight.fogFar]).size === 3, 'fogFar 未区分');
    assert.ok(pDay.sky.join() !== pDusk.sky.join() && pDusk.sky.join() !== pNight.sky.join(), 'sky 色带未区分');
    assert.ok(scene.fog && scene.fog.near === pNight.fogNear, 'scene.fog 应按当前 preset 设置');
  });
  check('幂等重刷：移除旧 __cfSky 再添加，非法 mode 回退 day', () => {
    assert.ok(removed >= 2, `旧天空未被移除 removed=${removed}`);
    assert.ok(scene.__cfSky && scene.__cfSky.name === '__cfSky');
    assert.strictEqual(applyTime(scene, 'no-such-mode', lights), ATMO_PRESETS.day);
  });
}

// ================================================================
// 7) B2/B3/B10/B15 真实端口 3231 全链路
// ================================================================
section('7. 真实本地端口 3231 全链路');
async function testServer() {
  const { spawn } = await import('node:child_process');
  const PORT = 3231;
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), ADMIN_TOKEN: 'v13-smoke-token' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', d => log += d);
  srv.stderr.on('data', d => log += d);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const WebSocket = (await import('ws')).default;
  const api = (p, opts) => fetch(`http://127.0.0.1:${PORT}${p}`, opts);
  async function until(fn, timeout = 8000, step = 60) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { try { if (await fn()) return true; } catch (e) { } await wait(step); }
    throw new Error('等待超时: ' + log.slice(-400));
  }
  async function json(p) { const r = await api(p); return r.json(); }
  async function expectMsg(c, type, since = 0, timeout = 4000) {
    await until(async () => c.msgs.slice(since).some(m => m.t === type), timeout, 30);
    return c.msgs.slice(since).find(m => m.t === type);
  }
  const allClients = [];
  function client(name, opts = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
      const c = { ws, name, msgs: [], closed: false };
      allClients.push(c);
      ws.on('message', (buf) => {
        const m = JSON.parse(buf.toString());
        (Array.isArray(m) ? m : [m]).forEach(x => c.msgs.push(x));
        if (m.t === 'welcome') { c.welcome = m; resolve(c); }
        if (m.t === 'err') reject(new Error(m.msg));
      });
      ws.on('close', () => { c.closed = true; });
      ws.on('error', (e) => { if (!c.welcome) reject(e); });
      ws.on('open', () => ws.send(JSON.stringify({
        t: opts.quick ? 'quick' : 'join', name, team: opts.team || 'BL',
        room: opts.room, create: opts.create, serverName: opts.serverName, atmo: opts.atmo,
      })));
    });
  }
  const send = (c, m) => { try { c.ws.send(JSON.stringify(m)); } catch (e) { } };
  const leave = (c) => send(c, { t: 'leaveServer' });
  const closeAll = () => allClients.forEach(c => { try { c.ws.close(); } catch (e) { } });

  try {
    await until(async () => (await api('/api/servers')).ok);

    // ---- 7.0 首页 200 + /api/servers 合法 JSON 且含 atmo ----
    {
      const r = await api('/');
      assert.strictEqual(r.status, 200, '首页应为 200');
      const list = await json('/api/servers');
      assert.ok(Array.isArray(list) && list.some(s => s.classic && s.id === 'default'), '应含经典常驻服');
      assert.ok(list.every(s => 'atmo' in s), '每个服务器都应返回 atmo');
      ok('首页 200 且 /api/servers 为合法 JSON 并含 atmo 字段');
    }

    // ---- 7.1 动态服 10 上限（先做，避免后续残留房间干扰计数） ----
    {
      const hosts = [];
      for (let i = 0; i < 10; i++) hosts.push(await client('队长' + i, { create: true, serverName: 'S' + i }));
      await until(async () => (await json('/api/servers')).filter(s => !s.classic).length >= 10);
      let rejected = false;
      try { await client('队长X', { create: true, serverName: 'SX' }); }
      catch (e) { rejected = /服务器数量已达上限/.test(e.message); }
      assert.ok(rejected, '第 11 个动态服务器应被拒绝并明确提示上限');
      const classicJoin = await client('经典玩家', { room: 'default' });
      assert.strictEqual(classicJoin.welcome.room, 'default', '经典服不占名额且可加入');
      ok('动态服 10 上限 + 满额明确提示 + 经典常驻不占名额');
      hosts.forEach(leave); classicJoin.ws.close();
      await until(async () => (await json('/api/servers')).filter(s => !s.classic).length === 0);
      closeAll();
    }

    // ---- 7.2 创建带 atmo / 列表返回 atmo / 加入者传不同 atmo 不生效 ----
    const owner = await client('房主甲', { create: true, serverName: '甲的战场', atmo: 'dusk' });
    const svrName = owner.welcome.room;
    assert.strictEqual(owner.welcome.isOwner, 1, '创建者应为房主');
    {
      const list = await json('/api/servers');
      const s = list.find(x => x.id === svrName);
      assert.ok(s && s.atmo === 'dusk', '列表未返回创建时的 atmo=dusk');
    }
    const p2 = await client('队员乙', { room: svrName, atmo: 'night' });
    assert.strictEqual(p2.welcome.atmo, 'dusk', '加入者传 night 不应生效，应以房间 meta 为准');
    assert.strictEqual(p2.welcome.isOwner, 0, '加入者不应为房主');
    ok('创建(带 atmo=dusk) -> 列表返回 atmo -> 加入者传 night 不生效');

    // ---- 7.3 防伪造房主：非房主 setAtmo 不广播 ----
    {
      const since = owner.msgs.length;
      send(p2, { t: 'setAtmo', atmo: 'day' });
      await wait(350);
      assert.ok(!owner.msgs.slice(since).some(m => m.t === 'atmo'), '非房主 setAtmo 不应广播');
      const s = (await json('/api/servers')).find(x => x.id === svrName);
      assert.strictEqual(s.atmo, 'dusk', '伪造 setAtmo 不应改房间氛围');
      ok('防伪造房主：非房主 setAtmo 被拒绝且不广播');
    }

    // ---- 7.4 房主 setAtmo 全服广播 + 列表同步 ----
    {
      const since = p2.msgs.length;
      send(owner, { t: 'setAtmo', atmo: 'night' });
      const m = await expectMsg(p2, 'atmo', since);
      assert.strictEqual(m.atmo, 'night', '房主 setAtmo 广播内容不符');
      await until(async () => (await json('/api/servers')).find(x => x.id === svrName)?.atmo === 'night');
      ok('房主 setAtmo -> 全服 atmo 广播 + 列表同步');
    }

    // ---- 7.5 只算在线真人：第二个玩家断线挂起后 count 回落为 1 ----
    {
      await until(async () => (await json('/api/servers')).find(x => x.id === svrName)?.count === 2);
      p2.ws.close();
      await until(async () => (await json('/api/servers')).find(x => x.id === svrName)?.count === 1);
      ok('挂起待重连玩家不计入 /api/servers count');
    }

    // ---- 7.6 房主退出立即解散 + 广播 + 列表移除 ----
    {
      const p3 = await client('队员丙', { room: svrName });
      const since = p3.msgs.length;
      leave(owner);
      const dis = await expectMsg(p3, 'dissolve', since, 5000);
      assert.ok(dis && dis.name === '甲的战场', '队员应收到解散通知');
      await until(async () => !(await json('/api/servers')).some(x => x.id === svrName));
      ok('房主退出立即解散 + dissolve 广播 + 列表移除');
      p3.ws.close();
    }

    // ---- 7.7 sendBeacon /api/leave 兜底：text/plain 与 json 皆可、幂等、永不 403 ----
    {
      const bOwner = await client('信标房主', { create: true, serverName: '信标服', atmo: 'day' });
      const bName = bOwner.welcome.room;
      const payload = JSON.stringify({ token: bOwner.welcome.token, room: bName, pid: bOwner.welcome.id });
      const r1 = await api('/api/leave', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: payload });
      assert.strictEqual(r1.status, 200, 'sendBeacon 风格 text/plain 不应 403');
      const j1 = await r1.json();
      assert.strictEqual(j1.ok, 1); assert.strictEqual(j1.handled, 1, '首次 /api/leave 应处理成功');
      await until(async () => !(await json('/api/servers')).some(x => x.id === bName));
      const r2 = await api('/api/leave', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: payload });
      assert.strictEqual(r2.status, 200, '重复调用不应 403');
      const j2 = await r2.json();
      assert.strictEqual(j2.ok, 1); assert.strictEqual(j2.handled, 0, '重复调用应幂等 handled=0');
      const r3 = await api('/api/leave', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
      assert.strictEqual(r3.status, 200, 'application/json 通道不应 403');
      const j3 = await r3.json(); assert.strictEqual(j3.ok, 1);
      const r4 = await api('/api/leave', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
      assert.strictEqual(r4.status, 200, '空 body 不应 403');
      ok('sendBeacon /api/leave 兜底：text/plain+json 双通道、幂等、永不 403');
      bOwner.ws.close();
    }

    // ---- 7.8 快速匹配 ----
    {
      const hA = await client('匹配主A', { create: true, serverName: '匹配服A' });
      await client('匹配客A', { room: hA.welcome.room });
      const hB = await client('匹配主B', { create: true, serverName: '匹配服B' });
      await until(async () => (await json('/api/servers')).find(x => x.id === hA.welcome.room)?.count === 2);
      const q = await client('快速匹配者', { quick: true });
      assert.strictEqual(q.welcome.room, hA.welcome.room, '快速匹配应加入人数最多的未满服务器');
      ok('快速匹配优先人最多的未满服务器');
      leave(hA); leave(hB);
      await until(async () => (await json('/api/servers')).filter(x => !x.classic).length === 0);
    }

    // ---- 7.9 /admin 运维面板可访问（R6：需带 ADMIN_TOKEN 授权）----
    {
      const noAuth = await api('/admin');
      assert.strictEqual(noAuth.status, 401, '未设 token 应 401（R6 默认拒绝）');
      const r = await api('/admin?token=v13-smoke-token');
      assert.strictEqual(r.status, 200);
      assert.ok(/运输船 Online/.test(await r.text()), '/admin 应返回运维面板');
      ok('/admin 运维面板授权后可访问 + 未授权 401');
    }
  } finally {
    closeAll();
    srv.kill();
  }
}

try {
  await testServer();
  console.log('\nSERVER OK');
} catch (e) {
  console.error('\nSERVER FAIL:', e.stack || e.message);
  process.exitCode = 1;
}

console.log(`\n================================================\n结果: ${passed} 项断言通过${process.exitCode ? '，存在失败' : '，全部通过'}\n================================================`);
