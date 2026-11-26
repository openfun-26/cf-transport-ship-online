/* T4 独立质量门 · 真实 WS/HTTP 端到端黑盒 · v1.3.3「阶段 A 止血」
 * 独立复跑：node tests/qa-v133-protocol.mjs
 * 起真实 server 子进程（PORT 取 32xx 空闲端口，ADMIN_TOKEN 注入），用 ws 客户端与 http 请求黑盒验证；
 * 全程 try/finally + exit 兜底 kill，确保不遗留进程；不改任何产品代码；失败非零退出。
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'qa-v133-gate-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function ck(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function section(t) { console.log('\n--- ' + t + ' ---'); }

/* ---------------- server 子进程与日志采集 ---------------- */
let PORT = 0, srv = null, srvExit = null;
const srvLines = [];
let srvBuf = '';
function feed(d) {
  srvBuf += String(d);
  let i;
  while ((i = srvBuf.indexOf('\n')) >= 0) {
    const line = srvBuf.slice(0, i).replace(/\r$/, '');
    srvBuf = srvBuf.slice(i + 1);
    if (line.length) srvLines.push({ t: Date.now(), l: line });
  }
}
function markNow() { return srvLines.length; }
function anomaliesSince(mark) {
  return srvLines.slice(mark).filter((x) => /\[anomaly\]/.test(x.l)).map((x) => {
    const m = /\[anomaly\]\s+(\S+)/.exec(x.l);
    return m ? m[1] : '?';
  });
}
async function freePort32xx() {
  for (let p = 3210; p <= 3290; p++) {
    const ok = await new Promise((res) => {
      const s = net.createServer();
      s.once('error', () => res(false));
      s.listen(p, '127.0.0.1', () => s.close(() => res(true)));
    });
    if (ok) return p;
  }
  throw new Error('32xx 段无空闲端口');
}
async function startServer() {
  srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), ADMIN_TOKEN: TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', feed);
  srv.stderr.on('data', feed);
  srv.on('exit', (code, sig) => { srvExit = { code, sig }; });
  const dl = Date.now() + 12000;
  while (Date.now() < dl) {
    if (srvLines.some((x) => /\[CF-Online\] listening on/.test(x.l))) return;
    if (srvExit) throw new Error('server 提前退出: ' + JSON.stringify(srvExit));
    await sleep(50);
  }
  throw new Error('server 12s 未就绪: ' + srvLines.slice(-8).map((x) => x.l).join(' | '));
}
async function stopServer() {
  if (srv && !srvExit) {
    try { srv.kill('SIGTERM'); } catch (e) { }
    const dl = Date.now() + 3000;
    while (!srvExit && Date.now() < dl) await sleep(50);
    if (!srvExit) { try { srv.kill('SIGKILL'); } catch (e) { } }
  }
}
process.on('exit', () => { if (srv && !srvExit) { try { srv.kill('SIGKILL'); } catch (e) { } } });

/* ---------------- HTTP / WS 客户端封装 ---------------- */
function httpReq(opts) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method: 'GET', ...opts }, (res) => {
      const cs = [];
      res.on('data', (c) => cs.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(cs) }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('http timeout')));
    req.end();
  });
}
class C {
  constructor(label) { this.label = label; this.msgs = []; this.ws = null; }
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); });
    this.ws.on('message', (d) => {
      try { this.msgs.push(JSON.parse(String(d))); } catch (e) { this.msgs.push({ __raw: String(d) }); }
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  raw(s) { this.ws.send(s); }
  async awaitMsg(pred, timeout = 3000) {
    const dl = Date.now() + timeout;
    while (Date.now() < dl) { const m = this.msgs.find(pred); if (m) return m; await sleep(20); }
    return null;
  }
  get state() { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === 'state') return this.msgs[i]; return null; }
  hp(id) { const s = this.state; if (!s) return null; const r = s.ps.find((x) => x[0] === id); return r ? { hp: r[6], dead: r[7] } : null; }
  posOf(id) { const s = this.state; if (!s) return null; const r = s.ps.find((x) => x[0] === id); return r ? { x: r[1], z: r[3] } : null; }
  countFrom(idx, pred) { return this.msgs.slice(idx).filter(pred).length; }
  findFrom(idx, pred) { return this.msgs.slice(idx).find(pred); }
  close() { try { this.ws.close(); } catch (e) { } }
}
const posMsg = (p) => ({ t: 'pos', x: p[0], y: p[1], z: p[2], yaw: 0, pitch: 0, f: 0, w: 'ak47' });
const shot = (c, w) => c.send({ t: 'shot', o: [0, 1, 0], d: [0, 0, -1], w, seq: 1 });
const hit = (c, tg, dmg, w, hs) => c.send({ t: 'hit', tg, dmg, hs: hs ? 1 : 0, w, seq: 1 });
async function waitAlive(c, id, timeout = 3500) {
  const dl = Date.now() + timeout;
  while (Date.now() < dl) { const h = c.hp(id); if (h && h.dead === 0) return true; await sleep(30); }
  return false;
}

/* ---------------- 房间/玩家对规格（5 个动态服，远低于 MAX_SERVERS=10） ----------------
 * 坐标已用 server.js 同源 BLOCKERS/segmentBlocked 预验证：
 *   A(5.8,1,11)->B(5.8,1,19) 被 BLOCKERS[4]=[5.8,15,1.22,3.1,0,0,4.8] 阻挡；其余均为通畅。
 */
const SPECS = [
  { key: 'hit',  name: '<img src=x onerror=1>', a: [15, 1, -5],  b: [15, 1, 5] },   // 兼作 P0-6 XSS 房间名
  { key: 'los',  name: 'qa-los',                a: [5.8, 1, 11], b: [5.8, 1, 19] }, // 隔集装箱
  { key: 'nade', name: 'qa-nade',               a: [15, 1, -10], b: [15, 1, 0] },   // A 远离爆心，避免自伤干扰
  { key: 'heal', name: 'qa-heal',               a: [15, 1, 0],   b: [15, 1, 2] },   // dist=2：hit/knife 均合法
  { key: 'awm',  name: 'qa-awm',                a: [15, 1, -5],  b: [15, 1, 5] },   // 满甲目标专用
];
const pairs = {};
const allClients = [];

async function makePair(spec) {
  const a = new C('A:' + spec.key), b = new C('B:' + spec.key);
  allClients.push(a, b);
  await a.connect(); await b.connect();
  a.send({ t: 'join', name: 'QA-A', team: 'BL', create: true, serverName: spec.name });
  const wa = await a.awaitMsg((m) => m.t === 'welcome', 4000);
  if (!wa) throw new Error('no welcome A: ' + spec.key);
  b.send({ t: 'join', name: 'QA-B', team: 'GR', room: wa.room });
  const wb = await b.awaitMsg((m) => m.t === 'welcome', 4000);
  if (!wb) throw new Error('no welcome B: ' + spec.key);
  const aliveA = await waitAlive(a, wa.id), aliveB = await waitAlive(b, wb.id);
  // 重生后立即瞬移：此刻 now-spawnAt < 1500ms，pos 的 SPEED_CAP 校验尚未生效
  a.send(posMsg(spec.a)); b.send(posMsg(spec.b));
  // 注意：坐标另命名为 posA/posB，避免与客户端实例 a/b 同名被覆盖
  const p = { a, b, idA: wa.id, idB: wb.id, room: wa.room, teamA: wa.team, teamB: wb.team,
    key: spec.key, name: spec.name, posA: spec.a, posB: spec.b, aliveA, aliveB };
  pairs[spec.key] = p;
  return p;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  PORT = await freePort32xx();
  console.log(`QA v1.3.3 协议黑盒：PORT=${PORT}，ADMIN_TOKEN=${TOKEN}，ROOT=${ROOT}`);
  await startServer();
  console.log('server 就绪：' + srvLines.filter((x) => /listening on/.test(x.l)).slice(-1)[0].l);

  /* ---- 准备：并行建 5 组玩家对，统一等出生无敌结束 ---- */
  section('准备：5 组真实 WS 玩家对（重生 + 定位 + 出生无敌结束）');
  await Promise.all(SPECS.map(makePair));
  await sleep(1800);
  let prepOk = true, prepDetail = [];
  for (const k of Object.keys(pairs)) {
    const p = pairs[k];
    const pa = p.a.posOf(p.idA), pb = p.b.posOf(p.idB);
    const posOk = !!pa && Math.abs(pa.x - p.posA[0]) < 0.25 && Math.abs(pa.z - p.posA[2]) < 0.25 &&
      !!pb && Math.abs(pb.x - p.posB[0]) < 0.25 && Math.abs(pb.z - p.posB[2]) < 0.25;
    if (!(p.aliveA && p.aliveB && p.teamA !== p.teamB && posOk)) { prepOk = false; prepDetail.push(k); }
  }
  ck('准备：5 组玩家对均重生、敌对(BL/GR)、定位生效', prepOk,
    prepOk ? `rooms=${Object.values(pairs).map((p) => p.room).join(',')}` : `异常房间=${prepDetail.join(',')}`);

  /* ================= P0-1 hit 三重校验 ================= */
  section('P0-1 hit 归属 shot / LOS / RPM');
  {
    const p = pairs.hit, mark = markNow(), mi = p.b.msgs.length;
    hit(p.a, p.idB, 100, 'ak47', 0);                    // 不发 shot
    await sleep(250);
    const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg');
    const hp = p.b.hp(p.idB), an = anomaliesSince(mark);
    ck('P0-1 无 shot 的 hit 被丢弃（目标 hp 不变 + 异常日志）',
      dmgN === 0 && hp && hp.hp === 100 && an.includes('hit-noshot'),
      `dmg=${dmgN} hp=${hp && hp.hp} anomalies=[${an}]`);
  }
  {
    const p = pairs.hit, mark = markNow(), mi = p.b.msgs.length;
    shot(p.a, 'awm'); hit(p.a, p.idB, 40, 'awm', 0);   // 首枪有效，推进 lastHitOkAt
    await sleep(100);
    shot(p.a, 'awm'); hit(p.a, p.idB, 40, 'awm', 0);   // 100ms < awm minGap 937.5ms
    await sleep(250);
    const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg');
    const an = anomaliesSince(mark), hp = p.b.hp(p.idB);
    ck('P0-1 超 RPM 连发 hit 被丢弃', dmgN === 1 && an.includes('hit-rpm'),
      `dmg=${dmgN} hp=${hp && hp.hp} anomalies=[${an}]`);
  }
  {
    const p = pairs.hit, mark = markNow(), mi = p.b.msgs.length;
    await sleep(220);                                    // 越过 ak47 minGap=75ms
    shot(p.a, 'ak47'); hit(p.a, p.idB, 40, 'ak47', 0);
    await sleep(250);
    const dmg = p.b.findFrom(mi, (m) => m.t === 'dmg');
    const an = anomaliesSince(mark);
    ck('P0-1 合法 hit 正常结算', !!dmg && dmg.amt === 40 && !an.some((k) => k.startsWith('hit-')),
      `dmg=${dmg && dmg.amt} hp=${dmg && dmg.hp} anomalies=[${an}]`);
  }
  {
    const p = pairs.los, mark = markNow(), mi = p.b.msgs.length;
    shot(p.a, 'ak47'); hit(p.a, p.idB, 100, 'ak47', 0); // 箱体 BLOCKERS[4] 隔开
    await sleep(250);
    const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg');
    const hp = p.b.hp(p.idB), an = anomaliesSince(mark);
    ck('P0-1 隔集装箱 hit 被丢弃（目标 hp 不变 + 异常日志）',
      dmgN === 0 && hp && hp.hp === 100 && an.includes('hit-los'),
      `dmg=${dmgN} hp=${hp && hp.hp} anomalies=[${an}]`);
  }

  /* ================= P0-2 boom 实体化 ================= */
  section('P0-2 boom 实体化 / §6 R1 软钳制');
  {
    const p = pairs.nade, mark = markNow(), mi = p.b.msgs.length;
    p.a.send({ t: 'boom', x: 15, y: 1, z: 0, nid: 91 });   // 无 grenade 实体
    await sleep(250);
    const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg');
    const boomN = p.b.countFrom(mi, (m) => m.t === 'boom');
    const hp = p.b.hp(p.idB), an = anomaliesSince(mark);
    ck('P0-2 未投掷直接发 boom → 目标 hp 不变（核心漏洞）',
      dmgN === 0 && boomN === 0 && hp && hp.hp === 100 && an.includes('boom-noentity'),
      `dmg=${dmgN} boom=${boomN} hp=${hp && hp.hp} anomalies=[${an}]`);
  }
  {
    const p = pairs.nade, mark = markNow(), mi = p.b.msgs.length;
    // o 距目标 30m，v=0 + fuse=500 → maxR=6m；boom 上报目标处 (15,1,0) 应被钳回 (15,1,-24)
    p.a.send({ t: 'grenade', o: [15, 1, -30], v: [0, 0, 0], fuse: 500, nid: 94 });
    await sleep(350);                                      // 越过引信窗 fuse-200=300ms
    p.a.send({ t: 'boom', x: 15, y: 1, z: 0, nid: 94 });
    await sleep(250);
    const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg');
    const boom = p.b.findFrom(mi, (m) => m.t === 'boom');
    const hp = p.b.hp(p.idB), an = anomaliesSince(mark);
    ck('P0-2 伪造超远落点被 §6 R1 钳制，不产生远程无伤害空爆',
      dmgN === 0 && hp && hp.hp === 100 && an.includes('boom-pos-clamp') &&
      !!boom && Math.abs(boom.z - (-24)) < 0.02,
      `dmg=${dmgN} hp=${hp && hp.hp} boom.z=${boom && boom.z} anomalies=[${an}]`);
  }
  {
    const p = pairs.nade, mark = markNow(), mi = p.b.msgs.length;
    p.a.send({ t: 'grenade', o: [15, 1, -2], v: [0, 0, 6], fuse: 1000, nid: 92 }); // maxR=12m
    await sleep(850);                                      // 越过引信窗 800ms
    p.a.send({ t: 'boom', x: 15, y: 1, z: 0, nid: 92 });
    await sleep(250);
    const dmg = p.b.findFrom(mi, (m) => m.t === 'dmg' && m.from === p.idA);
    const boom = p.b.findFrom(mi, (m) => m.t === 'boom');
    const an = anomaliesSince(mark);
    ck('P0-2 正常 grenade→boom 能结算伤害',
      !!dmg && dmg.amt > 0 && !!boom && Math.abs(boom.z - 0) < 0.02 && !an.some((k) => k.startsWith('boom-')),
      `dmg=${dmg && dmg.amt} hp=${dmg && dmg.hp} boom.z=${boom && boom.z} anomalies=[${an}]`);
  }
  {
    const p = pairs.nade, mark = markNow(), mi = p.b.msgs.length;
    p.a.send({ t: 'grenade', o: [15, 1, -1], v: [0, 0, 0], fuse: 500, nid: 93 });
    await sleep(350);
    p.a.send({ t: 'boom', x: 15, y: 1, z: 0, nid: 93 });
    await sleep(120);
    p.a.send({ t: 'boom', x: 15, y: 1, z: 0, nid: 93 });  // 同 nid 重发
    await sleep(250);
    const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg' && m.from === p.idA);
    const boomN = p.b.countFrom(mi, (m) => m.t === 'boom');
    const an = anomaliesSince(mark);
    ck('P0-2 重复 boom（同 nid）幂等不重复结算',
      dmgN === 1 && boomN === 1 && an.includes('boom-noentity'),
      `dmg=${dmgN} boom=${boomN} anomalies=[${an}]`);
  }

  /* ================= P0-3 heal / knife 权威计时 ================= */
  section('P0-3 heal 权威计时 / knife 120ms 间隔');
  {
    const p = pairs.heal;
    {
      const mark = markNow(), mi = p.b.msgs.length;
      p.b.send({ t: 'heal', item: 'firstaid', dt: 9999 });
      await sleep(200);
      const ok = p.b.findFrom(mi, (m) => m.t === 'healOk');
      const an = anomaliesSince(mark);
      ck('P0-3 dt=9999 的 heal 被拒', !ok && an.includes('heal-time'),
        `healOk=${!!ok} anomalies=[${an}]`);
    }
    {
      const mi = p.b.msgs.length;
      shot(p.a, 'ak47'); hit(p.a, p.idB, 80, 'ak47', 0);  // 前置：把目标 hp 打低
      await sleep(250);
      const dmg = p.b.findFrom(mi, (m) => m.t === 'dmg');
      const hp = p.b.hp(p.idB);
      ck('P0-3 (前置) 合法 hit 使目标 hp 下降', !!dmg && hp && hp.hp < 100,
        `dmg=${dmg && dmg.amt} hp=${hp && hp.hp}`);
    }
    {
      const mark = markNow(), mi = p.b.msgs.length;
      p.b.send({ t: 'heal', item: 'firstaid', dt: 3.0 });   // it.time=3.0，窗口 [2.25,4.8]
      await sleep(250);
      const ok = p.b.findFrom(mi, (m) => m.t === 'healOk');
      const hp = p.b.hp(p.idB), an = anomaliesSince(mark);
      ck('P0-3 正常读条 heal 生效', !!ok && ok.hp >= 85 && !an.some((k) => k.startsWith('heal-')),
        `healOk=${JSON.stringify(ok)} state.hp=${hp && hp.hp} anomalies=[${an}]`);
    }
    {
      const mark = markNow(), mi = p.b.msgs.length;
      shot(p.a, 'knife'); p.a.send({ t: 'knife', tg: p.idB, dmg: 50 }); // shot 绑定 → 结算 1 次
      await sleep(40);
      p.a.send({ t: 'knife', tg: p.idB, dmg: 50 });           // 40ms < 120ms → 丢弃
      await sleep(250);
      const dmgN = p.b.countFrom(mi, (m) => m.t === 'dmg' && m.from === p.idA);
      const an = anomaliesSince(mark);
      ck('P0-3 knife 120ms 间隔生效（连发只结算一次）', dmgN === 1 && an.includes('knife-rate'),
        `dmg=${dmgN} anomalies=[${an}]`);
    }
  }

  /* ================= P0-4 AWM 爆头 ================= */
  section('P0-4 AWM 288 爆头满甲一枪致死');
  {
    const p = pairs.awm, mark = markNow(), mia = p.a.msgs.length, mib = p.b.msgs.length;
    shot(p.a, 'awm'); hit(p.a, p.idB, 288, 'awm', 1);
    await sleep(300);
    const dmg = p.b.findFrom(mib, (m) => m.t === 'dmg');
    const kill = p.a.findFrom(mia, (m) => m.t === 'kill' && m.v === p.idB);
    const hp = p.b.hp(p.idB), an = anomaliesSince(mark);
    ck('P0-4 AWM 288 爆头打到满甲目标一枪致死',
      !!dmg && dmg.hp === 0 && !!kill && hp && hp.dead === 1,
      `dmg.hp=${dmg && dmg.hp} kill=${!!kill} state.dead=${hp && hp.dead}`);
    ck('P0-4 hit-dmg 无误报（maxDmg=300 未截断）', !an.includes('hit-dmg'),
      `anomalies=[${an}]`);
  }

  /* ================= P0-6 /admin 鉴权 + XSS + 指纹 ================= */
  section('P0-6 /admin* 鉴权 / HTML 转义 / X-Powered-By');
  {
    const g = await httpReq({ path: '/admin', headers: { 'X-Admin-Token': TOKEN } });
    const html = g.body.toString('utf8');
    ck('P0-6 含 <img src=x onerror=...> 房间名后 /admin 不含原样 <img（已转义）',
      g.status === 200 && !html.includes('<img') && html.includes('&lt;img'),
      `status=${g.status} hasRawImg=${html.includes('<img')} hasEsc=${html.includes('&lt;img')}`);
    const n1 = await httpReq({ path: '/admin' });
    const n2 = await httpReq({ path: '/admin/anomaly.log' });
    ck('P0-6 未带 token 访问 /admin* 返回 401（R4 语义）',
      n1.status === 401 && n2.status === 401, `/admin=${n1.status} /admin/anomaly.log=${n2.status}`);
    const root = await httpReq({ path: '/' });
    ck('P0-6 X-Powered-By 响应头不存在',
      !('x-powered-by' in root.headers) && !('x-powered-by' in g.headers),
      `GET / headers=${Object.keys(root.headers).join(',')}`);
  }

  /* ================= P1-2 EADDRINUSE ================= */
  section('P1-2 端口占用第二实例 exit(1) + 中文提示');
  {
    const out = [];
    const t0 = Date.now();
    const p2 = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), ADMIN_TOKEN: TOKEN },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (d) => out.push(String(d));
    p2.stdout.on('data', collect); p2.stderr.on('data', collect);
    const code = await new Promise((res) => {
      let done = false;
      p2.on('exit', (c) => { if (!done) { done = true; res(c); } });
      setTimeout(() => { if (!done) { done = true; try { p2.kill('SIGKILL'); } catch (e) { } res(null); } }, 5000);
    });
    const text = out.join('');
    ck('P1-2 第二个 server 实例占用同端口立即 exit(1) 且中文提示',
      code === 1 && /端口.*已被占用|已被占用/.test(text) && (Date.now() - t0) < 5000,
      `code=${code} elapsed=${Date.now() - t0}ms text=${text.trim().slice(0, 140)}`);
  }

  /* ================= P1-18 gzip 协商 ================= */
  section('P1-18 node:zlib 首屏 gzip 协商');
  {
    const raw = fs.readFileSync(path.join(ROOT, 'dist/index.html'));
    const gz = await httpReq({ path: '/', headers: { 'Accept-Encoding': 'gzip' } });
    let dec = null, err = null;
    try { dec = zlib.gunzipSync(gz.body); } catch (e) { err = e.message; }
    ck('P1-18 Accept-Encoding:gzip → Content-Encoding:gzip + Vary + 解压等于 dist/index.html',
      gz.status === 200 && gz.headers['content-encoding'] === 'gzip' &&
      /Accept-Encoding/i.test(gz.headers['vary'] || '') && !!dec && dec.equals(raw),
      `status=${gz.status} ce=${gz.headers['content-encoding']} vary=${gz.headers['vary']} gz=${gz.body.length}B raw=${raw.length}B err=${err}`);
    const plain = await httpReq({ path: '/' });
    ck('P1-18 普通请求正常返回未压缩原始 HTML',
      plain.status === 200 && !plain.headers['content-encoding'] && plain.body.equals(raw),
      `status=${plain.status} ce=${plain.headers['content-encoding']} len=${plain.body.length}`);
    let idxOk = false, idxDetail = 'n/a';
    try {
      const idx = await httpReq({ path: '/index.html', headers: { 'Accept-Encoding': 'gzip' } });
      idxOk = idx.status === 200 && idx.headers['content-encoding'] === 'gzip' && zlib.gunzipSync(idx.body).equals(raw);
      idxDetail = `status=${idx.status} ce=${idx.headers['content-encoding']}`;
    } catch (e) { idxDetail = e.message; }
    ck('P1-18 /index.html 同策略', idxOk, idxDetail);
    ck('P1-18 体积显著下降（<50%）', gz.body.length < raw.length * 0.5,
      `${raw.length}B -> ${gz.body.length}B (${(gz.body.length / raw.length * 100).toFixed(1)}%)`);
  }

  /* ================= P1-1 15Hz 快照 ================= */
  section('P1-1 5 秒内 state 快照约 75 条（15Hz ±5）');
  {
    const c = pairs.awm.a;
    const start = c.msgs.length, t0 = Date.now();
    await sleep(5000);
    const n = c.msgs.slice(start).filter((m) => m.t === 'state').length;
    ck('P1-1 5 秒 state 快照计数 70~80', n >= 70 && n <= 80,
      `count=${n} elapsed=${Date.now() - t0}ms`);
  }

  /* ================= 畸形帧 ================= */
  section('畸形帧 / 超范围字段：连接存活 + 合法 ping 正常 pong');
  {
    const c = pairs.los.a, mark = markNow();
    c.raw('{not json');
    c.send({ t: 'evil' });
    c.send({ t: 'pos', x: 1e9, y: 0, z: 0 });
    c.send({ t: 'boom', x: 99999, y: 1, z: 1, nid: 1 });
    c.send({ t: 'hit', tg: {}, dmg: 'abc' });
    c.send({ t: 'grenade', o: 'x', v: [0, 0, 0] });
    c.raw('null');
    c.raw('[]');
    c.raw('[{"t":"ping","v":1,"s":-1},{"t":"pos","x":1e9}]');
    await sleep(250);
    const alive = c.ws.readyState === 1;
    c.send({ t: 'ping', v: 7, s: 987654 });
    const pong = await c.awaitMsg((m) => m.t === 'pong' && m.s === 987654, 1500);
    const an = anomaliesSince(mark);
    ck('畸形帧：连发畸形/超范围字段后连接存活，后续合法 ping 正常 pong',
      alive && !!pong && pong.v === 7,
      `readyState=${c.ws.readyState} pong=${JSON.stringify(pong)} anomalies=[${an.slice(0, 8)}]`);
    const adm = await httpReq({ path: '/admin', headers: { 'X-Admin-Token': TOKEN } });
    const fm = /畸形帧\/处理异常\s*(\d+)\s*条/.exec(adm.body.toString('utf8'));
    ck('畸形帧/处理异常计数进 /admin', !!fm && +fm[1] > 0, `frameErrors=${fm && fm[1]}`);
  }
}

/* ---------------- 收尾 ---------------- */
let fatal = null;
try {
  await main();
} catch (e) {
  fatal = e;
  ck('脚本执行异常', false, (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e)));
} finally {
  for (const c of allClients) c.close();
  await stopServer();
}
const fails = results.filter((r) => !r.ok);
console.log('\n================ QA v1.3.3 协议黑盒汇总 ================');
console.log(`总计 ${results.length} 项断言，通过 ${results.length - fails.length}，失败 ${fails.length}`);
for (const f of fails) console.log(`  FAIL ${f.name} :: ${f.detail}`);
console.log(`server 子进程已清理: ${srvExit ? JSON.stringify(srvExit) : 'killed'}`);
process.exit(fails.length || fatal ? 1 : 0);
