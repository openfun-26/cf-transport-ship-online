/* 连杀奖励 Killstreak（v1.3.0 · 第 27 章）纯逻辑模块
 * 零依赖、零 import：5 档数据表 + 进度/解锁/死亡清零 + 服务器权威 StreakEngine。
 *
 * 批次 1 只广播事件没有实质伤害/AI；批次 3（本轮）补齐服务器权威：
 *   StreakEngine 是一份可被 server.js（CommonJS，用 esbuild.transformSync 载入）
 *   与 ESM 测试共同复用的确定性逻辑：通过注入 hooks 与宿主交互，自身不做任何 IO。
 *   - 3 杀 UAV 12s / 5 杀炸弹小飞机寻敌 90 伤害 / 3m / 6 杀空投补给落地拾取
 *   - 7 杀精准空袭红圈 3s 延迟 3 枚 x 120 / 10 杀攻击直升机 40s AI 扫射
 *   - 死亡清零、室内无效判定、友伤关闭、超时清理
 * 平衡数值全部来自 STREAKS 表，测试与服务端共用同一份。
 */

export const STREAKS = {
  3:  { id: 3,  key: 'uav',       name: '无人侦察机 UAV', icon: 'uav',       duration: 12, damage: 0,   radius: 0, desc: '12 秒雷达显示所有敌人位置' },
  5:  { id: 5,  key: 'bomber',    name: '炸弹小飞机',     icon: 'airstrike', duration: 9,  damage: 90,  radius: 3, desc: '自动寻敌撞击爆炸 90 伤害 / 3m' },
  6:  { id: 6,  key: 'airdrop',   name: '空投补给',       icon: 'airdrop',   duration: 26, damage: 0,   radius: 0, desc: '随机医疗包/手雷/临时护甲' },
  7:  { id: 7,  key: 'airstrike', name: '精准空袭',       icon: 'airstrike', duration: 3,  damage: 120, radius: 3, bombs: 3, desc: '红圈标记 + 3s 延迟 + 3 枚×120' },
  10: { id: 10, key: 'heli',      name: '攻击直升机',     icon: 'helicopter',duration: 40, damage: 30,  radius: 2, desc: '40 秒服务器权威 AI 火力压制' },
};

export const TIERS = [3, 5, 6, 7, 10];
export const AIRDROP_LOOT = ['medkit', 'grenade', 'armor'];

export function createStreakState() {
  return { streak: 0, unlocked: [], best: 0, activations: 0 };
}

export function onKill(state) {
  state.streak += 1;
  state.best = Math.max(state.best, state.streak);
  if (TIERS.indexOf(state.streak) >= 0) state.unlocked.push(state.streak);
  return { streak: state.streak, unlockedNow: TIERS.indexOf(state.streak) >= 0 ? state.streak : 0 };
}

export function onDeath(state) { state.streak = 0; return state; }

export function tierFor(streak) {
  let t = 0;
  for (const x of TIERS) if (streak >= x) t = x;
  return t;
}
export function nextTier(streak) { return TIERS.find(t => t > streak) || TIERS[TIERS.length - 1]; }

export function progress(streak) {
  const target = nextTier(streak);
  const prev = [...TIERS].reverse().find(t => t < target) || 0;
  const span = target - prev || 1;
  const cur = Math.max(0, Math.min(span, streak - prev));
  return { cur, target, prev, pct: Math.max(0, Math.min(1, cur / span)), unlocked: tierFor(streak) };
}

export function activate(streak, tier) {
  const def = STREAKS[tier];
  if (!def || streak < tier) return { ok: false, def: null };
  return { ok: true, def };
}

// 室内无效：空袭/直升机仅对无遮挡区域生效（由宿主 LOS 判定，这里给数据标志）
export function isIndoorOnly(tier) { return tier === 7 || tier === 10; }
export function friendlyFireOff() { return true; }

/* ================================================================
 * 服务器权威连杀引擎（D1 第 27 章）
 * 纯逻辑、零 import、零每帧分配目标：宿主注入 hooks，引擎只维护实体数组与统计。
 * hooks:
 *   now()                          -> 毫秒时间戳（测试用可推进的虚拟时钟）
 *   rng()                          -> [0,1)
 *   broadcast(msg)                 -> 宿主向房间广播协议消息
 *   damage(targetId, amount, attackerId, weapon) -> 宿主权威扣血；返回是否命中
 *   enemies(ownerId, team, x, z, radius) -> 敌方存活玩家 [{id,x,y,z}]（友伤关闭由此保证）
 *   player(id)                     -> 按 id 取玩家坐标 {x,y,z}（用于小飞机追踪）
 *   isIndoor(x, z)                 -> 该点是否室内/被集装箱遮挡（空袭/直升机无效判定）
 *   pickup(ownerId, loot)          -> 空投落地给补给；返回是否成功
 * ================================================================ */
export function createStreakEngine(hooks = {}) {
  const now = hooks.now || (() => Date.now());
  const rng = hooks.rng || Math.random;
  const bcast = hooks.broadcast || (() => {});
  const dmg = hooks.damage || (() => false);
  const enemies = hooks.enemies || (() => []);
  const player = hooks.player || (() => null);
  const indoor = hooks.isIndoor || (() => false);
  const pickup = hooks.pickup || (() => false);

  const entities = [];      // 活动实体（UAV / 小飞机 / 空投 / 空袭 / 直升机）
  const stats = { spawned: 0, hits: 0, damageDealt: 0, pickups: 0, cleaned: 0 };
  let seq = 0;

  const inRadius = (ownerId, team, x, z, r) => enemies(ownerId, team, x, z, r);

  function remove(i, kind, id) {
    entities.splice(i, 1);
    stats.cleaned++;
    bcast({ t: 'streakClear', kind, id });
  }

  function spawn(tier, owner, x, z) {
    const def = STREAKS[tier];
    if (!def) return null;
    const t = now();
    const e = {
      id: ++seq, kind: def.key, tier, ownerId: owner.id, team: owner.team,
      x, z, born: t, dead: false,
    };
    switch (tier) {
      case 3: // UAV：12s 雷达，已有广播，补超时关闭
        e.until = t + def.duration * 1000;
        e.expire = e.until;
        bcast({ t: 'uav', on: 1, team: owner.team, until: e.until, by: owner.id });
        break;
      case 5: { // 炸弹小飞机：自动寻敌、撞击 90 / 3m
        e.speed = 20; e.damage = def.damage; e.radius = def.radius;
        e.expire = t + def.duration * 1000;
        const list = enemies(owner.id, owner.team, x, z, 80);
        let bd = Infinity, tgt = null;
        for (const p of list) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; tgt = p; } }
        e.targetId = tgt ? tgt.id : null;
        bcast({ t: 'streakEntity', kind: 'bomber', id: e.id, x, z, by: owner.id });
        break;
      }
      case 6: // 空投补给：落地碰撞 + 拾取同步
        e.landAt = t + 2600; e.landed = false; e.loot = null;
        e.expire = t + def.duration * 1000;
        bcast({ t: 'streakEntity', kind: 'airdrop', id: e.id, x, z, by: owner.id });
        break;
      case 7: // 精准空袭：红圈 + 3s 延迟 + 3 枚 x 120
        e.radius = def.radius; e.damage = def.damage; e.bombs = def.bombs; e.dropped = 0;
        e.delay = t + def.duration * 1000; e.nextBomb = e.delay;
        e.expire = e.delay + def.bombs * 400 + 1200;
        e.indoor = indoor(x, z);
        bcast({ t: 'streakMark', x, z, r: def.radius, delay: def.duration, valid: !e.indoor, by: owner.id });
        break;
      case 10: // 攻击直升机：40s 空中权威 AI 目标选择 + 机枪扫射
        e.until = t + def.duration * 1000; e.expire = e.until;
        e.fireCd = 0; e.damage = def.damage; e.radius = def.radius;
        e.indoor = indoor(x, z);
        bcast({ t: 'streakEntity', kind: 'heli', id: e.id, x, z, by: owner.id, valid: !e.indoor });
        break;
    }
    entities.push(e);
    stats.spawned++;
    return e;
  }

  function areaDamage(e, amount, weapon) {
    // 友伤关闭由 enemies() 只返回敌方保证；室内无效在调用点判断
    const list = inRadius(e.ownerId, e.team, e.x, e.z, e.radius);
    for (const p of list) {
      const d = Math.hypot(p.x - e.x, p.z - e.z);
      if (d > e.radius) continue;
      if (dmg(p.id, amount, e.ownerId, weapon)) { stats.hits++; stats.damageDealt += amount; }
    }
  }

  function tick(dtMs) {
    const t = now();
    const dt = Math.max(0, dtMs) / 1000;
    for (let i = entities.length - 1; i >= 0; i--) {
      const e = entities[i];
      switch (e.kind) {
        case 'uav':
          if (t >= e.until) { bcast({ t: 'uav', on: 0, team: e.team, by: e.ownerId }); remove(i, e.kind, e.id); }
          break;
        case 'bomber': {
          const p = e.targetId != null ? player(e.targetId) : null;
          if (p) {
            const dx = p.x - e.x, dz = p.z - e.z;
            const len = Math.hypot(dx, dz) || 1;
            const step = e.speed * dt;
            if (len <= Math.max(0.9, step)) { e.x = p.x; e.z = p.z; }
            else { e.x += dx / len * step; e.z += dz / len * step; }
            if (Math.hypot(p.x - e.x, p.z - e.z) <= 1.0) {
              areaDamage(e, e.damage, 'bomber');
              bcast({ t: 'streakBoom', kind: 'bomber', x: e.x, z: e.z, r: e.radius, by: e.ownerId });
              remove(i, e.kind, e.id);
              break;
            }
          }
          if (t >= e.expire) remove(i, e.kind, e.id); // 超时清理（未命中）
          break;
        }
        case 'airdrop':
          if (!e.landed && t >= e.landAt) {
            e.landed = true;
            e.loot = AIRDROP_LOOT[Math.floor(rng() * AIRDROP_LOOT.length) % AIRDROP_LOOT.length];
            if (pickup(e.ownerId, e.loot)) { stats.pickups++; }
            bcast({ t: 'streakPickup', id: e.id, x: e.x, z: e.z, loot: e.loot, by: e.ownerId });
          }
          if (t >= e.expire) remove(i, e.kind, e.id);
          break;
        case 'airstrike':
          if (e.indoor) { // 室内无效：不给伤害，标记后清理
            bcast({ t: 'streakMarkClear', id: e.id });
            remove(i, e.kind, e.id);
            break;
          }
          if (t >= e.nextBomb && e.dropped < e.bombs) {
            areaDamage(e, e.damage, 'airstrike');
            bcast({ t: 'streakBoom', kind: 'airstrike', x: e.x, z: e.z, r: e.radius, by: e.ownerId });
            e.dropped++;
            e.nextBomb = t + 400;
          }
          if (e.dropped >= e.bombs) { bcast({ t: 'streakMarkClear', id: e.id }); remove(i, e.kind, e.id); }
          else if (t >= e.expire) { bcast({ t: 'streakMarkClear', id: e.id }); remove(i, e.kind, e.id); }
          break;
        case 'heli':
          if (!e.indoor) {
            e.fireCd -= dtMs;
            if (e.fireCd <= 0) {
              e.fireCd = 500;
              const list = enemies(e.ownerId, e.team, e.x, e.z, 60);
              // 服务器权威 AI：选最近的、非室内的可见敌人
              let bd = Infinity, tgt = null;
              for (const p of list) {
                if (indoor(p.x, p.z)) continue;
                const d = Math.hypot(p.x - e.x, p.z - e.z);
                if (d < bd) { bd = d; tgt = p; }
              }
              if (tgt && dmg(tgt.id, e.damage, e.ownerId, 'heli')) {
                stats.hits++; stats.damageDealt += e.damage;
                bcast({ t: 'streakHeliFire', id: e.id, x: tgt.x, z: tgt.z, by: e.ownerId });
              }
            }
          }
          if (t >= e.expire) remove(i, e.kind, e.id); // 40s 超时清理
          break;
      }
    }
    return entities.length;
  }

  function clearOwner(ownerId) {
    for (let i = entities.length - 1; i >= 0; i--) {
      if (entities[i].ownerId === ownerId) remove(i, entities[i].kind, entities[i].id);
    }
  }
  function reset() {
    while (entities.length) remove(entities.length - 1, entities[entities.length - 1].kind, entities[entities.length - 1].id);
  }

  return { entities, stats, spawn, tick, clearOwner, reset, activeCount: () => entities.length };
}
