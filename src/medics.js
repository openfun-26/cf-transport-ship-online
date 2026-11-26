/* 生命与治疗系统（v1.3.0 · 第 26 章）纯逻辑模块
 * 零依赖：状态机 + 8 种治疗物品表 + 脱战回血 + 自动推荐 + 读条会话。
 * 服务端 server.js 持有权威 hp/状态并校验读条时长，本模块供客户端预测/HUD/测试。
 * 批次 3（D4/D10）：movementMultiplier 供骨折 -50% 移速接 stepPlayer；
 *   tickHealth/tickHeal 增加可选 out 复用参数（主循环零每帧分配），不传时行为与旧版完全一致。
 */

// 26.3 治疗物品表：time 读条秒数、hp 回血、效果、携带上限、是否可小幅移动
export const MEDIC_ITEMS = {
  bandage:      { id: 'bandage',      name: '绷带',     time: 2.0, hp: 0,  effect: 'stopBleed', carry: 4, movable: true,  heavy: false },
  field_bandage:{ id: 'field_bandage',name: '军用绷带', time: 2.5, hp: 0,  effect: 'stopBleedBig', carry: 3, movable: true, heavy: false },
  tourniquet:   { id: 'tourniquet',   name: '止血带',   time: 1.5, hp: 0,  effect: 'stopArtery', carry: 2, movable: true, heavy: false },
  firstaid:     { id: 'firstaid',     name: '急救包',   time: 3.0, hp: 30, effect: 'stopBleed', carry: 3, movable: false, heavy: false },
  medkit:       { id: 'medkit',       name: '医疗包',   time: 6.0, hp: 60, effect: 'heal', carry: 2, movable: false, heavy: true },
  surgical:     { id: 'surgical',     name: '手术包',   time: 8.0, hp: 0,  effect: 'fixFracture', carry: 1, movable: false, heavy: true },
  splint:       { id: 'splint',       name: '夹板',     time: 3.0, hp: 0,  effect: 'splint', carry: 2, movable: false, heavy: false },
  painkiller:   { id: 'painkiller',   name: '止痛药',   time: 2.0, hp: 0,  effect: 'pain', carry: 2, movable: false, heavy: false },
};

export const MEDIC_ORDER = ['bandage', 'field_bandage', 'tourniquet', 'firstaid', 'medkit', 'surgical', 'splint', 'painkiller'];

// 26.1 脱战回血
export const REGEN = { delay: 5.0, rate: 8, cap: 70 };
// 26.2 状态
export const STATUS = { BLEED_DPS: 5, FRACTURE_MOVE: 0.5, PAIN_MS: 120000, PAIN_MS_STRONG: 240000 };

export function createHealthState(hp = 100) {
  return {
    hp, maxHp: 100,
    bleeding: false, fracture: false, painUntil: 0,
    // v1.3.2 疼痛体系：受伤产生疼痛（painActiveUntil），止痛药压制（painkillerUntil）。
    // 默认 0 兼容旧存档/旧调用方。
    painActiveUntil: 0, painkillerUntil: 0,
    lastCombatAt: 0, regenAcc: 0, now: 0,
  };
}

// v1.3.2 受伤产生疼痛：伤害 ≥10 时疼痛持续 min(45, 10+severity*0.5) 秒（state.now 秒制时钟）。
// 止痛药压制期内受伤不再立即重新产生疼痛（返回 false 表示被压制/未触发）。
export function inflictPain(state, now, severity) {
  if (now < state.painkillerUntil) return false;
  if (!(severity >= 10)) return false;
  state.painActiveUntil = now + Math.min(45, 10 + severity * 0.5);
  return true;
}

// 疼痛当前是否生效（含旧字段 painUntil 兼容；止痛药压制期内一律视为不疼）
export function isPainActive(state) {
  if (state.now < state.painkillerUntil) return false;
  return state.now < state.painActiveUntil || state.now < state.painUntil;
}

export function markCombat(state, now) { state.lastCombatAt = now; state.regenAcc = 0; }

// 每帧推进：脱战 5s 后每秒回 8 点到 70 上限；流血每秒 -5；跑动/受击打断回血
// out 可选：复用同一对象写入结果（主循环零分配）；不传时返回新对象（保持旧语义）。
export function tickHealth(state, dt, opts = {}, out) {
  const now = (state.now += dt);
  const moved = !!opts.moved;
  const justHit = !!opts.hit;
  if (justHit) markCombat(state, now);
  let changed = false;

  if (state.bleeding) {
    state.hp = Math.max(0, state.hp - STATUS.BLEED_DPS * dt);
    changed = true;
  }
  const sinceCombat = now - state.lastCombatAt;
  if (!moved && !justHit && sinceCombat >= REGEN.delay && state.hp < REGEN.cap && !state.bleeding) {
    state.regenAcc += dt;
    while (state.regenAcc >= 1) {
      state.regenAcc -= 1;
      state.hp = Math.min(REGEN.cap, state.hp + REGEN.rate);
      changed = true;
    }
  } else if (moved || justHit) {
    state.regenAcc = 0;
  }
  const pain = isPainActive(state);
  const r = out || { hp: 0, changed: false, pain: false, fracture: false, bleeding: false };
  r.hp = state.hp; r.changed = changed; r.pain = pain;
  r.fracture = state.fracture; r.bleeding = state.bleeding;
  r.healing = !moved && !justHit && !state.bleeding && sinceCombat >= REGEN.delay && state.hp < REGEN.cap;
  return r;
}

export function movementMultiplier(state) {
  return state.fracture ? STATUS.FRACTURE_MOVE : 1;
}
export function canJump(state) { return !state.fracture; }

// 自动推荐：止血 -> 止痛（疼痛生效时优先级提升，止痛 > 回血）-> 回血 -> 骨折修复
export function recommend(state, inventory) {
  const has = (id) => !inventory || (inventory[id] === undefined || inventory[id] > 0);
  if (state.bleeding) {
    if (has('tourniquet')) return 'tourniquet';
    if (has('field_bandage')) return 'field_bandage';
    if (has('bandage')) return 'bandage';
    if (has('firstaid')) return 'firstaid';
  }
  if (isPainActive(state) && has('painkiller')) return 'painkiller';
  if (state.hp < 70) {
    if (has('medkit')) return 'medkit';
    if (has('firstaid')) return 'firstaid';
  }
  if (state.fracture) {
    if (has('surgical')) return 'surgical';
    if (has('splint')) return 'splint';
  }
  // 默认：血不满则回血，否则绷带
  if (state.hp < 100 && has('firstaid')) return 'firstaid';
  return MEDIC_ORDER.find(has) || null;
}

export function startHeal(itemId) {
  const item = MEDIC_ITEMS[itemId];
  if (!item) return null;
  return { item: itemId, elapsed: 0, time: item.time, movable: item.movable, done: false };
}

// 读条推进：移动中断（可小幅移动物品除外）；返回进度与完成/中断。
// out 可选：复用结果对象（主循环零分配）；不传时返回新对象（保持旧语义）。
export function tickHeal(session, dt, opts = {}, out) {
  const r = out || { progress: 0, done: false, interrupted: false, reason: undefined, item: undefined };
  r.progress = 0; r.done = false; r.interrupted = false; r.reason = undefined; r.item = undefined;
  if (!session || session.done) { r.progress = 1; r.done = true; return r; }
  const item = MEDIC_ITEMS[session.item];
  if (opts.moved && !session.movable) {
    session.done = true;
    r.done = true; r.interrupted = true; r.reason = 'moved';
    return r;
  }
  if (opts.hit) {
    session.done = true;
    r.done = true; r.interrupted = true; r.reason = 'hit';
    return r;
  }
  session.elapsed += dt;
  const progress = Math.min(1, session.elapsed / session.time);
  r.progress = progress; r.item = item;
  if (session.elapsed >= session.time) {
    session.done = true;
    r.progress = 1; r.done = true;
  }
  return r;
}

// 应用物品效果（本地预测）
export function applyHeal(state, itemId) {
  const item = MEDIC_ITEMS[itemId];
  if (!item) return state;
  if (item.hp) state.hp = Math.min(100, state.hp + item.hp);
  switch (item.effect) {
    case 'stopBleed': case 'stopBleedBig': case 'stopArtery': state.bleeding = false; break;
    case 'fixFracture': case 'splint': state.fracture = false; break;
    // v1.3.2：止痛药 → 压制疼痛 120s（PAIN_MS），期间疼痛视觉与 debuff 全部消除。
    // state.now 为秒制时钟，PAIN_MS 为毫秒 → /1000。
    case 'pain':
      state.painkillerUntil = state.now + STATUS.PAIN_MS / 1000;
      state.painUntil = state.painkillerUntil; // 旧字段同步（兼容旧读取方）
      break;
  }
  return state;
}

// ==================== v1.3.2 人体部位状态模型（跨成员契约） ====================
// 部位三态：'ok'(白) | 'injured'(红) | 'fracture'(黑)。
// 美术 UI（ui.js 人体状态图）按 BODY_PARTS 固定顺序渲染，本模块只产出数据。

export const BODY_PARTS = ['head', 'chest', 'lArm', 'rArm', 'lLeg', 'rLeg'];

// 非爆头加权：chest 0.34 / lArm 0.11 / rArm 0.11 / lLeg 0.22 / rLeg 0.22（head 仅爆头）
const BODY_WEIGHTS = { head: 0, chest: 0.34, lArm: 0.11, rArm: 0.11, lLeg: 0.22, rLeg: 0.22 };

// 选取受击部位：爆头必标 head；否则按权重随机（rng 可注入用于测试）
export function pickBodyPart(isHeadshot, rng = Math.random) {
  if (isHeadshot) return 'head';
  let r = rng(), acc = 0;
  for (const id of BODY_PARTS) {
    acc += BODY_WEIGHTS[id] || 0;
    if (r < acc) return id;
  }
  return 'chest';
}

// 六部位初始全 'ok'
export function createBodyState() {
  const s = {};
  for (const id of BODY_PARTS) s[id] = 'ok';
  return s;
}

// 应用部位伤害：单次 ≥35 或该部位二次受伤 → 'fracture'（需手术/夹板）；否则 'injured'。
// 爆头强制标 head；未知 part 兜底 chest。返回同一引用便于链式。
export function applyBodyDamage(bodyState, part, dmg, isHeadshot) {
  if (isHeadshot) part = 'head';
  if (BODY_PARTS.indexOf(part) < 0) part = 'chest';
  const cur = bodyState[part] || 'ok';
  if (cur === 'fracture') return bodyState; // 已黑不再降级
  bodyState[part] = (dmg >= 35 || cur === 'injured') ? 'fracture' : 'injured';
  return bodyState;
}

// 治疗映射（与 server.js 'heal' 权威侧一致）：
//   绷带/军用绷带/止血带/急救包 → 修复第一个 'injured'→'ok'；医疗包 → 全部位 injured→ok；
//   手术包 → 全清 'fracture'→'ok'；夹板 → 修复一个腿/臂 'fracture'→'ok'（优先腿）；
//   止痛药 → 不修部位（只压疼痛）。返回是否有变化（客户端仅在变化时刷新 setBodyStatus）。
export function healBody(bodyState, itemId) {
  let changed = false;
  const fix = (id) => { if (bodyState[id] !== 'ok') { bodyState[id] = 'ok'; changed = true; } };
  switch (itemId) {
    case 'bandage': case 'field_bandage': case 'tourniquet': case 'firstaid': {
      const p = BODY_PARTS.find(id => bodyState[id] === 'injured');
      if (p) fix(p);
      break;
    }
    case 'medkit':
      for (const id of BODY_PARTS) if (bodyState[id] === 'injured') fix(id);
      break;
    case 'surgical':
      for (const id of BODY_PARTS) if (bodyState[id] === 'fracture') fix(id);
      break;
    case 'splint': {
      // v1.3.2 修正：注释承诺「优先腿」，但 BODY_PARTS 顺序 lArm 在 lLeg 前，
      // 直接 find 会先修臂。显式先查双腿、再查双臂。
      const leg = BODY_PARTS.find(id => (id === 'lLeg' || id === 'rLeg') && bodyState[id] === 'fracture');
      const arm = BODY_PARTS.find(id => (id === 'lArm' || id === 'rArm') && bodyState[id] === 'fracture');
      if (leg) fix(leg); else if (arm) fix(arm);
      break;
    }
    default: break; // painkiller / 未知物品不动部位
  }
  return changed;
}

// 部位效果聚合（out 可选：复用对象，主循环零每帧分配）：
//   腿骨折 → 移速 ×0.5（禁跳由 game.js 读 bodyState 判定）；臂骨折 → 散布 ×1.5 / 后坐 ×1.3；
//   头骨折 → headPain=1（视野疼痛常驻）。'injured' 不附加 debuff。
const _BODY_FX = { moveMul: 1, spreadMul: 1, recoilMul: 1, headPain: 0 };
export function bodyEffects(bodyState, out) {
  const r = out || _BODY_FX;
  r.moveMul = 1; r.spreadMul = 1; r.recoilMul = 1; r.headPain = 0;
  if (!bodyState) return r;
  if (bodyState.lLeg === 'fracture' || bodyState.rLeg === 'fracture') r.moveMul = STATUS.FRACTURE_MOVE;
  if (bodyState.lArm === 'fracture' || bodyState.rArm === 'fracture') { r.spreadMul = 1.5; r.recoilMul = 1.3; }
  if (bodyState.head === 'fracture') r.headPain = 1;
  return r;
}
