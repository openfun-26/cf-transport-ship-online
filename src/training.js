/* 训练场 / 武器库（v1.3.0 · 第 16、22、23 章）纯逻辑与数据模块
 * 零依赖、零 import：状态机 + 命中/散布/后坐统计 + 靶子推进 + 现实枪械参数表。
 * 由 main.js 动态注入 UI（.gbtn + icon()），本模块只负责可确定性测试的逻辑与数据。
 * 批次 3（D9）：训练场本地单人、无限弹药、静止/移动靶、距离标尺、切枪/切瞄具、
 *   实时命中/散布/后坐数据；武器库 6 件武器（4 枪 + 刀 + 雷）现实参数面板 + 瞄具切换。
 * 主循环相关方法均原地修改预分配状态，零每帧分配。
 */

/* 需求 22.1 四把主武器现实参数基线 + 刀 / 雷（数据面板用，取自需求清单） */
export const GUN_SPECS = {
  ak47: {
    id: 'ak47', name: 'AK-47', type: '突击步枪', caliber: '7.62x39mm', rpm: '600 RPM',
    weight: '4.3 kg', length: '870 mm', feed: '30 发弧形弹匣',
    dmg: 28, spread: 0.014, recoilV: 0.016, recoilLabel: '上跳右偏', scopedSpread: 0,
  },
  m4a1: {
    id: 'm4a1', name: 'M4A1', type: '突击步枪', caliber: '5.56x45mm', rpm: '700~950 RPM',
    weight: '3.4 kg', length: '840 mm', feed: '30 发 STANAG',
    dmg: 23, spread: 0.010, recoilV: 0.010, recoilLabel: '平稳小幅', scopedSpread: 0,
  },
  awm: {
    id: 'awm', name: 'AWM', type: '栓动狙击枪', caliber: '.338 LM', rpm: '栓动',
    weight: '6.5 kg', length: '1200 mm', feed: '5 发',
    dmg: 115, spread: 0.09, recoilV: 0.050, recoilLabel: '单发大幅', scopedSpread: 0.0012,
  },
  mp5: {
    id: 'mp5', name: 'MP5', type: '冲锋枪', caliber: '9x19mm', rpm: '800 RPM',
    weight: '2.9 kg', length: '680 mm', feed: '30 发弧形弹匣',
    dmg: 17, spread: 0.016, recoilV: 0.006, recoilLabel: '高频小抖', scopedSpread: 0,
  },
  knife: {
    id: 'knife', name: '军刀', type: '近战武器', caliber: '-', rpm: '-',
    weight: '0.4 kg', length: '300 mm', feed: '-',
    dmg: 40, spread: 0, recoilV: 0, recoilLabel: '无', scopedSpread: 0,
  },
  grenade: {
    id: 'grenade', name: '手雷', type: '投掷武器', caliber: '-', rpm: '-',
    weight: '0.4 kg', length: '110 mm', feed: '-',
    dmg: 120, spread: 0, recoilV: 0, recoilLabel: '无', scopedSpread: 0,
  },
};

export const ARMORY_IDS = ['ak47', 'm4a1', 'awm', 'mp5', 'knife', 'grenade'];
export const TRAINING_GUNS = ['ak47', 'm4a1', 'awm', 'mp5'];
export const RANGE_MARKS = [10, 25, 50, 100]; // 距离标尺（m）
export const OPTICS_LIST = [
  { id: 'iron', name: '机瞄', mag: '1x' },
  { id: 'reddot', name: '红点', mag: '1x' },
  { id: 'holo', name: '全息', mag: '1x' },
  { id: 'acog', name: '战术镜', mag: '3.5x' },
  { id: 'sniper', name: '狙击镜', mag: '8x' },
];
export const CANVAS_W = 640, CANVAS_H = 300;

export function createTrainingState(opts = {}) {
  return {
    active: false,
    weapon: 'ak47',
    optic: 'reddot',
    targets: [],
    shots: 0, hits: 0, headshots: 0, damage: 0,
    spreadSum: 0, recoilSum: 0, recoilAccum: 0,
    elapsed: 0,
    rng: opts.rng || Math.random,
  };
}

// 进入训练场：本地单人、无限弹药、生成静止靶（4 档距离标尺）+ 移动靶
export function enterTraining(state) {
  state.active = true;
  state.shots = 0; state.hits = 0; state.headshots = 0; state.damage = 0;
  state.spreadSum = 0; state.recoilSum = 0; state.recoilAccum = 0; state.elapsed = 0;
  state.targets.length = 0;
  RANGE_MARKS.forEach((m, i) => {
    state.targets.push({
      id: 'static' + m, x: 90 + i * 150, y: 165,
      r: Math.max(9, 32 - i * 6), dist: m, moving: false,
      dead: false, hp: 100, respawn: 0, vx: 0,
    });
  });
  // 移动靶：左右往复，用于练习提前量
  state.targets.push({ id: 'move25', x: 120, y: 78, r: 20, dist: 25, moving: true, dead: false, hp: 100, respawn: 0, vx: 55 });
  state.targets.push({ id: 'move50', x: 520, y: 78, r: 15, dist: 50, moving: true, dead: false, hp: 100, respawn: 0, vx: -42 });
  return state;
}

export function exitTraining(state) {
  state.active = false;
  state.targets.length = 0;
  return state;
}

export function switchWeapon(state, id) {
  if (TRAINING_GUNS.indexOf(id) < 0) return false;
  state.weapon = id;
  state.recoilAccum = 0;
  return true;
}
export function switchOptic(state, id) {
  if (!OPTICS_LIST.some(o => o.id === id)) return false;
  state.optic = id;
  return true;
}

// 60Hz/每帧推进：移动靶往复、后坐停火回复、被击倒靶短时重生（原地修改，零分配）
export function tickTraining(state, dt) {
  if (!state.active) return state;
  state.elapsed += dt;
  state.recoilAccum = Math.max(0, state.recoilAccum - dt * 2.2);
  for (const t of state.targets) {
    if (t.dead) {
      t.respawn -= dt;
      if (t.respawn <= 0) { t.dead = false; t.hp = 100; t.respawn = 0; }
      continue;
    }
    if (t.moving) {
      t.x += t.vx * dt;
      if (t.x < 40) { t.x = 40; t.vx = Math.abs(t.vx); }
      else if (t.x > CANVAS_W - 40) { t.x = CANVAS_W - 40; t.vx = -Math.abs(t.vx); }
    }
  }
  return state;
}

// 开一枪（无限弹药）：按武器散布 + 连发后坐累积偏移弹着点，命中判定与统计。
// 传入 out 时复用结果对象（主循环零分配）。
export function fireTraining(state, aimX, aimY, out) {
  const r = out || { hit: false, headshot: false, kill: false, target: null, x: 0, y: 0, spreadPx: 0, recoil: 0, dmg: 0 };
  r.hit = false; r.headshot = false; r.kill = false; r.target = null; r.dmg = 0;
  if (!state.active) return r;
  const w = GUN_SPECS[state.weapon] || GUN_SPECS.ak47;
  const optic = OPTICS_LIST.find(o => o.id === state.optic);
  const scoped = optic && (optic.mag === '3.5x' || optic.mag === '8x');
  const baseSpread = scoped && w.scopedSpread ? w.scopedSpread : w.spread;
  const spreadPx = baseSpread * 900 + state.recoilAccum * 5;
  const dx = (state.rng() - 0.5) * 2 * spreadPx;
  const dy = (state.rng() - 0.5) * 2 * spreadPx - state.recoilAccum * 7; // 后坐上跳
  const px = aimX + dx, py = aimY + dy;
  state.shots++;
  state.spreadSum += Math.hypot(dx, dy);
  state.recoilAccum = Math.min(1.3, state.recoilAccum + w.recoilV * 12);
  state.recoilSum += state.recoilAccum;
  r.x = px; r.y = py; r.spreadPx = spreadPx; r.recoil = state.recoilAccum;
  for (const t of state.targets) {
    if (t.dead) continue;
    const d = Math.hypot(px - t.x, py - t.y);
    if (d > t.r) continue;
    r.hit = true; r.target = t.id; r.dmg = w.dmg;
    state.hits++; state.damage += w.dmg;
    if (py < t.y - t.r * 0.35) state.headshots++;
    t.hp -= w.dmg;
    if (t.hp <= 0) { t.dead = true; t.respawn = 0.9; r.kill = true; }
    break;
  }
  return r;
}

// 实时数据（命中率 / 平均散布 / 平均后坐 / 爆头 / 伤害），传入 out 时复用
export function getTrainingStats(state, out) {
  const o = out || { shots: 0, hits: 0, headshots: 0, damage: 0, accuracy: 0, avgSpread: 0, avgRecoil: 0, weapon: '', optic: '' };
  o.shots = state.shots; o.hits = state.hits; o.headshots = state.headshots; o.damage = state.damage;
  o.accuracy = state.shots ? state.hits / state.shots : 0;
  o.avgSpread = state.shots ? state.spreadSum / state.shots : 0;
  o.avgRecoil = state.shots ? state.recoilSum / state.shots : 0;
  o.weapon = state.weapon; o.optic = state.optic;
  return o;
}

// 武器库参数面板数据
export function specFields(id) {
  const s = GUN_SPECS[id] || GUN_SPECS.ak47;
  return [
    ['口径 CALIBER', s.caliber], ['理论射速 RPM', s.rpm], ['空枪重 WEIGHT', s.weight],
    ['全长 LENGTH', s.length], ['供弹 FEED', s.feed], ['类型 TYPE', s.type],
    ['基础伤害 DMG', String(s.dmg)], ['后坐模式 RECOIL', s.recoilLabel],
  ];
}
