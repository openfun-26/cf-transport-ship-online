/* 弹道与后坐拟真（v1.3.0 · 第 24/25 章）纯逻辑模块
 * 零 three / 零 DOM：客户端预测、服务端校验（server.js 用 transformSync 载入）与确定性测试共用。
 * 固定步长 60Hz；初速 700~900 m/s、重力 9.8 -> 50m 内几乎无感，100m 外需抬枪。
 * 批次 3（D2）：接入 60Hz 固定步长主循环、曳光飞行时间/移动目标提前量、
 *   木板/薄铁皮穿透 40%（材质标识由 map.js collider.material 提供）、
 *   四枪后坐权威数值 + 连发累积 + 蹲趴/开镜修正、零每帧分配（out 参数复用）。
 * 视觉后坐表现仍由 weapons.js（美术层）addRecoil/spread 提供，本模块只给权威数值，不重复施加到相机。
 */

export const FIXED_DT = 1 / 60;

// 材质标识：与 map.js collider.material 一致（木板/薄铁皮可穿透，集装箱/混凝土不可穿透）
export const MATERIAL = {
  WOOD: 'wood', THIN_STEEL: 'thinSteel', CONTAINER: 'container',
  CONCRETE: 'concrete', DECK: 'deck', AIR: 'air',
};

export const BALLISTICS = {
  GRAVITY: 9.8,
  // 枪口初速 m/s（AWM 最高、MP5 手枪弹最低）
  MUZZLE_VEL: { ak47: 800, m4a1: 880, awm: 850, mp5: 400, pistol: 380, knife: 0 },
  // 穿透系数：木板/薄铁皮衰减 40%（x0.6），集装箱/混凝土不可穿透（x0）
  PENETRATION: { wood: 0.6, thinSteel: 0.6, container: 0, concrete: 0, deck: 0.6, air: 1 },
  NADE_FUSE: 5.0,       // 长按 5 秒引信
  NADE_RADIUS: 7.0,     // 伤害半径
  NADE_CENTER_DMG: 120, // 中心伤害
  NADE_FALLOFF_BASE: 110, // 110*(1-d/7)^1.4
  NADE_WALL_MUL: 0.7,   // 隔墙射线减伤 30%
  NADE_SELF_MUL: 1.0,   // 自伤系数 1.0
};

// 子弹下坠：h = 0.5*g*t^2 = 0.5*g*(d/v0)^2（米）
export function dropAt(distance, v0) {
  if (!(v0 > 0)) return 0;
  const t = distance / v0;
  return 0.5 * BALLISTICS.GRAVITY * t * t;
}

// 飞行时间（秒）—— 远距离移动目标需提前量 / 曳光延迟
export function timeOfFlight(distance, v0) {
  return v0 > 0 ? distance / v0 : 0;
}
export function tracerDelay(distance, v0) { return timeOfFlight(distance, v0); }

// 移动目标提前量：按飞行时间预测目标未来位移（客户端预测 + 服务端校验共用）
export function leadTarget(distance, v0, targetVx, targetVz, out) {
  const t = timeOfFlight(distance, v0);
  const r = out || { x: 0, z: 0 };
  r.x = (targetVx || 0) * t;
  r.z = (targetVz || 0) * t;
  return r;
}

// hitscan 近似：把下坠折算成射线方向的 y 偏移（随距离平方增长）
export function dropDirY(distance, v0) {
  if (!(v0 > 0) || distance <= 0) return 0;
  return -dropAt(distance, v0) / distance;
}

// 固定步长弹道积分（纯函数）。传入 out 时原地写入并返回 out（零分配），否则返回新状态（兼容旧调用）。
export function integrateProjectile(p, dt = FIXED_DT, out) {
  const g = BALLISTICS.GRAVITY;
  const r = out || { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  r.x = p.x + p.vx * dt;
  r.y = p.y + p.vy * dt - 0.5 * g * dt * dt;
  r.z = p.z + p.vz * dt;
  r.vx = p.vx; r.vy = p.vy - g * dt; r.vz = p.vz;
  return r;
}

// 60Hz 固定步长推进：state {x,y,z,vx,vy,vz} 原地积分 steps 步；返回命中地面时的 y（供曳光/落点）
export function integrateFixed(state, steps, dt = FIXED_DT) {
  for (let i = 0; i < steps; i++) integrateProjectile(state, dt, state);
  return state;
}

// 固定步长累加器：acc 为本帧剩余时间，fn(FIXED_DT) 每个固定步调用一次；返回新 acc（零分配）
export function stepFixed(acc, frameDt, fn, dt = FIXED_DT) {
  let a = acc + frameDt;
  while (a >= dt) { fn(dt); a -= dt; }
  return a;
}

// 穿透衰减
export function penetrationFactor(material) {
  const f = BALLISTICS.PENETRATION[material];
  return f === undefined ? 1 : f;
}
export function damageAfterPenetration(dmg, material) {
  return Math.round(dmg * penetrationFactor(material));
}
// 命中材质是否可穿透（用于射线续判：穿透后继续检测后方目标）
export function isPenetrable(material) { return penetrationFactor(material) > 0; }

// 距离衰减（与 weapons.js 的 falloffStart/End/Min 对齐）
export function distanceFalloff(dist, w) {
  if (!w || w.falloffEnd === undefined) return 1;
  if (w.falloffStart >= w.falloffEnd) return w.falloffMin === undefined ? 1 : 1;
  return Math.max(w.falloffMin, 1 - Math.max(0, dist - w.falloffStart) / (w.falloffEnd - w.falloffStart));
}

// 四把枪独立后坐模式（AK 上跳右偏 / M4 平稳 / MP5 高频小抖 / AWM 单发大幅）
// v/h 为权威基准弧度；bias 右偏权重；growth 连发失控增速；服务端可据此校验客户端上报值。
export const RECOIL = {
  ak47: { v: 0.016, h: 0.008, bias: 0.35, growth: 0.08, label: '上跳右偏' },
  m4a1: { v: 0.010, h: 0.006, bias: 0.05, growth: 0.05, label: '平稳小幅' },
  mp5: { v: 0.006, h: 0.005, bias: 0.02, growth: 0.10, label: '高频小抖' },
  awm: { v: 0.050, h: 0.010, bias: 0.00, growth: 0.00, label: '单发大幅' },
};

// 连发累积状态：前 5 发可控，停火 0.3s 后回复（shotIndex 归零）
export function createRecoilState() { return { shotIndex: 0, sinceShot: 1e9 }; }
export function tickRecoilState(state, dt) {
  if (!state) return state;
  state.sinceShot = (state.sinceShot || 0) + dt;
  if (state.sinceShot >= 0.3) state.shotIndex = 0; // 停火回复
  return state;
}
export function nextRecoilIndex(state) {
  if (!state) return 0;
  if (state.sinceShot >= 0.3) state.shotIndex = 0;
  const i = state.shotIndex;
  state.shotIndex = i + 1;
  state.sinceShot = 0;
  return i;
}

// 单发后坐量：前 5 发可控，连射渐失控；蹲/趴降 20~30%、开镜降 15%；停火 0.3s 回复
// opts: {crouch, prone, ads, rng}；传 out 时原地写入（零分配）。
export function recoilStep(wid, shotIndex, opts = {}, out) {
  const r = RECOIL[wid] || RECOIL.ak47;
  const stance = (opts.crouch || opts.prone) ? 0.75 : 1;   // 蹲/趴降 ~25%
  const ads = opts.ads ? 0.85 : 1;                          // 开镜降 15%
  const ctrl = shotIndex < 5 ? 1 : 1 + (shotIndex - 4) * r.growth;
  const v = r.v * stance * ads * ctrl;
  const rnd = opts.rng || Math.random;
  const h = ((rnd() - 0.5) * 2 * r.h + r.bias * r.h) * stance * ads * ctrl;
  const o = out || { v: 0, h: 0, recoverIn: 0.3, controllable: true };
  o.v = v; o.h = h; o.recoverIn = 0.3; o.controllable = shotIndex < 5;
  return o;
}

// 服务端风格权威校验（射速上限 / 伤害上限 / 命中距离 / 移动速度 / 后坐数值）
// 新增可选 recoil 校验：客户端 shot 上报的 v/h 不得超过该枪权威基准的合理倍数（防伪造大幅压枪）
export function validateShot({ gapMs = 1e9, rpm = 600, dmg = 0, maxDmg = 100, dist = 0, maxRange = 120, speed = 0, wid = 'ak47', recoil = null }) {
  const reasons = [];
  const minGap = (60000 / rpm) * 0.5;
  if (gapMs < minGap) reasons.push('rof');
  if (dmg > maxDmg) reasons.push('dmg');
  if (dist > maxRange + 8) reasons.push('range');
  if (speed > 14) reasons.push('speed');
  if (recoil) {
    const base = RECOIL[wid] || RECOIL.ak47;
    const limV = base.v * 4.5 + 0.02, limH = base.h * 6 + 0.05;
    if (Math.abs(recoil.v) > limV || Math.abs(recoil.h) > limH) reasons.push('recoil');
  }
  return { ok: reasons.length === 0, reasons };
}

// 散布状态：静止 < 移动 < 跳跃；腰射明显大于开镜（返回乘数）
export function spreadFactor(state = {}) {
  let f = 1;
  if (state.jumping || !state.grounded) f = 2.2;
  else if (state.moving) f = 1.7;
  if (state.ads) f *= 0.5;
  else if (state.hip) f *= 1.35;
  if (state.crouch) f *= 0.8;
  return f;
}

// 手雷伤害：中心 120，7m 内 110*(1-d/7)^1.4，隔墙 x0.7
export function grenadeDamage(d, wall = 1) {
  if (d >= BALLISTICS.NADE_RADIUS) return 0;
  const base = BALLISTICS.NADE_FALLOFF_BASE * Math.pow(1 - d / BALLISTICS.NADE_RADIUS, 1.4);
  const center = d < 0.5 ? BALLISTICS.NADE_CENTER_DMG : base;
  return Math.round(center * wall);
}
