/* 穿越火线·运输船 多人联机服务器
 * 单端口：HTTP 静态托管 + WebSocket(/ws) + SSE/POST 降级通道
 * 职责：房间/玩家管理、位置快照广播(15Hz)、伤害结算、击杀播报、自动重生
 * v1.3.0 · B2 生命周期加固 / B3 氛围服务端权威 / B10 对局结算 / B15 安全
 *   - /api/leave(sendBeacon) 兜底退服，幂等、永不 403
 *   - 最后在线真人离开 ≤5s 回收；挂起玩家不计入列表人数；房主断线保留 60s 重连窗口
 *   - room.meta.atmo 仅创建时决定，welcome 下发，房主 setAtmo 全服广播
 *   - 50 杀 / 时间到 → matchEnd 广播 + 10s newRound
 *   - 昵称/房间/聊天过滤与频率限制、移动/射速/伤害/距离权威校验 + 异常日志、/admin
 * v1.3.3 · 阶段 A 止血（纯修复）：hit 归属/LOS/RPM、boom 实体化(nid)、heal/knife 权威计时、
 *   awm 上限修正、/admin 鉴权与转义、按接收者坐标粗化、快照 15Hz、首屏 gzip、畸形帧防护。
 */
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('node:zlib'); // P1-18：内存预压首屏，零新增依赖

/* 批次 3（D1/D2）：server.js 为 CommonJS，src/streaks.js 与 src/ballistics.js 为纯 ESM 且零 import。
 * 用 esbuild.transformSync 在启动时同步转译为 CJS 载入，服务端与客户端/测试共用同一份权威逻辑，
 * 避免维护两份数值。任一模块加载失败时功能优雅降级（不影响既有联机主链路）。 */
let esbuild = null;
try { esbuild = require('esbuild'); } catch (e) {
  // P1-18：无 esbuild 不再静默降级，明确写日志，避免「能玩但权威逻辑缺失」不可见
  console.warn('[CF-Online] 未找到 esbuild：连杀/弹道/治疗部位权威逻辑降级，主链路仍可用');
}
function loadEsModule(rel) {
  if (!esbuild) return null;
  try {
    const src = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    const code = esbuild.transformSync(src, { format: 'cjs', loader: 'js' }).code;
    const m = { exports: {} };
    new Function('module', 'exports', 'require', code)(m, m.exports, require);
    return m.exports;
  } catch (e) { console.error('[loadEsModule]', rel, e.message); return null; }
}
const STREAK_LOGIC = loadEsModule('src/streaks.js');
const BALL_LOGIC = loadEsModule('src/ballistics.js');
// v1.3.2 人体部位模型：权威侧生成 part / 存 bodyState / 治疗映射（与 src/medics.js 同一份逻辑）
const MEDIC_LOGIC = loadEsModule('src/medics.js');
if (!STREAK_LOGIC || !BALL_LOGIC || !MEDIC_LOGIC) {
  console.warn('[CF-Online] 降级：部分权威纯逻辑模块未加载（检查 esbuild 与 src/*.js）');
}

const PORT = process.env.PORT || 3000;
const REJOIN_WINDOW = 60000; // 断线后保留玩家状态 60 秒，供刷新页面/断线重连恢复
const app = express();
app.disable('x-powered-by'); // P0-6：不暴露 Express 指纹
app.use(express.json({ limit: '64kb' }));

// ---------- 静态托管 dist（P1-18：node:zlib 内存预压 + Accept-Encoding 协商） ----------
// 不写 dist/、不装 compression：启动时把 dist/index.html 预压成 .gz 字节留在内存，
// / 与 /index.html 走同一份策略（统一 Cache-Control + Vary），其余静态资源仍由 express.static 提供。
const DIST = path.join(__dirname, 'dist');
const INDEX_FILE = path.join(DIST, 'index.html');
const HTML_CACHE = 'public, max-age=3600';
let indexRaw = null, indexGz = null;
try {
  indexRaw = fs.readFileSync(INDEX_FILE);
  indexGz = zlib.gzipSync(indexRaw, { level: 9 });
  console.log(`[CF-Online] 首屏预压：${indexRaw.length} B → gzip ${indexGz.length} B`);
} catch (e) {
  // 构建产物缺失 / esbuild 降级导致未构建时：写日志并回退裸传，不影响联机主链路
  console.warn('[CF-Online] 预压降级：dist/index.html 不可读，回退原始静态托管（请先执行构建）', e.message);
}
function serveIndex(req, res) {
  const acceptsGzip = /\bgzip\b/i.test(req.get('accept-encoding') || '');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Cache-Control', HTML_CACHE);
  res.type('html');
  if (acceptsGzip && indexGz) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', indexGz.length);
    return res.end(indexGz);
  }
  if (indexRaw) {
    res.setHeader('Content-Length', indexRaw.length);
    return res.end(indexRaw);
  }
  res.sendFile(INDEX_FILE); // 无预压产物时的兜底
}
app.get('/', serveIndex);
app.get('/index.html', serveIndex);
app.use(express.static(DIST, { maxAge: '1h' }));

// ---------- 地图常量（与客户端一致） ----------
const SPAWN = {
  BL: [[-3.5, 1.0, -36], [0, 1.0, -37], [3.5, 1.0, -36], [-1.8, 1.0, -34.5], [1.8, 1.0, -34.5], [-5, 1.0, -36]],
  GR: [[-3.5, 1.0, 36], [0, 1.0, 37], [3.5, 1.0, 36], [-1.8, 1.0, 34.5], [1.8, 1.0, 34.5], [5, 1.0, 36]],
};
const MAP_BOUNDS = { x: 22, z: 46 }; // 半宽/半长，超界回弹

// ---------- 房间 / 服务器注册表 ----------
const TICK_RATE = 30, SNAP_RATE = 15;
const MAX_PLAYERS = 12;        // 单服务器人数上限
const MAX_SERVERS = 10;        // 动态创建服务器上限（经典服 default 不占名额）
const EMPTY_TTL_SHORT = 4000;  // 最后一个在线真人离开后的宽限（≤5s，需求 3.2）
const KILL_TARGET = 50;        // 对局目标击杀（需求 12）
const ROUND_MS = 10 * 60 * 1000;
const ATMO_VALUES = ['day', 'dusk', 'night'];
const STREAK_TIERS = [3, 5, 6, 7, 10];
const rooms = new Map();
const clients = new Map(); // cid -> {id, transport, send(msg), lastSeen, token}

// ---------- B15 安全：过滤 / 异常日志 ----------
const BANNED_WORDS = ['代练', '外挂', '刷钻', '加群', '私聊发'];
const anomalies = [];
let frameErrors = 0; // 畸形帧 / 单条消息处理异常累计（/admin 展示，P0-6 同批）
// D8 第 20 章：异常日志持久化到运行时目录 logs/（build.mjs 单入口内联打包，dist 仅 index.html，
// logs/ 不会进入产物，不造成打包混乱）；/admin 提供下载端点。
const LOG_DIR = path.join(__dirname, 'logs');
const ANOMALY_LOG = path.join(LOG_DIR, 'anomaly.log');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (e) { }
let anomalyStream = null;
function persistAnomaly(line) {
  try {
    if (!anomalyStream) anomalyStream = fs.createWriteStream(ANOMALY_LOG, { flags: 'a' });
    anomalyStream.write(line + '\n');
  } catch (e) { }
}
function cleanText(s, max) {
  let t = String(s == null ? '' : s).replace(/[\x00-\x1f\x7f]/g, '').slice(0, max);
  for (const w of BANNED_WORDS) t = t.split(w).join('***');
  return t.trim();
}
function logAnomaly(kind, detail) {
  const rec = { t: Date.now(), kind, detail: String(detail == null ? '' : detail).slice(0, 140) };
  anomalies.push(rec);
  if (anomalies.length > 200) anomalies.shift();
  console.warn('[anomaly]', kind, detail);
  persistAnomaly(JSON.stringify(rec)); // 落盘（JSONL，每行一条）
}
// P0-6：/admin 所有动态输出统一 HTML 转义（cleanText 仍保留原过滤语义，两者叠加）
function htmlEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// 畸形帧/异常累计：计数恒增，但异常日志节流，避免伪造帧洪水刷屏刷盘
function countFrameError(kind, detail) {
  frameErrors++;
  if (frameErrors <= 20) logAnomaly(kind, detail);
}

// 房间即服务器实例：meta 为权威端维护的服务器元数据（客户端不可伪造）
//   { id, name(显示名), owner(房主昵称), ownerPid, classic, atmo, createdAt, emptyAt, round }
function getRoom(name, meta) {
  if (!rooms.has(name)) {
    const room = {
      name, players: new Map(), // pid -> player
      meta: Object.assign({
        id: name, name: name, owner: '', ownerPid: 0, classic: false,
        atmo: 'day', createdAt: Date.now(), emptyAt: 0,
        round: { bl: 0, gr: 0, startedAt: Date.now(), ended: false },
      }, meta || {}),
      tick: 0, tickTimer: null, snapAcc: 0,
      nades: [], // P0-2：服务端手雷实体表 {nid, owner, o, v, fuse, at, settled}
      broadcast(msg, excludeCid) {
        for (const p of this.players.values()) {
          if (p.cid !== excludeCid) {
            const c = clients.get(p.cid);
            if (c) { try { c.send(msg); } catch (e) { } }
          }
        }
      },
    };
    rooms.set(name, room);
    // D1：每房间一份服务器权威连杀引擎（hooks 绑定本房间）
    if (STREAK_LOGIC) room.streaks = STREAK_LOGIC.createStreakEngine(makeStreakHooks(room));
  }
  return rooms.get(name);
}

// 动态服务器数量（不含经典服）
function dynamicServerCount() {
  let n = 0;
  for (const r of rooms.values()) if (!r.meta.classic) n++;
  return n;
}

// 在线真人数（挂起待重连 p.cid=null 不计入）
function onlineCount(room) {
  let n = 0;
  for (const p of room.players.values()) if (p.cid) n++;
  return n;
}

// 房主主动/超时/空服回收：广播解散通知并移除服务器，其余玩家由客户端送回大厅
function dissolveServer(room, reason) {
  if (!rooms.has(room.name)) return;
  room.broadcast({ t: 'dissolve', name: room.meta.name, reason: reason || '房主已解散服务器' });
  clearInterval(room.tickTimer); room.tickTimer = null;
  rooms.delete(room.name);
}

// B10/D3 对局结算：胜负 + 全量 stats 广播 + 10s 后开新局
function endRound(room, winTeam, reason) {
  const rd = room.meta.round;
  if (!rd || rd.ended) return;
  rd.ended = true;
  const stats = buildMatchStats(room, winTeam);
  room.broadcast({ t: 'matchEnd', winTeam, bl: rd.bl, gr: rd.gr, reason: reason || 'score', duration: 10, stats, target: KILL_TARGET });
  setTimeout(() => startNewRound(room), 10000);
}

// D3：开新一局（10s 自动 / 客户端 rematch 立即触发共用，rd.ended 幂等防重复）
function startNewRound(room) {
  if (!rooms.has(room.name)) return;
  const rd = room.meta.round;
  if (rd && !rd.ended) return; // 已在新局中（定时器与 rematch 竞态），幂等
  if (room.streaks) room.streaks.reset(); // 超时/新局清理所有连杀实体
  room.meta.round = { bl: 0, gr: 0, startedAt: Date.now(), ended: false };
  for (const p of room.players.values()) {
    p.shots = 0; p.hits = 0; p.damage = 0; p.headshots = 0;
    p.streak = 0; p.bestStreak = 0; p.streakActivations = 0; p._autoTiers = {};
  }
  room.broadcast({ t: 'newRound', roundEndsAt: room.meta.round.startedAt + ROUND_MS, target: KILL_TARGET });
}

function ensureClassic() {
  getRoom('default', { name: '经典运输船', classic: true, owner: '系统', atmo: 'day' });
}

// ---------- B7 手雷：爆炸伤害 + 隔墙 LOS（R(-yaw) 与 physics.js 一致） ----------
// 中心 120，半径 7m 内按 110*(1-d/7)^1.4 衰减；隔墙减伤 30%（系数 0.7）
function grenadeDamage(d, wall) {
  if (d >= 7) return 0;
  const base = 110 * Math.pow(1 - d / 7, 1.4);
  const center = d < 0.5 ? 120 : base;
  return Math.round(center * (wall || 1));
}
// 与 map.js 主要集装箱/高台一致的精简 OBB 表：[x,z,hw,hd,yaw,y0,y1]
const BLOCKERS = [
  [-1.8, -3.2, 1.22, 3.1, -25 * Math.PI / 180, 0, 2.4],
  [1.8, 3.2, 1.22, 3.1, 25 * Math.PI / 180, 0, 2.4],
  [6.5, -7, 1.22, 3.1, Math.PI / 2, 0, 2.4],
  [-6.5, 7, 1.22, 3.1, Math.PI / 2, 0, 2.4],
  [5.8, 15, 1.22, 3.1, 0, 0, 4.8],
  [-5.8, -15, 1.22, 3.1, 0, 0, 4.8],
  [3.2, 24, 1.22, 3.1, 0.35, 0, 2.4],
  [-3.2, -24, 1.22, 3.1, 0.35, 0, 2.4],
  [6.8, -30, 1.22, 3.1, Math.PI / 2, 0, 2.4],
  [-6.8, 30, 1.22, 3.1, Math.PI / 2, 0, 2.4],
  [-8.15, -23.15, 1.15, 13.15, 0, 0, 2.38],
  [8.15, 23.15, 1.15, 13.15, 0, 0, 2.38],
];
function segmentBlocked(x0, y0, z0, x1, y1, z1) {
  const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.6) + 1;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, z = z0 + (z1 - z0) * t;
    for (const b of BLOCKERS) {
      if (y < b[5] || y > b[6]) continue;
      const cs = Math.cos(b[4]), sn = Math.sin(b[4]);
      const dx = x - b[0], dz = z - b[1];
      // 世界→局部 = R(-yaw)
      if (Math.abs(dx * cs - dz * sn) < b[2] && Math.abs(dx * sn + dz * cs) < b[3]) return true;
    }
  }
  return false;
}
function wallFactor(bx, by, bz, qx, qy, qz) {
  return segmentBlocked(bx, by, bz, qx, qy, qz) ? 0.7 : 1;
}

function spawnPos(room, team) {
  const arr = SPAWN[team] || SPAWN.BL;
  let best = arr[0], bestScore = -1;
  for (const s of arr) {
    let score = 1e9;
    for (const p of room.players.values()) {
      if (p.dead) continue;
      const d = Math.hypot(p.x - s[0], p.z - s[2]);
      score = Math.min(score, p.team !== team ? d : 1e9 - d);
    }
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return best;
}

// P0-7：按接收者定制快照。ps 数组结构与 15 字段顺序完全不变（remote.js 解析契约）。
// 仅把「距离 > 30m 且不在其朝向 ±60° 内」的敌方坐标量化到 2m 网格；条目与其它字段一律保留。
// 视线方向 (-sin yaw, 0, -cos yaw) 与 src/remote.js 一致；己方/队友/UAV 激活时始终精确。
function snapshot(room, viewer) {
  const ps = [];
  const now = Date.now();
  let uav = false;
  if (viewer && room.streaks && room.streaks.entities) {
    uav = room.streaks.entities.some((e) => e.kind === 'uav' && e.team === viewer.team && now < (e.until || 0));
  }
  for (const p of room.players.values()) {
    let x = p.x, y = p.y, z = p.z;
    if (viewer && p.team !== viewer.team && !uav) {
      const dx = p.x - viewer.x, dz = p.z - viewer.z;
      const dist = Math.hypot(dx, dz);
      const fx = -Math.sin(viewer.yaw || 0), fz = -Math.cos(viewer.yaw || 0);
      const inCone = dist > 0 && (fx * dx + fz * dz) / dist >= 0.5; // cos(±60°)
      if (dist > 30 && !inCone) {
        x = Math.round(x / 2) * 2; y = Math.round(y / 2) * 2; z = Math.round(z / 2) * 2;
      }
    }
    ps.push([p.id,
      Math.round(x * 20) / 20, Math.round(y * 20) / 20, Math.round(z * 20) / 20,
      Math.round(p.yaw * 100) / 100, Math.round(p.pitch * 100) / 100,
      Math.round(p.hp), p.dead ? 1 : 0, p.weapon, p.flags,
      p.kills, p.deaths, p.ping | 0, p.name, p.team]);
  }
  return { t: 'state', ps, time: now };
}
// 逐接收者下发（每人一份定制快照），广播节奏仍由 snapAcc 控制在 15Hz
function broadcastState(room) {
  for (const p of room.players.values()) {
    if (!p.cid) continue;
    const c = clients.get(p.cid);
    if (c) { try { c.send(snapshot(room, p)); } catch (e) { } }
  }
}

function startTick(room) {
  if (room.tickTimer) return;
  const dt = 1000 / TICK_RATE;
  room.tickTimer = setInterval(() => {
    const now = Date.now();
    // D1：推进服务器权威连杀实体（UAV 超时 / 小飞机寻敌 / 空投落地 / 空袭 / 直升机 AI）
    if (room.streaks) room.streaks.tick(dt);
    // 自动重生
    for (const p of room.players.values()) {
      if (p.dead && p.respawnAt && now >= p.respawnAt && p.cid) {
        const s = spawnPos(room, p.team);
        p.x = s[0]; p.y = s[1]; p.z = s[2]; p.hp = 100; p.armor = 100;
        p.dead = false; p.respawnAt = 0; p.flags = 0; p.spawnAt = now;
        p.bleeding = false; p.fracture = false;
        if (MEDIC_LOGIC) p.bodyState = MEDIC_LOGIC.createBodyState(); // v1.3.2 重生重置部位
        const c = clients.get(p.cid);
        if (c) { try { c.send({ t: 'spawn', x: p.x, y: p.y, z: p.z, hp: p.hp }); } catch (e) { } }
        room.broadcast({ t: 'respawn', id: p.id, x: p.x, y: p.y, z: p.z });
      }
    }
    // B8 权威生命推进：脱战 5s 后每秒回 8 点到 70 上限；流血每秒 -5（不致死，由 heal 清除）
    for (const p of room.players.values()) {
      if (p.dead || !p.cid) continue;
      const dts = dt / 1000;
      if (p.bleeding) p.hp = Math.max(1, p.hp - 5 * dts);
      else if (now - (p.lastDamageAt || 0) >= 5000 && p.hp < 70) p.hp = Math.min(70, p.hp + 8 * dts);
    }
    // 超时清理：WS/SSE 连接本身仍然活跃的玩家不按消息超时踢出
    for (const [pid, p] of room.players) {
      if (!p.cid) continue; // 挂起（断线待重连）玩家由全局巡检按 60s 窗口清理
      const c = clients.get(p.cid);
      const alive = c && ((c.ws && c.ws.readyState === 1) || (c.sse && !c.sse.writableEnded));
      if (alive) { p.lastSeen = now; continue; }
      if (now - p.lastSeen > 30000) { removePlayer(room, p, 'timeout'); }
    }
    // P0-3：knife 命中绑定暂存超时丢弃（客户端未补发 shot(w='knife') 视为伪造）
    for (const p of room.players.values()) {
      if (p.pendingKnife && now - p.pendingKnife.at > 300) p.pendingKnife = null;
    }
    // P0-2 哑弹兜底：fuse+1500ms 仍未 settled → 服务端用预测落点自行结算一次并广播
    if (!room.nades) room.nades = [];
    for (const n of room.nades) {
      if (n.settled || now - n.at < n.fuse + 1500) continue;
      n.settled = true;
      const pred = predictNadeLanding(n);
      // R1/§6：tick 兜底落点同样先按该实体 maxR 钳制，避免粗预测点飘到物理可达圆之外。
      const reach = clampNadeReach(n, pred.x, pred.z);
      let owner = room.players.get(n.owner);
      if (!owner) owner = { id: n.owner, cid: null, name: '', team: '', x: 0, y: 1, z: 0, kills: 0, streak: 0, bestStreak: 0 };
      settleBoom(room, owner, reach.x, pred.y, reach.z, n.nid, owner.cid || undefined);
    }
    // 清理陈旧实体，避免 room.nades 无限增长（nid 可安全复用）
    for (let i = room.nades.length - 1; i >= 0; i--) {
      const n = room.nades[i];
      if (n.settled && now - n.at > n.fuse + 5000) room.nades.splice(i, 1);
    }
    // P1-1：30Hz tick 中每 2 tick 发一次 → 15Hz（原为 TICK_RATE/SNAP_RATE=2，实测 30Hz）
    room.snapAcc += SNAP_RATE / TICK_RATE;
    if (room.snapAcc >= 1) {
      room.snapAcc -= 1;
      if (room.players.size > 0) broadcastState(room);
    }
  }, dt);
}

function removePlayer(room, p, reason) {
  room.players.delete(p.id);
  const msg = { t: 'leave', id: p.id };
  room.broadcast(msg);
  if (room.players.size === 0) { clearInterval(room.tickTimer); room.tickTimer = null; }
}

// 断线挂起：不从房间删除玩家，保留 id/队伍/K/D 60 秒供重连恢复。
function detachPlayer(room, p) {
  if (!p.cid) return;
  p.cid = null;
  p.detachedAt = Date.now();
  p.dead = true; p.respawnAt = 0; p.hp = 100; p.armor = 100;
  room.broadcast({ t: 'leave', id: p.id });
  const anyOnline = [...room.players.values()].some(q => q.cid);
  if (!anyOnline) { clearInterval(room.tickTimer); room.tickTimer = null; }
}

// 全局巡检（1s）：清理超重连窗口挂起玩家、房主超时解散、空服 ≤5s 回收、对局计时
setInterval(() => {
  const now = Date.now();
  for (const [name, room] of rooms) {
    for (const [pid, p] of room.players) {
      if (!p.cid && p.detachedAt && now - p.detachedAt > REJOIN_WINDOW) {
        if (room.meta.ownerPid === pid && !room.meta.classic) {
          dissolveServer(room, '房主长时间离线，服务器已解散');
          break;
        }
        removePlayer(room, p, 'rejoin-timeout');
      }
    }
    if (!rooms.has(name)) continue;
    const oc = onlineCount(room);
    if (oc === 0 && !room.meta.classic) {
      // 房主断线仍处 60s 重连窗口：保留房间等其归来（需求 3.1）
      const owner = room.players.get(room.meta.ownerPid);
      const ownerReconnecting = owner && !owner.cid && owner.detachedAt && (now - owner.detachedAt <= REJOIN_WINDOW);
      if (ownerReconnecting) room.meta.emptyAt = 0;
      else {
        if (!room.meta.emptyAt) room.meta.emptyAt = now;
        else if (now - room.meta.emptyAt > EMPTY_TTL_SHORT) {
          dissolveServer(room, '服务器已空，自动回收');
          continue;
        }
      }
    } else room.meta.emptyAt = 0;
    // B10 时间到判定（≥2 人在线才计时）
    const rd = room.meta.round;
    if (rd && !rd.ended && oc >= 2 && now - rd.startedAt > ROUND_MS) {
      endRound(room, rd.bl >= rd.gr ? 'BL' : 'GR', 'time');
    }
  }
}, 1000);

function joinRoom({ name, team, room: roomName, re, create, serverName, quick, atmo }) {
  // 断线/刷新重连：窗口期内同 id + token 直接恢复原玩家（队伍/K/D/位置）
  roomName = cleanText(roomName || 'default', 40) || 'default';
  const playerName = cleanText(name || '战士', 12) || '战士';
  const atmoVal = ATMO_VALUES.indexOf(atmo) >= 0 ? atmo : 'day';
  if (re && re.id && re.token) {
    if (!rooms.has(roomName)) return { error: '服务器已解散或不存在，请刷新列表' };
    const room = getRoom(roomName);
    const old = room.players.get(re.id | 0);
    if (old && old.rejoinToken === re.token && !old.cid) {
      old.lastSeen = Date.now(); old.detachedAt = 0;
      if (old.dead && !old.respawnAt) old.respawnAt = Date.now() + 700;
      startTick(room);
      return { room, p: old, rejoined: true };
    }
  }

  // ---- 创建服务器：成为房主；动态服务器达上限则拒绝；atmo 仅此处生效 ----
  if (create) {
    if (dynamicServerCount() >= MAX_SERVERS) {
      return { error: `服务器数量已达上限（${MAX_SERVERS} 个），请稍后再试或加入现有服务器` };
    }
    let dispName = cleanText(serverName || '', 20) || `${playerName} 的战场`;
    const taken = new Set([...rooms.values()].map(r => r.meta.name));
    if (taken.has(dispName)) {
      for (let i = 2; ; i++) { const n2 = `${dispName} #${i}`; if (!taken.has(n2)) { dispName = n2; break; } }
    }
    const id = 'sv-' + crypto.randomBytes(4).toString('hex');
    const room = getRoom(id, { id, name: dispName, owner: playerName, ownerPid: 0, classic: false, atmo: atmoVal, createdAt: Date.now(), emptyAt: 0 });
    const r = addPlayer(room, { name: playerName, team });
    if (r.error) { rooms.delete(id); return r; }
    room.meta.ownerPid = r.p.id;
    return { room, p: r.p, rejoined: false, created: true };
  }

  // ---- 快速匹配：优先加入人数最多的未满服务器，无可用则自动创建 ----
  if (quick) {
    let best = null, bestCount = -1;
    for (const r of rooms.values()) {
      if (r.players.size >= MAX_PLAYERS) continue;
      if (r.players.size > bestCount) { bestCount = r.players.size; best = r; }
    }
    if (best) return { room: best, p: addPlayer(best, { name: playerName, team }).p, rejoined: false };
    if (dynamicServerCount() >= MAX_SERVERS) return { error: '所有服务器已满，请稍后再试' };
    return joinRoom({ name: playerName, team, create: true, serverName: '' });
  }

  // ---- 按服务器 id 加入：加入者携带的 atmo 一律忽略，以房间 meta 为准 ----
  if (!rooms.has(roomName)) {
    if (roomName === 'default') { ensureClassic(); }
    else return { error: '服务器已解散或不存在，请刷新列表' };
  }
  const room = getRoom(roomName);
  const r = addPlayer(room, { name: playerName, team });
  return { ...r, room };
}

// 向房间加入一名新玩家（不含重连分支）——B12 自动队伍平衡
function addPlayer(room, { name, team }) {
  if (room.players.size >= MAX_PLAYERS) return { error: '房间已满 (12人)' };
  const id = 1 + ((crypto.randomInt(0, 65000) << 1) >>> 1) % 60000;
  let bl = 0, gr = 0;
  for (const p of room.players.values()) if (p.cid) { p.team === 'BL' ? bl++ : gr++; }
  let assign = team === 'BL' || team === 'GR' ? team : (bl <= gr ? 'BL' : 'GR');
  if (Math.abs(bl - gr) >= 2) assign = bl < gr ? 'BL' : 'GR'; // 人数差≥2 强制补人少一方
  const p = {
    id, name: cleanText(name || '战士', 12) || '战士', team: assign,
    x: 0, y: 1, z: 0, yaw: 0, pitch: 0, hp: 100, armor: 100, dead: true, weapon: 'ak47', flags: 0,
    kills: 0, deaths: 0, ping: 0, cid: null, lastSeen: Date.now(), respawnAt: 0,
    rejoinToken: crypto.randomBytes(12).toString('hex'), detachedAt: 0,
    streak: 0, bleeding: false, fracture: false, painUntil: 0, spawnAt: Date.now(),
    // v1.3.2 权威部位状态（六键 'ok'|'injured'|'fracture'）；加载失败时兜底全 ok
    bodyState: MEDIC_LOGIC ? MEDIC_LOGIC.createBodyState() : { head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' },
    lastPosAt: Date.now(), lastHitAt: 0, lastDamageAt: Date.now(), lastChatAt: 0, shotTimes: [],
    // v1.3.3 阶段 A：hit 归属/LOS/RPM、knife 绑定、heal 库存的服务端权威状态
    lastShotAt: 0, lastShotW: '', lastShotSeq: 0, lastHitOkAt: 0,
    lastKnifeAt: 0, knifeShotAt: 0, knifeShotConsumed: false, pendingKnife: null,
    healStock: healStockInit(),
    // D3 战绩累计 / D1 连杀统计 / D1 空投补给
    headshots: 0, damage: 0, shots: 0, hits: 0,
    bestStreak: 0, streakActivations: 0, _autoTiers: {},
    medkits: 0, nadeBonus: 0, bonusArmor: 0,
  };
  room.players.set(id, p);
  p.respawnAt = Date.now() + 700;
  startTick(room);
  return { p, rejoined: false };
}

function playerBrief(room, self) {
  return [...room.players.values()].filter(q => q !== self).map(q => ({
    id: q.id, name: q.name, team: q.team, x: q.x, y: q.y, z: q.z, hp: q.hp, dead: q.dead, weapon: q.weapon, kills: q.kills, deaths: q.deaths,
  }));
}

// ---------- D1 第 27 章：连杀奖励服务器权威（批次 3） ----------
// 室内/遮挡无效判定：命中点落在主要集装箱/高台 OBB 足印内视为室内（空袭/直升机不生效）
function isIndoorBlocker(x, z) {
  for (const b of BLOCKERS) {
    const cs = Math.cos(b[4]), sn = Math.sin(b[4]);
    const dx = x - b[0], dz = z - b[1];
    // 世界->局部 = R(-yaw)（与 segmentBlocked 一致）
    if (Math.abs(dx * cs - dz * sn) < b[2] && Math.abs(dx * sn + dz * cs) < b[3]) return true;
  }
  return false;
}
function nearestEnemy(room, p) {
  let best = null, bd = Infinity;
  for (const q of room.players.values()) {
    if (q.dead || !q.cid || q.team === p.team) continue;
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}
// 空投补给落地拾取：医疗包 / 手雷 / 临时护甲，同步给客户端
function applyPickup(room, p, loot) {
  if (loot === 'medkit') {
    p.medkits = (p.medkits || 0) + 1;
    // 与客户端 streakSupply(medkit) 同步补货，避免服务端库存先耗尽而误拒合法治疗
    if (!p.healStock) p.healStock = healStockInit();
    p.healStock.medkit = (p.healStock.medkit || 0) + 1;
  }
  else if (loot === 'grenade') p.nadeBonus = (p.nadeBonus || 0) + 1;
  else if (loot === 'armor') { p.armor = Math.min(150, p.armor + 50); p.bonusArmor = 1; }
  const c = clients.get(p.cid);
  if (c) {
    try {
      c.send({ t: 'streakSupply', loot, medkits: p.medkits || 0, nadeBonus: p.nadeBonus || 0, armor: p.armor });
    } catch (e) { }
  }
}
// 引擎 hooks：把纯逻辑 StreakEngine 接到本房间的真实广播/伤害/敌情/拾取
function makeStreakHooks(room) {
  return {
    now: () => Date.now(),
    rng: Math.random,
    broadcast: (m) => room.broadcast(m),
    damage: (pid, amount, attackerId, weapon) => {
      const target = room.players.get(pid);
      const attacker = room.players.get(attackerId);
      if (!target || target.dead || !attacker || !target.cid) return false;
      if (target.team === attacker.team) return false; // 友伤关闭（双保险）
      if (Date.now() - (target.spawnAt || 0) < 1500) return false; // 出生无敌
      applyDamage(room, target, amount, attacker, weapon, false, true); // noStreak=true：不连锁生成新奖励
      return true;
    },
    enemies: (ownerId, team, x, z, radius) => {
      const out = [];
      for (const p of room.players.values()) {
        if (p.dead || !p.cid || p.team === team) continue; // 友伤关闭
        if (Math.hypot(p.x - x, p.z - z) <= radius + 2) out.push(p);
      }
      return out;
    },
    player: (id) => room.players.get(id) || null,
    isIndoor: (x, z) => isIndoorBlocker(x, z),
    pickup: (ownerId, loot) => {
      const p = room.players.get(ownerId);
      if (!p || p.dead) return false;
      applyPickup(room, p, loot);
      return true;
    },
  };
}
// 达标即自动生成实质效果（服务器权威）；客户端 streakActivate 仅补横幅，不重复生成
function fireStreak(room, p, tier) {
  if (!room.streaks || STREAK_TIERS.indexOf(tier) < 0) return;
  let x = p.x, z = p.z;
  if (tier === 7) { // 精准空袭落点取最近敌人
    const tgt = nearestEnemy(room, p);
    if (tgt) { x = tgt.x; z = tgt.z; }
  }
  room.streaks.spawn(tier, p, x, z);
  p.streakActivations = (p.streakActivations || 0) + 1;
  room.broadcast({ t: 'streakFire', tier, id: p.id, by: p.name, x, z });
}
// ---------- B9 连杀奖励（批次 3 接入权威引擎） ----------
function checkStreak(room, p) {
  const s = p.streak || 0;
  const next = STREAK_TIERS.find(t => t > s) || 10;
  room.broadcast({ t: 'streakState', id: p.id, streak: s, next });
  if (STREAK_TIERS.indexOf(s) >= 0) {
    room.broadcast({ t: 'streakUnlock', id: p.id, tier: s, by: p.name });
    if (!p._autoTiers) p._autoTiers = {};
    if (room.streaks && !p._autoTiers[s]) { p._autoTiers[s] = 1; fireStreak(room, p, s); }
  }
}

// ---------- D3 第 12 章：服务端累计每玩家战绩并在 matchEnd 下发 stats ----------
function buildMatchStats(room, winTeam) {
  const players = [];
  let mvp = null;
  for (const p of room.players.values()) {
    const shots = p.shots || 0, hits = p.hits || 0, kills = p.kills || 0;
    const st = {
      id: p.id, name: p.name, team: p.team,
      kills, deaths: p.deaths || 0,
      headshots: p.headshots || 0,
      damage: Math.round(p.damage || 0),
      shots, hits,
      accuracy: shots ? hits / shots : 0,
      headshotRate: kills ? (p.headshots || 0) / kills : 0,
      streakBest: p.bestStreak || 0,
      streakActivations: p.streakActivations || 0,
    };
    players.push(st);
    if (!mvp || st.kills > mvp.kills || (st.kills === mvp.kills && st.damage > mvp.damage)) mvp = st;
  }
  return {
    players,
    mvp: mvp ? { id: mvp.id, name: mvp.name, kills: mvp.kills, deaths: mvp.deaths, damage: mvp.damage } : null,
    winTeam,
    duration: Math.max(0, Math.round((Date.now() - (room.meta.round.startedAt || Date.now())) / 1000)),
    target: KILL_TARGET,
  };
}

// ---------- 消息处理 ----------
function handleMessage(room, p, m) {
  p.lastSeen = Date.now();
  // 已被超时误踢的玩家（后台标签页返回等场景）自动重新入房
  if (!room.players.has(p.id)) {
    p.dead = true; p.hp = 100; p.armor = 100;
    p.respawnAt = Date.now() + 500;
    room.players.set(p.id, p);
    room.broadcast({ t: 'join', p: { id: p.id, name: p.name, team: p.team } });
    startTick(room);
  }
  switch (m.t) {
    case 'ping': {
      p.ping = Math.min(999, m.v | 0);
      const c = clients.get(p.cid);
      // D7：pong 回带序号 s，客户端据此统计丢包率
      if (c) { try { c.send({ t: 'pong', v: p.ping, s: m.s }); } catch (e) { } }
      break;
    }
    case 'resync': {
      const c = clients.get(p.cid);
      if (c) { try { c.send({ t: 'sync', id: p.id, players: playerBrief(room, p) }); } catch (e) { } }
      break;
    }
    case 'pos': {
      if (p.dead) break;
      let nx = clampN(m.x, -MAP_BOUNDS.x, MAP_BOUNDS.x);
      let nz = clampN(m.z, -MAP_BOUNDS.z, MAP_BOUNDS.z);
      const now = Date.now();
      const dtS = Math.min(1, Math.max(0.001, (now - (p.lastPosAt || now)) / 1000));
      const step = Math.hypot(nx - p.x, nz - p.z);
      const SPEED_CAP = 9; // run 5.2 + 冲刺/斜坡余量
      if (step / dtS > SPEED_CAP * 1.6 && now - (p.spawnAt || 0) > 1500) {
        logAnomaly('speed', `${p.id} ${(step / dtS).toFixed(1)}m/s`);
        const k = (SPEED_CAP * dtS) / (step || 1);
        nx = p.x + (nx - p.x) * k; nz = p.z + (nz - p.z) * k;
      }
      p.lastPosAt = now;
      p.x = nx; p.y = clampN(m.y, -2, 30); p.z = nz; // Y 不钳死，跳跃不被拉回
      p.yaw = clampN(m.yaw, -Math.PI, Math.PI);
      p.pitch = clampN(m.pitch, -1.55, 1.55);
      p.flags = (m.f | 0) & 15;
      p.weapon = WEAPONS.has(m.w) ? m.w : p.weapon;
      break;
    }
    case 'shot': {
      const now = Date.now();
      p.shotTimes.push(now);
      while (p.shotTimes.length && now - p.shotTimes[0] > 1000) p.shotTimes.shift();
      if (p.shotTimes.length > 22) logAnomaly('rof', `${p.id} ${p.shotTimes.length}/s`);
      p.shots = (p.shots || 0) + 1; // D3 战绩：发射数
      // P0-1：记录最近一次开火，hit 必须绑定 350ms 内且同武器的 shot（shot 消息无 seq，用发射序号兜底）
      p.lastShotAt = now; p.lastShotW = m.w;
      p.lastShotSeq = isFiniteNum(m.seq) ? m.seq : (p.shots || 0);
      // P0-3：一次挥刀 shot 只绑定一次 knife 命中；客户端 net.js 批量队列里 knife 在前、shot 在后，
      // 故若已暂存待绑定命中，则在此补结算（跨批最多 250ms，超时由 tick 丢弃）。
      if (m.w === 'knife') {
        p.knifeShotAt = now; p.knifeShotConsumed = false;
        if (p.pendingKnife && now - p.pendingKnife.at <= 250) {
          const k = p.pendingKnife; p.pendingKnife = null; p.knifeShotConsumed = true;
          settleKnife(room, p, k.tg, k.dmg);
        }
      }
      // D2：后坐权威数值由服务端校验（客户端 shot 上报 rc:{v,h}，防伪造大幅压枪）
      if (BALL_LOGIC && m.rc) {
        const vr = BALL_LOGIC.validateShot({ wid: m.w, recoil: m.rc });
        if (vr.reasons.indexOf('recoil') >= 0) logAnomaly('recoil', `${p.id} ${m.w}`);
      }
      room.broadcast({ t: 'shot', id: p.id, o: [r2(m.o[0]), r2(m.o[1]), r2(m.o[2])], d: [r2(m.d[0]), r2(m.d[1]), r2(m.d[2])], w: m.w }, p.cid);
      break;
    }
    case 'hit': {
      if (p.dead) break;
      const target = room.players.get(m.tg);
      if (!target || target.dead || target.team === p.team) break;
      const dist = Math.hypot(target.x - p.x, target.z - p.z);
      const wDef = WEAPON_DEFS[m.w] || WEAPON_DEFS.ak47;
      const now = Date.now();
      if (now - (p.lastHitAt || 0) < 25) { logAnomaly('hit-rate', p.id); break; }
      p.lastHitAt = now;
      if (now - (target.spawnAt || 0) < 1500) break; // B10 1.5s 出生无敌
      if (dist > wDef.range + 8) { logAnomaly('hit-range', `${p.id} ${dist.toFixed(1)}m`); break; }
      // D2：命中木板/薄铁皮穿透时，伤害上限按 40% 衰减（x0.6）；不可穿透材质不允许命中后方目标
      let maxDmg = wDef.maxDmg;
      if (BALL_LOGIC && m.pen) {
        const f = BALL_LOGIC.penetrationFactor(m.pen);
        if (f <= 0) { logAnomaly('pen-block', `${p.id} ${m.pen}`); break; }
        maxDmg = Math.max(1, Math.round(wDef.maxDmg * f));
      }
      // ---- P0-1 三重校验（纯服务端单边；客户端 hit 字段 t/tg/dmg/hs/w/pen/seq 不变）----
      // 1) 归属 shot：最近 350ms 内、且最近 shot 的武器与 m.w 一致
      if (!(p.lastShotAt && now - p.lastShotAt < 350 && p.lastShotW === m.w)) {
        logAnomaly('hit-noshot', `${p.id} ${m.w}`); break;
      }
      // 2) LOS：复用现有 BLOCKERS / segmentBlocked，隔墙命中直接丢弃（y 取胸部高度 +1.2）
      if (segmentBlocked(p.x, p.y + 1.2, p.z, target.x, target.y + 1.2, target.z)) {
        logAnomaly('hit-los', `${p.id} -> ${target.id}`); break;
      }
      // 3) RPM：两次「有效 hit」间隔不得小于 60000/rpm*0.75（保留原 25ms 短间隔校验）
      const minGap = 60000 / (wDef.rpm || 600) * 0.75;
      if (p.lastHitOkAt && now - p.lastHitOkAt < minGap) {
        logAnomaly('hit-rpm', `${p.id} ${m.w} ${(now - p.lastHitOkAt).toFixed(0)}ms < ${minGap.toFixed(0)}ms`); break;
      }
      p.lastHitOkAt = now; // 仅通过全部校验的有效命中才推进 RPM 基准
      if (+m.dmg > maxDmg + 1) logAnomaly('hit-dmg', `${p.id} ${m.dmg} > ${maxDmg}`);
      // P0-4：上界 200 → 300，使 awm 115×2.5=288 爆头不被 clamp 截断（仍受 maxDmg 约束）
      let dmg = Math.min(maxDmg, clampN(m.dmg, 1, 300));
      // D3 战绩：通过全部校验的有效命中才累计
      p.hits = (p.hits || 0) + 1;
      p.damage = (p.damage || 0) + dmg;
      if (m.hs) p.headshots = (p.headshots || 0) + 1;
      applyDamage(room, target, dmg, p, m.w, !!m.hs);
      break;
    }
    case 'knife': {
      if (p.dead) break;
      const target = room.players.get(m.tg);
      if (!target || target.dead || target.team === p.team) break;
      const dist = Math.hypot(target.x - p.x, target.z - p.z);
      // P0-3/§3：近战距离与 src/weapons.js 对齐到 2.5（原 3.2）
      if (dist > WEAPON_DEFS.knife.range) { logAnomaly('knife-range', `${p.id} ${dist.toFixed(1)}m`); break; }
      const now = Date.now();
      // P0-3：120ms 挥刀间隔，杜绝一帧连发多刀无限连杀
      if (now - (p.lastKnifeAt || 0) < 120) { logAnomaly('knife-rate', `${p.id} ${now - (p.lastKnifeAt || 0)}ms`); break; }
      p.lastKnifeAt = now;
      const dmg = Math.min(90, clampN(m.dmg, 10, 90));
      // P0-3 命中绑定：一次挥刀 shot(w='knife') 只结算一次命中。兼容两种到达时序：
      //   shot 先到（350ms 内且未消费）→ 直接绑定；knife 先到 → 暂存 pending 等 shot 补结算。
      //   未补发 shot 的 knife 永不结算（防凭空造刀伤），pending 由 tick 在 300ms 后清理。
      if (p.knifeShotAt && now - p.knifeShotAt < 350 && !p.knifeShotConsumed) {
        p.knifeShotConsumed = true;
        settleKnife(room, p, target.id, dmg);
      } else {
        p.pendingKnife = { tg: target.id, dmg, at: now };
      }
      break;
    }
    case 'grenade': {
      // P0-2 §2.2：登记服务端手雷实体，广播给他人时带 nid（客户端 T2 同源约定）
      if (!room.nades) room.nades = [];
      const rawFuse = m.fuse | 0;
      const fuse = clampN(rawFuse, 500, 5000);
      const nid = isFiniteNum(m.nid) ? (m.nid | 0) : 0;
      // 同一 (owner, nid) 幂等去重：网络重传/重复上报不重复登记实体
      if (room.nades.some((n) => n.owner === p.id && n.nid === nid)) break;
      const o = [r2(m.o[0]), r2(m.o[1]), r2(m.o[2])];
      const v = [r2(m.v[0]), r2(m.v[1]), r2(m.v[2])];
      // 手中温雷（inHand）上报 fuse≈0：承认已燃烧时间，把 at 回拨到刚好满足引信时间窗，
      // 否则 clamp 到 500ms 后紧随其后的 boom 会被「now-at >= fuse-200」误杀（契约矛盾补偿）。
      // 正常引信（rawFuse>=500）不补偿，仍受时间窗保护。
      const cooked = rawFuse < 500 ? Math.max(500 - Math.max(0, rawFuse), fuse - 200) : 0;
      room.nades.push({ nid, owner: p.id, o, v, fuse, at: Date.now() - cooked, settled: false });
      room.broadcast({ t: 'grenade', id: p.id, o, v, fuse, nid }, p.cid);
      break;
    }
    case 'boom': {
      // P0-2 §2.2 boom 实体化：无投掷实体连发 boom 的核心防线
      if (!room.nades) room.nades = [];
      const nid = isFiniteNum(m.nid) ? (m.nid | 0) : 0;
      const n = room.nades.find((q) => q.owner === p.id && q.nid === nid);
      if (!n || n.settled) { logAnomaly('boom-noentity', `${p.id} ${nid}`); break; } // 不存在/owner 不符/已结算
      const now = Date.now();
      if (now - n.at < n.fuse - 200) { logAnomaly('boom-fuse', `${p.id} ${nid}`); break; } // 引信时间窗（200ms 时钟误差）
      let bx = clampN(m.x, -MAP_BOUNDS.x, MAP_BOUNDS.x), by = clampN(m.y, -2, 30), bz = clampN(m.z, -MAP_BOUNDS.z, MAP_BOUNDS.z);
      // R1/§6：超出物理可达球只钳回圆边界并记异常，不 break、不丢弃（理由见 clampNadeReach）；
      // 继续用钳制后的坐标走 settled + settleBoom，客户端零改动、视觉与伤害一致。by 仍 clamp(-2,30)。
      const reach = clampNadeReach(n, bx, bz);
      if (reach.clamped) {
        bx = reach.x; bz = reach.z;
        logAnomaly('boom-pos-clamp', `${p.id} ${nid} ${reach.d.toFixed(1)}m`);
      }
      n.settled = true;
      settleBoom(room, p, bx, by, bz, nid, p.cid); // 用钳制后的上报坐标结算，广播带 nid
      break;
    }
    case 'leaveServer': {
      // 主动退出对局：房主 → 立即解散并广播；普通玩家 → 正常移除（幂等）
      if (room.meta.ownerPid === p.id && !room.meta.classic) {
        dissolveServer(room, '房主已退出对局，服务器解散');
      } else {
        removePlayer(room, p, 'leave');
      }
      break;
    }
    case 'setAtmo': {
      // B3 房主对局内切换氛围：仅房主可改（防伪造），全服广播
      if (room.meta.ownerPid !== p.id) { logAnomaly('fake-owner-setAtmo', p.id); break; }
      const a = ATMO_VALUES.indexOf(m.atmo) >= 0 ? m.atmo : 'day';
      room.meta.atmo = a;
      room.broadcast({ t: 'atmo', atmo: a, by: p.name });
      break;
    }
    case 'heal': {
      // B8 治疗：校验读条时长与物品，权威回血/清状态
      if (p.dead) break;
      const it = MEDIC_ITEMS[m.item];
      if (!it) { logAnomaly('heal-item', m.item); break; }
      const dt = Number(m.dt) || 0;
      if (dt < it.time * 0.75) { logAnomaly('fast-heal', `${p.id} ${m.item} ${dt}`); break; }
      // P0-3：dt 上界 = it.time*1.6，拒绝 dt=9999 之类伪造读条无限回血
      if (dt > it.time * 1.6) { logAnomaly('heal-time', `${p.id} ${m.item} ${dt} > ${(it.time * 1.6).toFixed(2)}`); break; }
      // P0-3：库存按 MEDIC_ITEMS.carry 校验（服务端权威计数，与客户端 medicInventory 同步）
      if (!p.healStock) p.healStock = healStockInit();
      if ((p.healStock[m.item] || 0) <= 0) { logAnomaly('heal-stock', `${p.id} ${m.item}`); break; }
      p.healStock[m.item] -= 1;
      p.hp = Math.min(100, p.hp + (it.hp || 0));
      if (it.stopBleed) p.bleeding = false;
      if (it.fixFracture || it.splint) p.fracture = false;
      if (it.painkiller) p.painUntil = Date.now() + 120000;
      // v1.3.2 权威部位修复（治疗映射与 src/medics.js healBody 同一份逻辑）：
      // 绷带类修一个 injured、医疗包清全部 injured、手术包清全部 fracture、夹板修一个腿/臂 fracture、止痛药不动部位
      if (MEDIC_LOGIC && p.bodyState) MEDIC_LOGIC.healBody(p.bodyState, m.item);
      const c = clients.get(p.cid);
      if (c) { try { c.send({ t: 'healOk', hp: p.hp, item: m.item }); } catch (e) { } }
      room.broadcast({ t: 'healed', id: p.id, hp: p.hp, item: m.item }, p.cid);
      break;
    }
    case 'streakActivate': {
      // D1：达标已由 checkStreak 自动生成权威实体；手动呼叫补一次（去重），已生成则仅补横幅
      const s = p.streak || 0;
      const tier = [...STREAK_TIERS].reverse().find(t => s >= t);
      if (!tier) break;
      if (!p._autoTiers) p._autoTiers = {};
      if (room.streaks && !p._autoTiers[tier]) { p._autoTiers[tier] = 1; fireStreak(room, p, tier); }
      else room.broadcast({ t: 'streakFire', tier, id: p.id, by: p.name, x: p.x, y: p.y, z: p.z });
      break;
    }
    case 'rematch': {
      // D3：结算面板"再来一局"立即开新局（与 10s 自动 newRound 幂等；非结算期忽略）
      startNewRound(room);
      break;
    }
    case 'chat': {
      const now = Date.now();
      if (now - (p.lastChatAt || 0) < 400) { logAnomaly('chat-flood', p.id); break; }
      p.lastChatAt = now;
      const text = cleanText(m.text || '', 80).replace(/[<>]/g, '');
      if (text) room.broadcast({ t: 'chat', from: p.name, id: p.id, text });
      break;
    }
  }
}

function applyDamage(room, target, dmg, attacker, weapon, headshot, noStreak) {
  target.lastDamageAt = Date.now(); // B8 受击打断脱战回血
  let toArmor = Math.min(target.armor, Math.round(dmg * 0.5));
  target.armor -= toArmor;
  const toHp = dmg - toArmor;
  target.hp -= toHp;
  // 状态：受伤疼痛；大伤害概率流血/骨折（B8）
  target.painUntil = Date.now() + 8000;
  if (dmg >= 25 && Math.random() < 0.25) target.bleeding = true;
  if (dmg >= 60) target.fracture = true;
  // v1.3.2 部位伤害：权威生成 part 并落库，随 dmg 消息下发（旧客户端无 part 字段也不报错）
  let part = 'chest';
  if (MEDIC_LOGIC) {
    part = MEDIC_LOGIC.pickBodyPart(!!headshot);
    MEDIC_LOGIC.applyBodyDamage(target.bodyState, part, dmg, !!headshot);
  }
  const c = clients.get(target.cid);
  if (c) { try { c.send({ t: 'dmg', amt: dmg, from: attacker.id, hp: Math.max(0, target.hp), x: attacker.x, z: attacker.z, bleed: target.bleeding ? 1 : 0, frac: target.fracture ? 1 : 0, pain: 1, part }); } catch (e) { } }
  if (target.hp <= 0) {
    target.hp = 0; target.dead = true; target.respawnAt = Date.now() + 3000; target.deaths++;
    target.streak = 0;
    target.bleeding = false; target.fracture = false;
    if (MEDIC_LOGIC) target.bodyState = MEDIC_LOGIC.createBodyState(); // v1.3.2 死亡重置部位
    if (attacker !== target) {
      attacker.kills++;
      const rd = room.meta.round;
      if (rd && !rd.ended) {
        if (attacker.team === 'GR') rd.gr++; else rd.bl++;
        if (rd[attacker.team === 'GR' ? 'gr' : 'bl'] >= KILL_TARGET) endRound(room, attacker.team, 'score');
      }
      attacker.streak = (attacker.streak || 0) + 1;
      attacker.bestStreak = Math.max(attacker.bestStreak || 0, attacker.streak);
      // noStreak：连杀奖励造成的击杀计入分数/K数，但不再连锁解锁新奖励（防无限连锁）
      if (!noStreak) checkStreak(room, attacker);
    }
    room.broadcast({ t: 'kill', k: attacker.id, kname: attacker.name, v: target.id, vname: target.name, w: weapon, hs: headshot ? 1 : 0 });
  } else {
    room.broadcast({ t: 'hitev', v: target.id, amt: dmg, by: attacker.id, hs: headshot ? 1 : 0 }, clients.get(target.cid) ? target.cid : undefined);
  }
}

function clampN(v, a, b) { v = +v; if (!isFinite(v)) return a; return v < a ? a : v > b ? b : v; }
function r2(v) { return Math.round(v * 100) / 100; }

// rpm 与 src/weapons.js 同源抄取（本轮不引入 shared/ 目录，仅补阻断项；其余漂移留阶段 B）
// P0-4：awm.maxDmg 140 → 300，使 115×2.5=288 爆头不被截断（50% 护甲吸收不变）
// P0-3/§3：knife.range 3.2 → 2.5，与 src/weapons.js 的 range 对齐
const WEAPON_DEFS = {
  ak47: { range: 120, maxDmg: 100, rpm: 600 }, m4a1: { range: 120, maxDmg: 90, rpm: 700 },
  awm: { range: 200, maxDmg: 300, rpm: 48 }, mp5: { range: 80, maxDmg: 55, rpm: 830 },
  knife: { range: 2.5, maxDmg: 90, rpm: 110 }, pistol: { range: 90, maxDmg: 60, rpm: 300 },
  grenade: { range: 0, maxDmg: 0, rpm: 0 },
};
const WEAPONS = new Set(Object.keys(WEAPON_DEFS));

// B8 服务端治疗物品表：time/hp 与 src/medics.js 一致；carry 同源（库存权威校验用）
const MEDIC_ITEMS = {
  bandage: { time: 2.0, hp: 0, stopBleed: 1, carry: 4 },
  field_bandage: { time: 2.5, hp: 0, stopBleed: 1, carry: 3 },
  tourniquet: { time: 1.5, hp: 0, stopBleed: 1, carry: 2 },
  firstaid: { time: 3.0, hp: 30, stopBleed: 1, carry: 3 },
  medkit: { time: 6.0, hp: 60, carry: 2 },
  surgical: { time: 8.0, hp: 0, fixFracture: 1, carry: 1 },
  splint: { time: 3.0, hp: 0, splint: 1, carry: 2 },
  painkiller: { time: 2.0, hp: 0, painkiller: 1, carry: 2 },
};
// 与客户端 game.js medicInventory 初值一致：按 carry 满额，跨重生/新局不重置，空投 medkit +1
function healStockInit() {
  const s = {};
  for (const k in MEDIC_ITEMS) s[k] = MEDIC_ITEMS[k].carry;
  return s;
}

// ---------- P0-2 手雷实体辅助（服务端权威） ----------
// R1/§6：物理可达球内软钳制（替换原「与粗预测落点 >4m 即丢弃」硬校验）。
// 根因：服务端 predictNadeLanding 是 o+v·t+g 的无反弹粗预测，而客户端 _updateNades 有地面反弹
// (v.x/z *= 0.72) 与撞墙反弹 (×0.45)，两者落点本就差十几米（典型 2.6s/15m/s：粗预测 ~39m、
// 实际 ~20m），硬校验会误杀所有正常投掷。P0-2 四件核心防线（实体登记 / owner 归属 / 引信时间窗 /
// settled 幂等）已足够，钳制只保留「伪造坐标无法远程空爆」的能力（伤害半径 7m）。
// maxR = 水平初速 × 引信时间 + 6m 余量（覆盖上抛/低抛/数值误差）；d > maxR 时按 k = maxR/d
// 把 (bx,bz) 钳回以投掷点 n.o 为圆心、maxR 为半径的圆边界，不丢弃、继续结算。
function clampNadeReach(n, bx, bz) {
  const maxR = Math.hypot(n.v[0], n.v[2]) * (n.fuse / 1000) + 6;
  const dx = bx - n.o[0], dz = bz - n.o[2];
  const d = Math.hypot(dx, dz);
  if (d <= maxR) return { x: bx, z: bz, d, clamped: false }; // maxR ≥ 6，d=0 时不会除零
  const k = maxR / d;
  return { x: n.o[0] + dx * k, z: n.o[2] + dz * k, d, clamped: true };
}
// 粗预测落点：o + v*t，含重力（g=16 与 src/game.js 手雷积分一致）；y 钳到地面，落地后不再下沉。
// 注意：不含墙/地面反弹（客户端物理含），仅用于 tick 哑弹兜底，且落点须先经 clampNadeReach 钳制；
// 不再作为「>4m 即丢弃」的判据（见上方 R1 说明）。
function predictNadeLanding(n) {
  const t = n.fuse / 1000;
  const x = n.o[0] + n.v[0] * t;
  const z = n.o[2] + n.v[2] * t;
  const y = Math.max(0, n.o[1] + n.v[1] * t - 0.5 * 16 * t * t);
  return {
    x: clampN(x, -MAP_BOUNDS.x, MAP_BOUNDS.x),
    y: clampN(y, -2, 30),
    z: clampN(z, -MAP_BOUNDS.z, MAP_BOUNDS.z),
  };
}
// 爆炸结算：自伤保留、友伤关闭、出生无敌、wallFactor 衰减全部沿用原 boom 逻辑。
// 坐标由调用方给出（case boom 用「校验后的上报坐标」，tick 兜底用预测落点），广播带 nid。
function settleBoom(room, owner, bx, by, bz, nid, excludeCid) {
  room.broadcast({ t: 'boom', x: bx, y: by, z: bz, id: owner.id, nid }, excludeCid);
  for (const q of room.players.values()) {
    if (q.dead) continue;
    if (Date.now() - (q.spawnAt || 0) < 1500) continue; // B10 1.5s 出生无敌
    const isSelf = q.id === owner.id;
    if (!isSelf && q.team === owner.team) continue; // 团队竞技友伤关闭；自伤保留（系数 1.0）
    const d = Math.hypot(q.x - bx, (q.y + 0.9) - by, q.z - bz);
    if (d < 7) {
      const wall = wallFactor(bx, by, bz, q.x, q.y + 0.9, q.z);
      const dmg = grenadeDamage(d, wall);
      if (dmg > 0) applyDamage(room, q, dmg, owner, 'grenade', false);
    }
  }
}
// P0-3 军刀命中绑定：真正结算伤害的唯一入口（case knife 与 case shot(w='knife') 共用）
function settleKnife(room, p, tg, dmg) {
  const target = room.players.get(tg);
  if (!target || target.dead || target.team === p.team) return;
  if (Math.hypot(target.x - p.x, target.z - p.z) > WEAPON_DEFS.knife.range) return;
  applyDamage(room, target, dmg, p, 'knife', false);
}

// ---------- 畸形帧 schema 校验（字段类型/范围；逐条 try/catch 在主分发处） ----------
const KNOWN_T = new Set([
  'join', 'quick', 'ping', 'resync', 'pos', 'shot', 'hit', 'knife', 'grenade', 'boom',
  'leaveServer', 'setAtmo', 'heal', 'streakActivate', 'rematch', 'chat',
]);
function isFiniteNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function isVec3(v) { return Array.isArray(v) && v.length === 3 && v.every(isFiniteNum); }
function inRange(v, a, b) { return isFiniteNum(v) && v >= a && v <= b; }
function validFrame(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  if (typeof m.t !== 'string' || m.t.length > 24 || !KNOWN_T.has(m.t)) return false;
  const big3 = (v) => isVec3(v) && v.every((c) => inRange(c, -1000, 1000));
  switch (m.t) {
    case 'ping': return m.v === undefined || isFiniteNum(m.v);
    case 'pos':
      return ['x', 'y', 'z', 'yaw', 'pitch'].every((k) => m[k] === undefined || inRange(m[k], -1000, 1000)) &&
        (m.w === undefined || typeof m.w === 'string') && (m.f === undefined || isFiniteNum(m.f));
    case 'shot':
      return big3(m.o) && big3(m.d) && typeof m.w === 'string' && m.w.length <= 24 &&
        (m.rc === undefined || (m.rc && typeof m.rc === 'object' &&
          (m.rc.v === undefined || isFiniteNum(m.rc.v)) && (m.rc.h === undefined || isFiniteNum(m.rc.h))));
    case 'hit':
      return (isFiniteNum(m.tg) || typeof m.tg === 'string') &&
        (m.dmg === undefined || inRange(m.dmg, 0, 1000)) && (m.w === undefined || typeof m.w === 'string');
    case 'knife':
      return (isFiniteNum(m.tg) || typeof m.tg === 'string') && (m.dmg === undefined || inRange(m.dmg, 0, 1000));
    case 'grenade':
      return big3(m.o) && big3(m.v) && (m.fuse === undefined || inRange(m.fuse, 0, 10000)) &&
        (m.nid === undefined || inRange(m.nid, 0, 1e9));
    case 'boom':
      return ['x', 'y', 'z'].every((k) => inRange(m[k], -1000, 1000)) &&
        (m.nid === undefined || inRange(m.nid, 0, 1e9));
    case 'heal':
      return typeof m.item === 'string' && m.item.length <= 32 && (m.dt === undefined || inRange(m.dt, 0, 10000));
    case 'chat': return m.text === undefined || typeof m.text === 'string';
    case 'setAtmo': return m.atmo === undefined || typeof m.atmo === 'string';
    case 'join': case 'quick': return m.name === undefined || typeof m.name === 'string';
    default: return true; // resync / leaveServer / streakActivate / rematch 等无字段消息
  }
}

// ---------- 通道 1: WebSocket ----------
const server = http.createServer(app);
// P1-2：端口占用必须显式中文提示并 exit(1)，否则 start.sh 误判启动成功、留下僵尸进程。
// 关键顺序：必须在 new WebSocketServer 之前注册。ws 构造时会给 http server 追加
// `error: this.emit.bind(this, 'error')` 转发监听器（ws/lib/websocket-server.js）；wss 若无
// 'error' 监听器，EventEmitter.emit('error') 会同步 throw，截断排在它之后的监听器调用链，
// 使本 handler 永不执行、异常被全局 uncaughtException 吞掉，进程靠全局 setInterval 存活。
let portFatal = false;
function handleServerError(e) {
  if (e && e.code === 'EADDRINUSE') {
    if (portFatal) return; // server / wss 两条链路可能转发同一错误，避免重复提示与重复 exit
    portFatal = true;
    console.error(`[CF-Online] 端口 ${PORT} 已被占用，请换端口：PORT=3001 npm start`);
    process.exit(1);
    return;
  }
  // 其它类型的 server error 一律留痕，绝不静默吞掉
  console.error('[CF-Online] 服务器错误：', e && e.code, e && e.message);
}
server.on('error', handleServerError); // 首个监听器：EADDRINUSE 时最先打印中文提示并退出
let wss = null;
try {
  const { WebSocketServer } = require('ws');
  wss = new WebSocketServer({ server, path: '/ws' });
  // P1-2 兜底：给 wss 补 'error' 监听器，使 ws 的 server→wss 转发不再因无监听器同步 throw
  // 而截断调用链；万一转发链先到达也能给出中文提示 + exit(1)，其它错误照常留痕。
  wss.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') { if (!portFatal) handleServerError(e); return; }
    console.error('[CF-Online] WebSocket 服务器错误：', e && e.code, e && e.message);
  });
  wss.on('connection', (ws) => {
    let cid = null, room = null, p = null;
    ws.on('message', (buf) => {
      let msgs;
      try { msgs = JSON.parse(buf.toString()); } catch (e) { countFrameError('bad-json', e.message); return; }
      if (!Array.isArray(msgs)) msgs = [msgs];
      // 逐条 try/catch：单条畸形帧/异常只影响该帧，绝不断开连接；异常计数进 /admin
      for (const m of msgs) {
        try {
          if (!validFrame(m)) { countFrameError('bad-frame', m && typeof m === 'object' ? String(m.t) : typeof m); continue; }
          if (m.t === 'join' || m.t === 'quick') {
            if (p) continue;
            if (m.t === 'quick') m.quick = 1;
            const r = joinRoom(m);
            if (r.error) { try { ws.send(JSON.stringify({ t: 'err', msg: r.error })); } catch (e) { } continue; }
            room = r.room; p = r.p; p.cid = cid = 'w' + crypto.randomBytes(6).toString('hex');
            p.lastSeen = Date.now(); p.detachedAt = 0; p.lastPosAt = Date.now();
            clients.set(cid, { send: (o) => ws.send(JSON.stringify(o)), transport: 'ws', ws });
            const others = playerBrief(room, p);
            const spawn = r.rejoined ? [p.x, p.y, p.z] : spawnPos(room, p.team);
            try {
              ws.send(JSON.stringify({
                t: 'welcome', id: p.id, room: room.name, players: others, spawn,
                token: p.rejoinToken, re: r.rejoined ? 1 : 0,
                kills: p.kills, deaths: p.deaths, team: p.team,
                isOwner: room.meta.ownerPid === p.id ? 1 : 0,
                serverName: room.meta.name,
                atmo: room.meta.atmo || 'day',
                // D3：对局剩余时间与目标分数由服务端下发，客户端 setMatchClock 权威显示
                roundEndsAt: room.meta.round.startedAt + ROUND_MS, target: KILL_TARGET,
              }));
            } catch (e) { }
            room.broadcast({ t: 'join', p: { id: p.id, name: p.name, team: p.team } }, cid);
          } else if (room && p) handleMessage(room, p, m);
        } catch (e) { countFrameError('msg-exception', e && e.message); }
      }
    });
    ws.on('close', () => { if (cid) clients.delete(cid); if (room && p) detachPlayer(room, p, 'ws-close'); });
    ws.on('error', () => { });
  });
} catch (e) { console.error('WS init failed:', e.message); }

// ---------- 通道 2: SSE + POST（降级） ----------
app.post('/api/join', (req, res) => {
  const r = joinRoom(req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  const cid = 'h' + crypto.randomBytes(6).toString('hex');
  const token = r.p.rejoinToken;
  r.p.cid = cid;
  r.p.lastSeen = Date.now(); r.p.detachedAt = 0; r.p.lastPosAt = Date.now();
  clients.set(cid, { send: null, token, room: r.room, p: r.p, sse: null, queue: [], transport: 'sse' });
  if (r.rejoined) r.p.detachedRejoined = true;
  res.json({ cid, token, id: r.p.id, room: r.room.name, re: r.rejoined ? 1 : 0, kills: r.p.kills, deaths: r.p.deaths, atmo: r.room.meta.atmo || 'day' });
});

app.get('/api/stream', (req, res) => {
  const cid = req.query.cid, token = req.query.token;
  const c = clients.get(cid);
  if (!c || c.token !== token) return res.status(403).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive', 'X-Accel-Buffering': 'no',
  });
  res.write(':ok\n\n');
  c.send = (o) => { try { res.write('data:' + JSON.stringify(o) + '\n\n'); } catch (e) { } };
  c.sse = res;
  for (const q of c.queue.splice(0)) c.send(q);
  c.lastSeen = Date.now();
  if (c.p && c.room) {
    const p = c.p, room = c.room;
    const others = playerBrief(room, p);
    const rejoined = !!p.detachedRejoined;
    const spawn = rejoined ? [p.x, p.y, p.z] : spawnPos(room, p.team);
    c.send({
      t: 'welcome', id: p.id, room: room.name, players: others, spawn,
      token: p.rejoinToken, re: rejoined ? 1 : 0, kills: p.kills, deaths: p.deaths, team: p.team,
      isOwner: room.meta.ownerPid === p.id ? 1 : 0,
      serverName: room.meta.name,
      atmo: room.meta.atmo || 'day',
      roundEndsAt: c.room.meta.round.startedAt + ROUND_MS, target: KILL_TARGET,
    });
    p.detachedRejoined = false;
  }
  const hb = setInterval(() => { try { res.write(':hb\n\n'); c.lastSeen = Date.now(); } catch (e) { } }, 15000);
  req.on('close', () => {
    clearInterval(hb);
    clients.delete(cid);
    detachPlayer(c.room, c.p, 'sse-close');
  });
});

app.post('/api/msg', (req, res) => {
  const { cid, token } = req.body || {};
  const c = clients.get(cid);
  if (!c || c.token !== token) return res.status(403).json({ error: 'auth' });
  c.lastSeen = Date.now();
  const msgs = Array.isArray(req.body.msgs) ? req.body.msgs : [];
  // 与 WS 通道同一套防护：逐条 schema 校验 + try/catch，畸形帧不断连
  for (const m of msgs) {
    try {
      if (!validFrame(m)) { countFrameError('bad-frame', m && typeof m === 'object' ? String(m.t) : typeof m); continue; }
      handleMessage(c.room, c.p, m);
    } catch (e) { countFrameError('msg-exception', e && e.message); }
  }
  res.json({ ok: 1 });
});

// B2 sendBeacon / HTTP 兜底退服：幂等、永不 403 静默失败
// 兼容 application/json（express.json 已解析对象）与 text/plain（sendBeacon 字符串 Blob）
app.post('/api/leave', express.text({ type: () => true, limit: '16kb' }), (req, res) => {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  else if (Buffer.isBuffer(body)) { try { body = JSON.parse(body.toString()); } catch (e) { body = {}; } }
  if (!body || typeof body !== 'object') body = {};
  const token = body.token;
  let handled = 0;
  if (token) {
    for (const [name, room] of rooms) {
      let target = null;
      for (const q of room.players.values()) if (q.rejoinToken === token) { target = q; break; }
      if (!target) continue;
      handled = 1;
      if (room.meta.ownerPid === target.id && !room.meta.classic) dissolveServer(room, '房主已离开，服务器解散');
      else removePlayer(room, target, 'beacon-leave');
      break;
    }
  }
  res.json({ ok: 1, handled });
});

app.get('/api/rooms', (req, res) => {
  const list = [];
  for (const r of rooms.values()) {
    let bl = 0, gr = 0;
    for (const p of r.players.values()) p.team === 'BL' ? bl++ : gr++;
    list.push({ name: r.name, count: r.players.size, bl, gr });
  }
  res.json(list);
});

// 服务器实时列表：大厅每 2s 轮询刷新
app.get('/api/servers', (req, res) => {
  ensureClassic();
  const list = [];
  for (const r of rooms.values()) {
    const cnt = onlineCount(r); // 挂起待重连玩家不计入（需求 3.2）
    list.push({
      id: r.name,
      name: r.meta.name,
      owner: r.meta.owner || '系统',
      count: cnt,
      max: MAX_PLAYERS,
      status: cnt >= 2 ? 'playing' : 'waiting',
      classic: !!r.meta.classic,
      atmo: r.meta.atmo || 'day',
    });
  }
  list.sort((a, b) => (b.classic - a.classic) || (b.count - a.count));
  res.json(list);
});

// B15 /admin 简易运维面板（D8 增加异常日志下载端点；P0-6 收口鉴权 + 转义）
function isLoopback(ip) {
  return /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|localhost)$/i.test(String(ip || ''));
}
function adminGuard(req, res, next) {
  const token = process.env.ADMIN_TOKEN || '';
  // R6/§6 默认拒绝：未设置 ADMIN_TOKEN → /admin* 一律 401，不再按回环 IP 放行。
  // 线上有反向代理，req.socket.remoteAddress 恒为回环，旧 isLoopback 放行会让运维面板与
  // 异常日志下载端点在公网裸奔；X-Forwarded-For / X-Real-IP / req.ip 一律不参与鉴权。
  if (!token) { res.status(401).end('unauthorized'); return; }
  // 设置了 ADMIN_TOKEN：支持 X-Admin-Token / ?token= / Bearer，缺失或错误即 401（本地亦然）
  const given = req.get('x-admin-token') || (req.query && req.query.token) ||
    String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (given !== token) { res.status(401).end('unauthorized'); return; }
  next();
}
app.use('/admin', adminGuard); // 覆盖 /admin 与 /admin/anomaly.log
app.get('/admin', (req, res) => {
  let online = 0, dynamic = 0;
  for (const r of rooms.values()) { online += onlineCount(r); if (!r.meta.classic) dynamic++; }
  // htmlEsc 包裹所有动态字符串输出：房间名、氛围（夹角括号/引号全部实体化）
  const rows = [...rooms.values()].map(r => `<tr><td>${htmlEsc(cleanText(r.meta.name, 40))}</td><td>${r.meta.classic ? '经典常驻' : '动态'}</td><td>${onlineCount(r)}</td><td>${htmlEsc(r.meta.atmo || 'day')}</td></tr>`).join('');
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>运输船 Online 运维</title><style>body{background:#0b1018;color:#d6e3f2;font:14px system-ui;padding:24px}table{border-collapse:collapse;margin-top:16px}td,th{border:1px solid #2a3a52;padding:6px 14px}h1{color:#ffc887}a{color:#7fb2ff}</style><h1>运输船 Online · 运维面板</h1><div>房间数 ${rooms.size} · 动态服 ${dynamic}/10 · 在线真人 ${online} · 运行 ${Math.round(process.uptime())}s · 异常日志 ${anomalies.length} 条 · 畸形帧/处理异常 ${frameErrors} 条 · <a href="/admin/anomaly.log">下载异常日志 (anomaly.log)</a></div><table><tr><th>服务器</th><th>类型</th><th>在线</th><th>氛围</th></tr>${rows}</table>`);
});
// D8：异常日志下载（JSONL，每行一条；logs/ 为运行时目录，不进入 dist 打包产物）
app.get('/admin/anomaly.log', (req, res) => {
  res.type('text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="anomaly.log"');
  try {
    if (fs.existsSync(ANOMALY_LOG)) fs.createReadStream(ANOMALY_LOG).pipe(res);
    else res.end('(no anomalies recorded)\n');
  } catch (e) { res.status(500).end('read error'); }
});

// ---------- 启动 ----------
ensureClassic();
// R6/§6：未设置 ADMIN_TOKEN 时 /admin* 默认拒绝，启动即提示运维如何启用
if (!process.env.ADMIN_TOKEN) console.log('[CF-Online] 未设置 ADMIN_TOKEN，运维面板已禁用');
// P1-2 的 server.on('error') 已提前注册在 new WebSocketServer 之前（见通道 1 处），
// 确保 EADDRINUSE 时它是首个监听器，不会被 ws 的转发链截断。
server.listen(PORT, '0.0.0.0', () => console.log(`[CF-Online] listening on :${PORT}  ws=${!!wss}`));
process.on('uncaughtException', (e) => console.error('uncaught:', e.message));
process.on('unhandledRejection', (e) => console.error('unhandled:', e && e.message));
