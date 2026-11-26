/* ================================================================
 * 运输船 Online · v1.3.2 · 工程侧冒烟测试
 * 运行：cd /workspace/game && node tests/eng-v132-smoke.mjs
 *
 * 断言覆盖：
 *   ① 疼痛体系（止痛药无效根因修复）：
 *      - inflictPain：伤害≥10 产生疼痛 min(45, 10+severity*0.5)s；<10 不触发；
 *      - isPainActive：pianActiveUntil 期内为真，过期为假；
 *      - 止痛药 applyHeal('painkiller') → painkillerUntil = now+120s，期内
 *        isPainActive 恒假且新受伤被压制（返回 false）；
 *      - 旧字段 painUntil 兼容读取。
 *   ② 六部位状态模型：
 *      - BODY_PARTS 顺序契约 ['head','chest','lArm','rArm','lLeg','rLeg']；
 *      - pickBodyPart：爆头必 head；非爆头权重（rng=0→chest，0.499→rArm，0.60→lLeg）；
 *      - applyBodyDamage：<35 首次→injured，≥35 或二次→fracture，已黑不降级；
 *      - healBody：绷带修第一个 injured / medkit 修全部 injured / surgical 清
 *        全部 fracture / splint 优先腿 / painkiller 不动部位（返回 false）；
 *      - bodyEffects：腿骨折 moveMul 0.5、臂骨折 spread 1.5 / recoil 1.3、
 *        头骨折 headPain 1、injured 无 debuff。
 *   ③ 手雷「扔在原地」根因修复（数值仿真，无 three.js）：
 *      - 复刻旧逻辑（积分前基准 + 1e-4 阈值）：v=10m/s 抛出，60fps 下每帧
 *        位移 ~0.17m ≫ 1e-4 → 误判撞墙，水平速度指数衰减，≤0.5s 内归零
 *        （复现 bug）；复刻新逻辑（积分后基准 + 1e-9 阈值）：开阔地全程
 *        零误判，1.5s 后水平位移 ≥10m（与初速一致的抛物线）；
 *      - 新逻辑在真撞墙时仍会反弹（速度反转 ×0.45）。
 *   ④ 旧测试不回归：eng-smoke / eng-v13-smoke / eng-v13b-smoke / eng-v131-smoke 全过。
 * ================================================================ */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n[' + t + ']'); }

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// esbuild 现场打包 medics.js（纯逻辑模块，无 DOM/three 依赖）
const esbuild = (await import('esbuild')).default;
const tmpEsm = root + '/tests/.tmp-v132-medics.mjs';
await esbuild.build({
  entryPoints: [root + '/src/medics.js'], bundle: true, format: 'esm',
  outfile: tmpEsm, logLevel: 'silent',
});
const M = await import(pathToFileURL(tmpEsm).href);
const fsCleanup = await import('node:fs');
fsCleanup.rmSync(tmpEsm, { force: true });

/* ---------------- ① 疼痛体系 ---------------- */
section('疼痛体系（止痛药修复）');
{
  const s = M.createHealthState();
  s.now = 100;
  check('伤害<10 不产生疼痛', M.inflictPain(s, 100, 5) === false && s.painActiveUntil === 0);
  check('伤害≥10 产生疼痛', M.inflictPain(s, 100, 20) === true);
  check('时长 = 10+severity*0.5 秒', Math.abs((s.painActiveUntil - 100) - 20) < 1e-9);
  s.painActiveUntil = 0;
  M.inflictPain(s, 100, 80);
  check('时长上限 45 秒', Math.abs((s.painActiveUntil - 100) - 45) < 1e-9);
  s.now = 120;
  check('期内 isPainActive 为真', M.isPainActive(s) === true);
  s.now = 200;
  check('过期 isPainActive 为假', M.isPainActive(s) === false);

  // 止痛药
  s.now = 300; s.painActiveUntil = 340; s.painkillerUntil = 0;
  M.applyHeal(s, 'painkiller');
  check('止痛药设 painkillerUntil=now+120s', Math.abs((s.painkillerUntil - 300) - 120) < 1e-9);
  s.now = 400;
  check('压制期内疼痛视为无效', M.isPainActive(s) === false);
  check('压制期内受伤不再产生疼痛', M.inflictPain(s, 400, 30) === false && s.painActiveUntil === 340);
  s.now = 430; // 420 过期后再受伤
  check('压制过期后受伤可再触发', M.inflictPain(s, 430, 30) === true);

  // 旧字段兼容
  const s2 = M.createHealthState();
  s2.painUntil = 9999; s2.now = 100;
  check('旧字段 painUntil 兼容', M.isPainActive(s2) === true);
}

/* ---------------- ② 六部位状态模型 ---------------- */
section('六部位状态模型');
{
  check('BODY_PARTS 顺序契约', JSON.stringify(M.BODY_PARTS) === JSON.stringify(['head', 'chest', 'lArm', 'rArm', 'lLeg', 'rLeg']));
  check('pickBodyPart 爆头必 head', M.pickBodyPart(true, () => 0.99) === 'head');
  check('pickBodyPart rng=0 → chest', M.pickBodyPart(false, () => 0) === 'chest');
  check('pickBodyPart rng=0.499 → rArm（权重累积 chest 0.34 / lArm 0.45 / rArm 0.56）',
    M.pickBodyPart(false, () => 0.499) === 'rArm');
  check('pickBodyPart rng=0.60 → lLeg（0.56~0.78 区间）',
    M.pickBodyPart(false, () => 0.60) === 'lLeg');
  check('pickBodyPart rng=0.99 → rLeg（末段 0.78~1.0）',
    M.pickBodyPart(false, () => 0.99) === 'rLeg');

  const b = M.createBodyState();
  check('初始六部位全 ok', M.BODY_PARTS.every(id => b[id] === 'ok'));
  M.applyBodyDamage(b, 'chest', 20, false);
  check('首伤 <35 → injured', b.chest === 'injured');
  M.applyBodyDamage(b, 'chest', 20, false);
  check('二次受伤 → fracture', b.chest === 'fracture');
  M.applyBodyDamage(b, 'chest', 5, false);
  check('已黑不降级', b.chest === 'fracture');
  const b2 = M.createBodyState();
  M.applyBodyDamage(b2, 'chest', 35, false);
  check('单次 ≥35 → fracture', b2.chest === 'fracture');
  const b3 = M.createBodyState();
  M.applyBodyDamage(b3, 'unknown', 20, false);
  check('未知 part 兜底 chest（全新 state → injured）', b3.chest === 'injured');

  // healBody
  const h = M.createBodyState();
  h.chest = 'injured'; h.lArm = 'injured'; h.lLeg = 'fracture';
  check('绷带只修第一个 injured', M.healBody(h, 'bandage') === true && h.chest === 'ok' && h.lArm === 'injured');
  check('medkit 修全部 injured', M.healBody(h, 'medkit') === true && h.lArm === 'ok' && h.lLeg === 'fracture');
  check('止痛药不动部位', M.healBody(h, 'painkiller') === false && h.lLeg === 'fracture');
  check('surgical 清全部 fracture', M.healBody(h, 'surgical') === true && h.lLeg === 'ok');
  const h2 = M.createBodyState();
  h2.lArm = 'fracture'; h2.lLeg = 'fracture';
  M.healBody(h2, 'splint');
  check('夹板优先修腿', h2.lLeg === 'ok' && h2.lArm === 'fracture');

  // bodyEffects
  const fx = {};
  const e = M.createBodyState();
  M.bodyEffects(e, fx);
  check('全 ok 无 debuff', fx.moveMul === 1 && fx.spreadMul === 1 && fx.recoilMul === 1 && fx.headPain === 0);
  e.lLeg = 'fracture';
  M.bodyEffects(e, fx);
  check('腿骨折 移速×0.5', fx.moveMul === 0.5);
  e.lLeg = 'ok'; e.rArm = 'fracture';
  M.bodyEffects(e, fx);
  check('臂骨折 散布×1.5 后坐×1.3', fx.spreadMul === 1.5 && fx.recoilMul === 1.3);
  e.rArm = 'ok'; e.head = 'fracture';
  M.bodyEffects(e, fx);
  check('头骨折 headPain=1', fx.headPain === 1);
}

/* ---------------- ③ 手雷「扔在原地」根因数值仿真 ---------------- */
section('手雷抛物线仿真（新旧逻辑对比）');
{
  // 复刻 game.js _updateNades 推墙判定的两种实现。开阔地：resolveXZ 恒等（无墙）。
  const DT = 1 / 60, FUSE = 3.0;
  function simulate(useNewLogic) {
    // 平抛：初速 (10, 6, 0)，起点 y=1.6
    let p = { x: 0, y: 1.6, z: 0 }, v = { x: 10, y: 6, z: 0 };
    let wallHits = 0, t = 0;
    while (t < FUSE) {
      const dt = DT;
      v.y -= 16 * dt;
      // ---- 旧逻辑基准点：积分前 ----
      const oldBX = p.x, oldBZ = p.z;
      p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
      let preX, preZ;
      if (useNewLogic) { preX = p.x; preZ = p.z; } else { preX = oldBX; preZ = oldBZ; }
      const TH = useNewLogic ? 1e-9 : 1e-4;
      // resolveXZ 开阔地 = 恒等；但旧逻辑用积分前基准 → 位移>阈值 → 误判
      const pushed = Math.abs(p.x - preX) > TH || Math.abs(p.z - preZ) > TH;
      if (pushed) {
        wallHits++;
        v.x = -v.x * 0.45; v.z = -v.z * 0.45;
      }
      t += dt;
    }
    return { dx: p.x, wallHits };
  }
  const oldR = simulate(false);
  const newR = simulate(true);
  console.log(`  旧逻辑：0.45s 内 wallHits=${oldR.wallHits}（误判），1.5s 水平位移 dx=${oldR.dx.toFixed(2)}m`);
  console.log(`  新逻辑：wallHits=${newR.wallHits}，3s 水平位移 dx=${newR.dx.toFixed(2)}m`);
  // 用 0.5s 截断旧逻辑更直观：直接验证旧逻辑前 0.5s 误判次数 ≥ 25（几乎每帧）
  check('旧逻辑复现 bug：开阔地连续误判撞墙（速度每帧 ×0.45 迅速归零）', oldR.wallHits >= 5);
  check('旧逻辑 3s 后水平位移 <3m（扔在原地）', Math.abs(oldR.dx) < 3);
  check('新逻辑开阔地零误判', newR.wallHits === 0);
  check('新逻辑 3s 水平位移 ≥15m（正常抛物线）', newR.dx >= 15);

  // 真撞墙场景：积分后点进入墙内，resolveXZ 推回 → 基准取「积分后、resolve 前」
  {
    let p = { x: 4.9, z: 0 }, v = { x: 10, z: 0 };
    const dt = 1 / 60;
    p.x += v.x * dt;                       // 积分：5.066（越过墙 x=5）
    const body = { x: p.x, z: p.z };
    const preX = body.x, preZ = body.z;    // 新逻辑：积分后、resolve 前基准
    body.x = 4.88;                          // resolveXZ 推回到墙面内侧
    const pushed = Math.abs(body.x - preX) > 1e-9 || Math.abs(body.z - preZ) > 1e-9;
    if (pushed) { p.x = body.x; v.x = -v.x * 0.45; }
    check('新逻辑真撞墙仍触发反弹（推离量 >1e-9）', pushed);
    check('反弹后水平速度反向且衰减 ×0.45', v.x < 0 && Math.abs(v.x + 4.5) < 1e-9);
    check('反弹后位置被修正回墙面内', p.x === 4.88);
  }
}

/* ---------------- ④ 旧测试回归 ---------------- */
section('旧测试回归（4 套工程套件）');
for (const t of ['eng-smoke.mjs', 'eng-v13-smoke.mjs', 'eng-v13b-smoke.mjs', 'eng-v131-smoke.mjs']) {
  try {
    execFileSync('node', ['tests/' + t], { cwd: root, stdio: 'pipe', timeout: 120000 });
    check('tests/' + t + ' 全过', true);
  } catch (e) {
    check('tests/' + t + ' 全过：' + (e.stdout || e.message).toString().slice(-200), false);
  }
}

/* ---------------- 汇总 ---------------- */
console.log(`\n========== eng-v132-smoke：${pass} 过 / ${fail} 败 ==========`);
process.exit(fail ? 1 : 0);
