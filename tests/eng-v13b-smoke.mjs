/* ================================================================
 * 工程 v1.3.0 批次 3（D1~D10）冒烟测试（程基岩 / engineering-lead）
 * 运行：cd /workspace/game && node tests/eng-v13b-smoke.mjs
 *
 * 断言覆盖：
 *   1) D1 连杀 5 档实质伤害 / AI / 超时清理 / 室内无效 / 友伤关闭（虚拟时钟 + hooks）
 *   2) D2 60Hz 固定步长弹道积分与穿透 / 四枪后坐权威数值 / 蹲趴开镜修正 / 服务端可校验
 *   3) D3 结算 stats 字段完整（提取 server.js buildMatchStats 真实执行）+ matchEnd 协议
 *   4) D5 翻越 cf:mantle 只派一次事件、detail 引用复用、80ms 去重（提取 game.js 方法真实执行）
 *   5) D4 骨折 -50% 移速系数（movementMultiplier + stepPlayer 动态对比）
 *   6) D9 训练场可进入可退出、静止/移动靶、切枪/切瞄具、命中统计、零分配 out 复用
 *   7) 全局 emoji = 0（含 README.md 与全部 src / 测试 / 文档）
 *   8) D10 零每帧分配审计：300 帧纯逻辑 + 主循环恒定热路径静态审计 + 构造期预分配
 *   9) D1~D10 接线完整性静态审计（协议 / 方法 / 预设 / 回退）
 *
 * 说明：package.json 为 commonjs 且不可改；纯逻辑模块用 esbuild 临时打包为 .mjs 加载
 * （external: ['three']）；game.js / server.js / main.js 只读源码做静态审计与函数/方法提取执行，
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
const dispatched = [];
globalThis.document = {
  createElement: () => ({ ...canvasStub }),
  getElementById: () => null,
  addEventListener: noop,
  dispatchEvent: (e) => { dispatched.push(e); return true; },
  exitPointerLock: noop,
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
globalThis.window = globalThis;

const esbuild = (await import('esbuild')).default;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
async function loadSrc(rel) {
  const tmp = path.join(root, 'tests', `.tmp-v13b-${path.basename(rel)}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(root, rel)], bundle: true, format: 'esm',
    external: ['three'], outfile: tmp, logLevel: 'silent',
  });
  try { return await import(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}
const readSrc = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// 花括号配平提取：从 startIdx 起第一个 { 到配对 }（含签名与整体）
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

const BALL = await loadSrc('src/ballistics.js');
const STK = await loadSrc('src/streaks.js');
const MED = await loadSrc('src/medics.js');
const TRAIN = await loadSrc('src/training.js');
const PHYS = await loadSrc('src/physics.js');

const serverSrc = readSrc('server.js');
const gameSrc = readSrc('src/game.js');
const mainSrc = readSrc('src/main.js');
const netSrc = readSrc('src/net.js');
const mapSrc = readSrc('src/map.js');
const physicsSrc = readSrc('src/physics.js');

// ---------------- 断言框架 ----------------
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + ' :: ' + e.message); throw e; }
}
function section(t) { console.log('\n==== ' + t + ' ===='); }
function ok(name) { passed++; console.log('  PASS ' + name); }

try {

  // ================================================================
  // 1) D1 连杀 5 档实质效果（虚拟时钟 + hooks 注入，真实执行 StreakEngine）
  // ================================================================
  section('1. D1 连杀 5 档实质伤害 / AI / 超时清理 / 室内无效 / 友伤关闭');
  {
    function mkEngine(opts = {}) {
      let t = 1000;
      const msgs = [], damages = [], pickups = [];
      const list = [
        { id: 'e1', x: 2, y: 0, z: 0, team: 'GR' },   // 敌方（近）
        { id: 'e2', x: 1, y: 0, z: 1, team: 'GR' },   // 敌方（近）
        { id: 'f1', x: 0, y: 0, z: 0, team: 'BL' },   // 友方（与 owner 同队）
      ];
      const owner = { id: 'owner', team: 'BL', x: 0, y: 0, z: 0 };
      const eng = STK.createStreakEngine({
        now: () => t,
        rng: opts.rng || (() => 0.5),
        broadcast: (m) => msgs.push(m),
        damage: (pid, amount, attackerId, weapon) => {
          const p = list.find(x => x.id === pid);
          if (!p || p.team === owner.team) return false; // 友伤关闭（宿主双保险）
          damages.push({ pid, amount, attackerId, weapon });
          return true;
        },
        enemies: (ownerId, team, x, z, radius) => opts.noEnemies ? [] :
          list.filter(p => p.team !== team && Math.hypot(p.x - x, p.z - z) <= radius + 2),
        player: (id) => list.find(x => x.id === id) || null,
        isIndoor: opts.indoor || (() => false),
        pickup: (ownerId, loot) => { pickups.push(loot); return true; },
      });
      return {
        eng, msgs, damages, pickups, owner,
        advance(ms, step = 100) {
          let left = ms;
          while (left > 0) { const s = Math.min(step, left); t += s; eng.tick(s); left -= s; }
        },
      };
    }

    check('5 档数据表完整（3 UAV / 5 小飞机 90·3m / 6 空投 / 7 空袭 3×120 / 10 直升机 40s）', () => {
      assert.deepStrictEqual(STK.TIERS, [3, 5, 6, 7, 10]);
      for (const t of STK.TIERS) assert(STK.STREAKS[t], 'tier ' + t);
      assert.strictEqual(STK.STREAKS[3].duration, 12);
      assert.strictEqual(STK.STREAKS[5].damage, 90);
      assert.strictEqual(STK.STREAKS[5].radius, 3);
      assert.strictEqual(STK.STREAKS[7].damage, 120);
      assert.strictEqual(STK.STREAKS[7].bombs, 3);
      assert.strictEqual(STK.STREAKS[10].duration, 40);
      assert.deepStrictEqual(STK.AIRDROP_LOOT, ['medkit', 'grenade', 'armor']);
    });

    check('3 杀 UAV：12s 雷达广播 + 超时关闭 + 实体清理', () => {
      const E = mkEngine();
      E.eng.spawn(3, E.owner, 0, 0);
      assert.strictEqual(E.eng.activeCount(), 1);
      assert(E.msgs.some(m => m.t === 'uav' && m.on === 1));
      E.advance(12500);
      assert(E.msgs.some(m => m.t === 'uav' && m.on === 0));
      assert(E.msgs.some(m => m.t === 'streakClear'));
      assert.strictEqual(E.eng.activeCount(), 0);
      assert(E.eng.stats.cleaned >= 1);
    });

    check('5 杀炸弹小飞机：自动寻敌撞击 90 伤害 / 3m + streakBoom', () => {
      const E = mkEngine();
      E.eng.spawn(5, E.owner, 0, 0);
      assert(E.msgs.some(m => m.t === 'streakEntity' && m.kind === 'bomber'));
      E.advance(3000);
      assert(E.damages.some(d => d.amount === 90 && d.weapon === 'bomber'));
      assert(E.msgs.some(m => m.t === 'streakBoom' && m.kind === 'bomber'));
      assert(E.eng.stats.hits >= 1);
      assert(E.eng.stats.damageDealt >= 90);
      assert.strictEqual(E.eng.activeCount(), 0);
    });

    check('5 杀小飞机：无目标时 9s 超时清理（未命中也回收）', () => {
      const E = mkEngine({ noEnemies: true });
      E.eng.spawn(5, E.owner, 0, 0);
      E.advance(9500);
      assert.strictEqual(E.eng.activeCount(), 0);
      assert(E.eng.stats.cleaned >= 1);
    });

    check('6 杀空投补给：落地碰撞 + 拾取同步（medkit/grenade/armor）+ 26s 清理', () => {
      const E = mkEngine({ rng: () => 0 });
      E.eng.spawn(6, E.owner, 0, 0);
      E.advance(2700);
      assert.strictEqual(E.pickups.length, 1);
      assert(STK.AIRDROP_LOOT.includes(E.pickups[0]));
      assert(E.msgs.some(m => m.t === 'streakPickup'));
      assert.strictEqual(E.eng.stats.pickups, 1);
      E.advance(24000);
      assert.strictEqual(E.eng.activeCount(), 0);
    });

    check('7 杀精准空袭：红圈标记 + 3s 延迟 + 3 枚 × 120 伤害 + 标记清理', () => {
      const E = mkEngine();
      E.eng.spawn(7, E.owner, 0, 0);
      const mark = E.msgs.find(m => m.t === 'streakMark');
      assert(mark && mark.valid !== false && mark.r === 3);
      E.advance(5000);
      assert.strictEqual(E.msgs.filter(m => m.t === 'streakBoom' && m.kind === 'airstrike').length, 3);
      assert(E.damages.filter(d => d.amount === 120 && d.weapon === 'airstrike').length >= 3);
      assert(E.msgs.some(m => m.t === 'streakMarkClear'));
      assert.strictEqual(E.eng.activeCount(), 0);
    });

    check('10 杀攻击直升机：40s 服务器权威 AI 目标选择 + 机枪扫射 + 超时清理', () => {
      const E = mkEngine();
      E.eng.spawn(10, E.owner, 0, 0);
      assert(E.msgs.some(m => m.t === 'streakEntity' && m.kind === 'heli' && m.valid !== false));
      E.advance(40500);
      assert(E.msgs.filter(m => m.t === 'streakHeliFire').length > 0);
      assert(E.damages.some(d => d.amount === 30 && d.weapon === 'heli'));
      assert(E.eng.stats.damageDealt >= 30);
      assert.strictEqual(E.eng.activeCount(), 0);
    });

    check('室内无效：空袭 / 直升机不产生任何伤害并清理标记', () => {
      const E = mkEngine({ indoor: () => true });
      E.eng.spawn(7, E.owner, 0, 0);
      assert.strictEqual(E.msgs.find(m => m.t === 'streakMark').valid, false);
      E.eng.spawn(10, E.owner, 0, 0);
      E.advance(41000);
      assert.strictEqual(E.damages.length, 0);
      assert.strictEqual(E.eng.activeCount(), 0);
    });

    check('友伤关闭：同队玩家 f1 从不受任何连杀实体伤害', () => {
      const E = mkEngine();
      for (const tier of [5, 7, 10]) E.eng.spawn(tier, E.owner, 0, 0);
      E.advance(41000);
      assert(E.damages.length > 0, '应有对敌伤害');
      assert(E.damages.every(d => d.pid !== 'f1'));
      assert.strictEqual(E.eng.activeCount(), 0);
    });

    check('死亡/新局清理：clearOwner / reset 清空实体并累计 cleaned', () => {
      const E = mkEngine({ noEnemies: true });
      E.eng.spawn(3, E.owner, 0, 0);
      E.eng.spawn(6, E.owner, 0, 0);
      assert.strictEqual(E.eng.activeCount(), 2);
      E.eng.clearOwner(E.owner.id);
      assert.strictEqual(E.eng.activeCount(), 0);
      E.eng.spawn(3, E.owner, 0, 0);
      E.eng.reset();
      assert.strictEqual(E.eng.activeCount(), 0);
      assert(E.eng.stats.cleaned >= 3);
    });

    check('server.js 已把 StreakEngine 接入房间权威循环（自动生成/伤害/拾取/清理）', () => {
      for (const k of ['createStreakEngine', 'makeStreakHooks', 'fireStreak', 'checkStreak',
        'streakFire', 'streakSupply', 'streaks.tick', 'streaks.reset', 'noStreak'])
        assert(serverSrc.includes(k), 'server.js 缺少 ' + k);
    });
  }

  // ================================================================
  // 2) D2 60Hz 弹道积分与穿透 / 后坐权威数值
  // ================================================================
  section('2. D2 60Hz 固定步长弹道积分与穿透 / 四枪后坐权威数值');
  {
    check('FIXED_DT = 1/60，stepFixed 60 帧推进 60 个固定步且 acc 归零', () => {
      assert(Math.abs(BALL.FIXED_DT - 1 / 60) < 1e-12);
      let n = 0, acc = 0;
      for (let f = 0; f < 60; f++) acc = BALL.stepFixed(acc, 1 / 60, () => n++, BALL.FIXED_DT);
      assert.strictEqual(n, 60);
      assert(Math.abs(acc) < 1e-9);
    });

    check('integrateFixed 60 步：z≈800m（初速 800）、y 明显下坠（重力 9.8）', () => {
      const p = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 800 };
      BALL.integrateFixed(p, 60, BALL.FIXED_DT);
      assert(p.z > 780 && p.z < 820, 'z=' + p.z);
      assert(p.y < -1, 'y 应下坠，实际 ' + p.y);
      assert(p.vy < 0);
    });

    check('飞行时间 / 提前量 / 下坠随距离增长', () => {
      assert(Math.abs(BALL.timeOfFlight(800, 800) - 1) < 1e-9);
      assert(Math.abs(BALL.tracerDelay(400, 800) - 0.5) < 1e-9);
      const lead = BALL.leadTarget(800, 800, 5, -3);
      assert(Math.abs(lead.x - 5) < 1e-9 && Math.abs(lead.z + 3) < 1e-9);
      assert(BALL.dropAt(100, 800) > BALL.dropAt(50, 800));
      assert(BALL.dropDirY(100, 800) < 0);
    });

    check('材质穿透：木板/薄铁皮/甲板 ×0.6，集装箱/混凝土 ×0，空气 ×1', () => {
      assert.strictEqual(BALL.penetrationFactor('wood'), 0.6);
      assert.strictEqual(BALL.penetrationFactor('thinSteel'), 0.6);
      assert.strictEqual(BALL.penetrationFactor('deck'), 0.6);
      assert.strictEqual(BALL.penetrationFactor('container'), 0);
      assert.strictEqual(BALL.penetrationFactor('concrete'), 0);
      assert.strictEqual(BALL.penetrationFactor('air'), 1);
      assert.strictEqual(BALL.damageAfterPenetration(100, 'wood'), 60);
      assert.strictEqual(BALL.damageAfterPenetration(100, 'container'), 0);
      assert.strictEqual(BALL.isPenetrable('wood'), true);
      assert.strictEqual(BALL.isPenetrable('container'), false);
    });

    check('map.js collider.material + physics.js materialAt 提供命中材质', () => {
      assert(mapSrc.includes('material: materialOf(mat)'));
      assert(mapSrc.includes("material: 'deck'"));
      assert(mapSrc.includes("material: 'thinSteel'"));
      const pw = new PHYS.PhysicsWorld([{ x: 0, z: 0, y0: 0, y1: 3, hw: 1, hd: 1, yaw: 0, material: 'wood' }]);
      assert.strictEqual(pw.materialAt(0, 1, 0), 'wood');
      assert.strictEqual(pw.materialAt(9, 1, 9), 'air');
      assert.strictEqual(BALL.penetrationFactor(pw.materialAt(0, 1, 0)), 0.6);
    });

    check('四枪后坐权威数值：AWM 单发最大 / AK 上跳右偏 / M4 平稳', () => {
      assert(BALL.RECOIL.awm.v > BALL.RECOIL.ak47.v);
      assert(BALL.RECOIL.ak47.v > BALL.RECOIL.m4a1.v);
      assert(BALL.RECOIL.m4a1.v > BALL.RECOIL.mp5.v);
      const ak = BALL.recoilStep('ak47', 0, { rng: () => 0.5 });
      const m4 = BALL.recoilStep('m4a1', 0, { rng: () => 0.5 });
      assert(ak.h > m4.h, 'AK 右偏应强于 M4');
      assert.strictEqual(BALL.RECOIL.ak47.label, '上跳右偏');
    });

    check('连发累积：前 5 发可控，第 6 发起增幅失控，停火 0.3s 回复', () => {
      const base = BALL.RECOIL.ak47.v;
      const r0 = BALL.recoilStep('ak47', 0, { rng: () => 0.5 });
      const r5 = BALL.recoilStep('ak47', 5, { rng: () => 0.5 });
      assert.strictEqual(r0.controllable, true);
      assert.strictEqual(r5.controllable, false);
      assert(r5.v > r0.v, '连发后坐应增大');
      const st = BALL.createRecoilState();
      BALL.nextRecoilIndex(st); BALL.nextRecoilIndex(st);
      assert.strictEqual(st.shotIndex, 2);
      BALL.tickRecoilState(st, 0.31);
      assert.strictEqual(st.shotIndex, 0);
    });

    check('蹲/趴降 25%、开镜降 15%、叠加生效，幅度克制（AWM 也不飞天）', () => {
      const base = BALL.RECOIL.ak47.v;
      const rnd = { rng: () => 0.5 };
      assert(Math.abs(BALL.recoilStep('ak47', 0, rnd).v - base) < 1e-9);
      assert(Math.abs(BALL.recoilStep('ak47', 0, { ...rnd, crouch: true }).v - base * 0.75) < 1e-9);
      assert(Math.abs(BALL.recoilStep('ak47', 0, { ...rnd, prone: true }).v - base * 0.75) < 1e-9);
      assert(Math.abs(BALL.recoilStep('ak47', 0, { ...rnd, ads: true }).v - base * 0.85) < 1e-9);
      assert(Math.abs(BALL.recoilStep('ak47', 0, { ...rnd, crouch: true, ads: true }).v - base * 0.75 * 0.85) < 1e-9);
      assert(BALL.RECOIL.awm.v < 0.1, '单发上跳须克制');
    });

    check('服务端 validateShot 可校验后坐伪造，超上限命中 recoil', () => {
      assert.strictEqual(BALL.validateShot({ wid: 'ak47', recoil: { v: 0.01, h: 0.002 } }).ok, true);
      assert(BALL.validateShot({ wid: 'ak47', recoil: { v: 999, h: 999 } }).reasons.includes('recoil'));
      assert(serverSrc.includes('validateShot'));
      assert(serverSrc.includes('m.pen'), 'hit 应校验材质穿透');
    });

    check('零分配：integrateProjectile / recoilStep / leadTarget 复用 out', () => {
      const p = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 10 };
      const out = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
      assert.strictEqual(BALL.integrateProjectile(p, 1 / 60, out), out);
      const ro = { v: 0, h: 0, recoverIn: 0, controllable: true };
      assert.strictEqual(BALL.recoilStep('ak47', 0, { rng: () => 0.5 }, ro), ro);
      const lo = { x: 0, z: 0 };
      assert.strictEqual(BALL.leadTarget(100, 800, 1, 1, lo), lo);
    });
  }

  // ================================================================
  // 3) D3 结算 stats 字段完整（提取 server.js buildMatchStats 真实执行）
  // ================================================================
  section('3. D3 结算 stats 字段完整 / matchEnd 协议');
  {
    check('buildMatchStats 真实执行：字段完整 + accuracy/爆头率/MVP 正确', () => {
      const i = /function buildMatchStats\s*\(/.exec(serverSrc).index;
      const fnSrc = extractBlock(serverSrc, i);
      const build = new Function('KILL_TARGET', fnSrc + '\nreturn buildMatchStats;')(50);
      const players = new Map([
        ['p1', { id: 'p1', name: 'A', team: 'BL', kills: 10, deaths: 2, headshots: 3, damage: 1200, shots: 100, hits: 40, bestStreak: 5, streakActivations: 2 }],
        ['p2', { id: 'p2', name: 'B', team: 'GR', kills: 4, deaths: 8, headshots: 1, damage: 600, shots: 80, hits: 20, bestStreak: 2, streakActivations: 0 }],
      ]);
      const room = { players, meta: { round: { startedAt: Date.now() - 60000 } } };
      const s = build(room, 'BL');
      for (const k of ['players', 'mvp', 'winTeam', 'duration', 'target']) assert(k in s, 'stats 缺 ' + k);
      assert.strictEqual(s.winTeam, 'BL');
      assert.strictEqual(s.target, 50);
      assert(s.duration >= 0);
      assert(Array.isArray(s.players) && s.players.length === 2);
      assert(s.mvp && s.mvp.name === 'A');
      const a = s.players.find(p => p.id === 'p1');
      for (const k of ['id', 'name', 'team', 'kills', 'deaths', 'headshots', 'damage', 'shots', 'hits',
        'accuracy', 'headshotRate', 'streakBest', 'streakActivations'])
        assert(k in a, 'player 缺 ' + k);
      assert.strictEqual(a.accuracy, 0.4);
      assert.strictEqual(a.headshotRate, 0.3);
      assert.strictEqual(a.damage, 1200);
    });

    check('server.js：matchEnd 下发 stats/target，welcome 与 newRound 下发 roundEndsAt/target', () => {
      assert(/t: 'matchEnd'[\s\S]{0,160}stats/.test(serverSrc));
      assert(/t: 'matchEnd'[\s\S]{0,200}target: KILL_TARGET/.test(serverSrc));
      assert(/roundEndsAt: room\.meta\.round\.startedAt \+ ROUND_MS/.test(serverSrc));
      assert(/t: 'newRound'[\s\S]{0,160}target: KILL_TARGET/.test(serverSrc));
      assert(serverSrc.includes("case 'rematch'"), '再来一局需服务端处理');
      assert(serverSrc.includes('function startNewRound'));
    });

    check('累计战绩：shot/hit 上报累计 kills/deaths/headshots/damage/shots/hits', () => {
      for (const k of ['p.shots = (p.shots || 0) + 1', 'p.hits = (p.hits || 0) + 1',
        'p.damage = (p.damage || 0) + dmg', 'p.headshots = (p.headshots || 0) + 1',
        'attacker.kills++', 'target.deaths++'])
        assert(serverSrc.includes(k), 'server.js 缺少累计 ' + k);
    });

    check('game.js / main.js：setMatchStats / setMVP / setMatchClock / 时钟透传 / 结算回调', () => {
      assert(gameSrc.includes('hud.setMatchStats'));
      assert(gameSrc.includes('hud.setMVP'));
      assert(gameSrc.includes('hud.setMatchClock'));
      assert(gameSrc.includes('this.roundEndsAt = settings.roundEndsAt'));
      assert(gameSrc.includes('this.matchTarget = settings.target'));
      assert(mainSrc.includes('roundEndsAt: welcome.roundEndsAt'));
      assert(mainSrc.includes('target: welcome.target'));
      assert(mainSrc.includes('game.onMatchAction ='));
      assert(gameSrc.includes("a === 'rematch'"));
      assert(gameSrc.includes('_bindMatchButtons'));
    });
  }

  // ================================================================
  // 4) D5 翻越 cf:mantle 只派一次（提取 game.js 方法真实执行）
  // ================================================================
  section('4. D5 翻越 cf:mantle 只派一次 / detail 引用复用 / 80ms 去重');
  {
    check('_dispatchMantle 真实执行：80ms 内仅派一次，超时再派，detail 始终同一引用', () => {
      const methodSrc = extractMethod(gameSrc, '_dispatchMantle');
      assert(methodSrc, '需能提取 _dispatchMantle');
      const holder = new Function('return ({ ' + methodSrc + ' });')();
      const detail = { t: 0.55 };
      const mock = { _mantleAt: -1e9, _mantleDetail: detail };
      const realPerf = globalThis.performance;
      let fake = 1000;
      globalThis.performance = { now: () => fake };
      try {
        const before = dispatched.length;
        holder._dispatchMantle.call(mock);
        holder._dispatchMantle.call(mock); // 80ms 内重复
        assert.strictEqual(dispatched.length - before, 1, '80ms 内应只派一次');
        assert.strictEqual(dispatched[before].type, 'cf:mantle');
        assert.strictEqual(dispatched[before].detail, detail, 'detail 必须是同一对象引用');
        assert.strictEqual(detail.t, 0.55);
        fake += 100;
        holder._dispatchMantle.call(mock);
        assert.strictEqual(dispatched.length - before, 2, '超过 80ms 应允许再派');
        assert.strictEqual(dispatched[before + 1].detail, detail, '复用同一 detail 引用');
      } finally {
        globalThis.performance = realPerf;
      }
    });

    check('翻越触发点唯一 + 二选一不重复派发', () => {
      assert(gameSrc.includes('this._dispatchMantle()'), '翻越时应调用 _dispatchMantle');
      const count = (gameSrc.match(/new CustomEvent\('cf:mantle'/g) || []).length;
      assert.strictEqual(count, 1, 'game.js 应只有一处派发 cf:mantle，实际 ' + count);
      const m = extractMethod(gameSrc, '_dispatchMantle');
      assert(m.includes('t - this._mantleAt < 80'));
      assert(m.includes('this._mantleDetail'));
    });
  }

  // ================================================================
  // 5) D4 骨折 -50% 移速
  // ================================================================
  section('5. D4 骨折 -50% 移速系数（movementMultiplier + stepPlayer）');
  {
    check('movementMultiplier：骨折 0.5 / 正常 1 / 骨折禁跳', () => {
      assert.strictEqual(MED.movementMultiplier({ fracture: true }), 0.5);
      assert.strictEqual(MED.movementMultiplier({ fracture: false }), 1);
      assert.strictEqual(MED.canJump({ fracture: true }), false);
      assert.strictEqual(MED.STATUS.FRACTURE_MOVE, 0.5);
    });

    check('stepPlayer(speedMul=0.5) 速度与位移约为正常的 50%', () => {
      const mkBody = () => ({
        x: 0, y: 0.001, z: 0, vx: 0, vy: 0, vz: 0,
        crouch: false, grounded: true, height: 1.7, radius: 0.35,
        world: { resolveXZ() { }, groundAt() { return 0; } },
      });
      const b1 = mkBody(), b2 = mkBody();
      PHYS.stepPlayer(b1, 1, 0, 1 / 60, {});
      PHYS.stepPlayer(b2, 1, 0, 1 / 60, { speedMul: MED.movementMultiplier({ fracture: true }) });
      assert(b1.vx > 0 && b2.vx > 0);
      assert(Math.abs(b2.vx / b1.vx - 0.5) < 0.02, '速度比 ' + (b2.vx / b1.vx));
      assert(Math.abs(b2.x / b1.x - 0.5) < 0.05, '位移比 ' + (b2.x / b1.x));
    });

    check('game.js 把 movementMultiplier 接入 stepPlayer（v1.3.2 起 _moveMul() 聚合：全局骨折+部位骨折+疼痛）', () => {
      // v1.3.2 重构：接线改为 speedMul: this._moveMul()，聚合内部仍调用 movementMultiplier
      assert(gameSrc.includes('speedMul: this._moveMul()'));
      assert(gameSrc.includes('_moveMul()') && gameSrc.includes('movementMultiplier(this.health)'),
        '_moveMul 聚合函数必须仍以 movementMultiplier 为基础项');
      assert(physicsSrc.includes('const speed = ') && physicsSrc.includes('* speedMul'),
        'physics.js stepPlayer 应支持 opts.speedMul');
    });
  }

  // ================================================================
  // 6) D9 训练场可进入可退出 / 武器库数据
  // ================================================================
  section('6. D9 训练场可进入可退出 / 切枪切瞄具 / 命中统计 / 武器库数据');
  {
    check('训练场进入/退出状态机 + 静止靶 4 档 + 移动靶', () => {
      const st = TRAIN.createTrainingState({ rng: () => 0.5 });
      assert.strictEqual(st.active, false);
      TRAIN.enterTraining(st);
      assert.strictEqual(st.active, true);
      assert.strictEqual(st.targets.length, 6);
      assert.strictEqual(st.targets.filter(t => !t.moving).length, 4);
      assert.strictEqual(st.targets.filter(t => t.moving).length, 2);
      assert.deepStrictEqual(TRAIN.RANGE_MARKS, [10, 25, 50, 100]);
      TRAIN.exitTraining(st);
      assert.strictEqual(st.active, false);
      assert.strictEqual(st.targets.length, 0);
    });

    check('切四把枪 / 切瞄具（非法值拒绝）', () => {
      const st = TRAIN.createTrainingState(); TRAIN.enterTraining(st);
      assert.strictEqual(TRAIN.switchWeapon(st, 'awm'), true);
      assert.strictEqual(st.weapon, 'awm');
      assert.strictEqual(TRAIN.switchWeapon(st, 'knife'), false);
      assert.strictEqual(TRAIN.switchOptic(st, 'acog'), true);
      assert.strictEqual(st.optic, 'acog');
      assert.strictEqual(TRAIN.switchOptic(st, 'nope'), false);
    });

    check('fireTraining / getTrainingStats 复用 out（零分配）且统计正确', () => {
      const st = TRAIN.createTrainingState({ rng: () => 0.5 }); TRAIN.enterTraining(st);
      const shotOut = {}, statOut = {};
      const t0 = st.targets[0];
      assert.strictEqual(TRAIN.fireTraining(st, t0.x, t0.y, shotOut), shotOut);
      assert.strictEqual(shotOut.hit, true, '无散布瞄准靶心应命中');
      assert.strictEqual(shotOut.dmg, TRAIN.GUN_SPECS[st.weapon].dmg);
      assert.strictEqual(TRAIN.getTrainingStats(st, statOut), statOut);
      assert.strictEqual(statOut.shots, 1);
      assert.strictEqual(statOut.hits, 1);
      assert.strictEqual(statOut.accuracy, 1);
      for (const k of ['headshots', 'damage', 'avgSpread', 'avgRecoil', 'weapon', 'optic'])
        assert(k in statOut, 'stats 缺 ' + k);
    });

    check('tickTraining 原地推进（移动靶往复 / 后坐回复 / 击倒靶重生）', () => {
      const st = TRAIN.createTrainingState({ rng: () => 0.5 }); TRAIN.enterTraining(st);
      const mv = st.targets.find(t => t.moving);
      const x0 = mv.x;
      for (let i = 0; i < 30; i++) TRAIN.tickTraining(st, 1 / 60);
      assert.notStrictEqual(mv.x, x0, '移动靶应位移');
      assert(st.elapsed > 0);
    });

    check('武器库：6 件（4 枪 + 刀 + 雷）+ 现实参数面板字段（22.1）', () => {
      assert.strictEqual(TRAIN.ARMORY_IDS.length, 6);
      assert.strictEqual(TRAIN.TRAINING_GUNS.length, 4);
      assert.strictEqual(Object.keys(TRAIN.GUN_SPECS).length, 6);
      const fields = TRAIN.specFields('ak47').map(f => f[0]).join('|');
      for (const k of ['CALIBER', 'RPM', 'WEIGHT', 'LENGTH', 'FEED'])
        assert(fields.includes(k), '参数面板缺 ' + k);
      assert(TRAIN.GUN_SPECS.awm.recoilLabel === '单发大幅');
    });

    check('main.js 动态注入训练场/武器库入口（.gbtn + icon，不改 template）', () => {
      for (const k of ['function openTraining(', 'function closeTraining(', 'function openArmory(',
        'function closeArmory(', 'buildArmoryEntries(card)', '训练场 / 靶场', "'武器库'"])
        assert(mainSrc.includes(k), 'main.js 缺少 ' + k);
      assert(mainSrc.includes('exitTraining(trainingState)'));
    });
  }

  // ================================================================
  // 7) 全局 emoji = 0（含 README）
  // ================================================================
  section('7. 全局 emoji = 0（含 README.md 与全部源码 / 测试 / 文档）');
  {
    const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
    const list = [
      ...fs.readdirSync(path.join(root, 'src')).filter(f => f.endsWith('.js')).map(f => 'src/' + f),
      'server.js', 'build.mjs', 'index.template.html', 'package.json', 'VERSION.md',
      ...fs.readdirSync(path.join(root, 'tests')).filter(f => f.endsWith('.mjs')).map(f => 'tests/' + f),
      ...fs.readdirSync(root).filter(f => /\.(md|txt)$/i.test(f)),
    ];
    const unique = [...new Set(list)];
    assert(unique.includes('README.md'), '扫描范围必须含 README.md');
    const hits = [];
    for (const f of unique) {
      const p = path.join(root, f);
      if (!fs.existsSync(p)) continue;
      const m = fs.readFileSync(p, 'utf8').match(EMOJI_RE);
      if (m && m.length) hits.push(f + ': ' + [...new Set(m)].join(''));
    }
    check(`交付范围 emoji = 0（扫描 ${unique.length} 个文件，含 README）`, () => {
      assert.strictEqual(hits.length, 0, hits.join(' | '));
    });
  }

  // ================================================================
  // 8) D10 零每帧分配审计（300 帧纯逻辑 + 主循环热路径静态审计）
  // ================================================================
  section('8. D10 零每帧分配审计（300 帧纯逻辑 / 主循环热路径 / 构造期预分配）');
  {
    check('300 帧纯逻辑：所有 out 对象复用（引用不变），stepFixed 累计 300 个固定步', () => {
      const proj = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 800 };
      const pOut = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
      const rOut = { v: 0, h: 0, recoverIn: 0, controllable: true };
      const hOut = { hp: 0, changed: false, pain: false, fracture: false, bleeding: false, healing: false };
      const healSess = MED.startHeal('bandage');
      const heOut = { progress: 0, done: false, interrupted: false, reason: undefined, item: undefined };
      const tState = TRAIN.createTrainingState({ rng: () => 0.5 }); TRAIN.enterTraining(tState);
      const shOut = {}, stOut = {};
      const health = MED.createHealthState(100);
      const recoil = BALL.createRecoilState();
      let fixedSteps = 0, acc = 0, gcPoints = 0;
      const same = (a, b) => { if (a !== b) gcPoints++; };
      for (let f = 0; f < 300; f++) {
        acc = BALL.stepFixed(acc, 1 / 60, (dt) => {
          BALL.integrateProjectile(proj, dt, pOut);
          same(pOut, pOut);
          proj.x = pOut.x; proj.y = pOut.y; proj.z = pOut.z;
          proj.vx = pOut.vx; proj.vy = pOut.vy; proj.vz = pOut.vz;
          fixedSteps++;
        }, BALL.FIXED_DT);
        BALL.tickRecoilState(recoil, 1 / 60);
        same(BALL.recoilStep('ak47', BALL.nextRecoilIndex(recoil), { rng: () => 0.5 }, rOut), rOut);
        same(MED.tickHealth(health, 1 / 60, {}, hOut), hOut);
        same(MED.tickHeal(healSess, 1 / 60, {}, heOut), heOut);
        TRAIN.tickTraining(tState, 1 / 60);
        same(TRAIN.fireTraining(tState, 320, 150, shOut), shOut);
        same(TRAIN.getTrainingStats(tState, stOut), stOut);
      }
      assert.strictEqual(fixedSteps, 300, '60Hz × 5s = 300 固定步');
      assert(Math.abs(acc) < 1e-9);
      assert.strictEqual(gcPoints, 0, '纯逻辑层不应产生新分配，实际 ' + gcPoints);
    });

    check('主循环恒定热路径静态审计：零 new THREE. / 数组 / 对象字面量 / concat / map / filter', () => {
      const AUDIT_RE = /new THREE\.|\.concat\(|= \[\]|= \{\s*\}|\.map\(|\.filter\(/;
      const HOT = ['loop', '_ballisticStep', '_queueTracer', '_updateCondition', '_updateSea', '_updateViewmodel'];
      const allocs = [];
      for (const name of HOT) {
        const src = extractMethod(gameSrc, name);
        assert(src, '需能提取 ' + name);
        const lines = src.split('\n').filter(l => AUDIT_RE.test(l));
        if (lines.length) allocs.push(name + ': ' + lines.length);
      }
      assert.strictEqual(allocs.length, 0, '热路径存在每帧分配 → ' + allocs.join(' | '));
    });

    check('构造期预分配向量/对象池/out/detail 齐全，移除每帧 getComputedStyle 死代码', () => {
      for (const f of ['_dirV', '_endV', '_muzzleV', '_tmpV', '_targets', '_flights',
        '_healthOut', '_healOut', '_recoilOut', '_cond', '_mantleDetail', '_medicOnDetail',
        '_netDetail', '_ballAcc', '_nadePreviewOpts'])
        assert(gameSrc.includes('this.' + f + ' ='), '构造期缺少预分配 ' + f);
      assert(!/getComputedStyle\s*\(/.test(gameSrc), '不应残留每帧 getComputedStyle 调用');
      const rs = extractMethod(gameSrc, '_raycastShot');
      assert(rs && !rs.includes('.concat('), '_raycastShot 应复用 _targets 而非 concat');
      assert(gameSrc.includes('stepFixed(this._ballAcc, dt, this._ballisticStep, FIXED_DT)'));
    });

    check('拟真/流畅预设真正生效 + 开镜第二相机 try/catch 回退保持', () => {
      assert(gameSrc.includes('applyPreset(preset)'));
      assert(gameSrc.includes('_applyPreset()'));
      assert(gameSrc.includes("fx.decal = () => { }"), '流畅档应关闭弹孔贴花');
      assert(gameSrc.includes('_spawnPart'), '流畅档应降粒子');
      assert(gameSrc.includes('this._vmScale'), '流畅档应简化镜片（第二相机分辨率）');
      assert(gameSrc.includes("this.preset = preset === 'smooth' ? 'smooth' : 'realistic'"));
      assert(mainSrc.includes('function buildPresetToggle'));
      assert(mainSrc.includes('buildPresetToggle(card)'));
      assert(mainSrc.includes('game.applyPreset(S.sensProfiles.preset)'));
      // 开镜第二相机 try/catch 回退
      assert(gameSrc.includes("} catch (e) { this._vmRT = null; }"));
      assert(gameSrc.includes('if (this._vmRT && aiming)'));
      assert(mainSrc.includes('function webglOK()'));
    });
  }

  // ================================================================
  // 9) D1~D10 接线完整性静态审计（协议 / HUD / 事件 / 网络 / 运维）
  // ================================================================
  section('9. D1~D10 接线完整性静态审计');
  {
    const need = (src, label, arr) => { for (const k of arr) assert(src.includes(k), label + ' 缺少 ' + k); };

    check('D1 HUD 表现接线：setUAV / showStreakBanner / streakEntity / streakMark / streakBoom', () => {
      need(gameSrc, 'game.js', ['hud.setUAV(', 'hud.showStreakBanner(', "'streakEntity'", "'streakMark'",
        "'streakBoom'", "'streakHeliFire'", "'streakPickup'", "'streakSupply'", 'effects.showAirstrikeMark',
        'effects.showAirdrop', 'effects.showHelicopter', 'effects.showBomber', 'effects.clearAirstrikeMarks']);
    });

    check('D2 弹道接线：60Hz / 飞行时间提前量 / 材质穿透 / shot 带 rc&tof', () => {
      need(gameSrc, 'game.js', ['stepFixed(', 'timeOfFlight(', 'leadX', 'physics.materialAt(',
        'penetrationFactor(', 'createRecoilState(', 'nextRecoilIndex(', 'recoilStep(', 'rc:', 'tof:']);
      need(serverSrc, 'server.js', ['validateShot(', 'm.rc', 'm.pen']);
    });

    check('D4 状态与轮盘：四态 / 治疗进度 / 数字键 5·6 / 触屏 medic / 低头事件', () => {
      need(gameSrc, 'game.js', ['hud.setCondition(', 'hud.setMedicProgress(', 'hud.showMedicWheel(',
        'hud.hideMedicWheel(', "'Digit5'", "'Digit6'", "'medic'", 'cf:medic', 'movementMultiplier(']);
    });

    check('D6 低抛与温雷：右键低抛 / 触屏上滑 / fuseSpark / hideNadePreview / explosionFlash', () => {
      need(gameSrc, 'game.js', ['_lowThrow', '_initTouchLowThrow', 'fuseSpark(', 'hideNadePreview()',
        'hud.explosionFlash(', "'grenade'"]);
    });

    check('D7 丢包 HUD：Net 统计 + pong 序号 + lossLevel + #lossTag 注入 + cf:net', () => {
      need(netSrc, 'net.js', ['PING_TIMEOUT', 'reportPong(', 'lossLevel', 'getLoss(', 's: seq']);
      need(serverSrc, 'server.js', ["t: 'pong'", 's: m.s']);
      need(gameSrc, 'game.js', ['_applyNetHud', 'lossTag', 'cf:net', 'this.net.reportPong']);
    });

    check('D8 异常日志持久化 / 导出：JSONL 落盘 + /admin/anomaly.log + 面板下载链接', () => {
      need(serverSrc, 'server.js', ['logs', 'persistAnomaly(', 'logAnomaly(',
        "app.get('/admin/anomaly.log'", 'Content-Disposition', 'anomalyStream']);
    });

    check('D3 结算按钮 / D10 时钟：matchEnd→setMatchStats→setMatchClock（每秒）', () => {
      need(gameSrc, 'game.js', ['_onMatchEnd', 'setMatchStats(', '_bindMatchButtons()',
        '_clockTimer', 'this.hud.setMatchClock(sec']);
    });
  }

} catch (e) {
  process.exitCode = 1;
  console.error('\nAUDIT FAIL:', e.stack || e.message);
}

console.log(`\n================================================\n结果: ${passed} 项断言通过${process.exitCode ? '，存在失败' : '，全部通过'}\n================================================`);
