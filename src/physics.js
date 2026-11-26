/* 物理层：胶囊(圆) vs OBB(XZ 旋转包围盒) 碰撞 + 地面高度 + 自动上台阶
 * v1.3.0 · B1 斜集装箱穿模根因修复：
 *   map.js 的网格构建(pushBox)用 R(+yaw) 做「局部→世界」：
 *       wx = px*cos + pz*sin ; wz = -px*sin + pz*cos
 *   因此「世界→局部」必须是它的逆 R(-yaw)：
 *       lx = dx*cos - dz*sin ; lz = dx*sin + dz*cos
 *   旧代码把 R(+yaw) 误用在世界→局部，等效把整块 OBB 朝反方向镜像 2*yaw，
 *   造成视觉斜面无碰撞、空气处隐形斜墙、站箱顶回弹。
 *   本文件所有世界→局部变换统一改为 R(-yaw)；局部→世界(推出方向)统一改为 R(+yaw)，
 *   二者互为逆矩阵，保证接触法向把玩家推离真实视觉面。c.cos/c.sin 仍为 cos(yaw)/sin(yaw)，
 *   AABB 预过滤 c.ex/c.ez 用 |cos|/|sin|，旋转取反不改变其取值。
 */
const STEP_UP = 0.55;      // 可直接迈上的台阶高度
const EPS = 0.001;
const SLOP = 0.001;        // 接触余隙：仅滤浮点噪声；推离恢复到精确边界（无滞回带 → 无隔帧交替舞蹈）
const MAX_FALL = 16;       // 终端下落速度：限制单帧下落距离，防止穿透薄平台顶面
const LAND_V = 8.5;        // 触发落地音/落地缓冲的最小下落速度

export class PhysicsWorld {
  constructor(colliders) {
    this.colliders = colliders; // {x,z,y0,y1,hw,hd,yaw}
    for (const c of colliders) {
      c.cos = Math.cos(c.yaw || 0); c.sin = Math.sin(c.yaw || 0);
      // 旋转后世界轴包围半宽（AABB 预过滤必须用它，否则旋转箱角部出现漏检带 → 接触间歇跳过 → 抖动）
      c.ex = c.hw * Math.abs(c.cos) + c.hd * Math.abs(c.sin);
      c.ez = c.hw * Math.abs(c.sin) + c.hd * Math.abs(c.cos);
    }
  }

  // 单盒圆-OBB 接触求解：返回 {wx, wz, pen}（世界系推出方向与含余隙穿透量），无接触返回 null
  _circleOBB(c, x, z, r) {
    const dx = x - c.x, dz = z - c.z;
    if (Math.abs(dx) >= c.ex + r || Math.abs(dz) >= c.ez + r) return null;
    // 世界→局部 = R(-yaw)（map.js 局部→世界 R(+yaw) 的逆）
    const lx = dx * c.cos - dz * c.sin;
    const lz = dx * c.sin + dz * c.cos;
    const cx = Math.max(-c.hw, Math.min(c.hw, lx));
    const cz = Math.max(-c.hd, Math.min(c.hd, lz));
    let nx, nz, pen;
    const ddx = lx - cx, ddz = lz - cz;
    const d2 = ddx * ddx + ddz * ddz;
    if (d2 > EPS * EPS) {
      const d = Math.sqrt(d2) || EPS;
      if (d >= r) return null;
      pen = r - d - SLOP;
      nx = ddx / d; nz = ddz / d;
    } else {
      // 圆心在盒内：沿最浅轴推出
      const px = c.hw - Math.abs(lx), pz = c.hd - Math.abs(lz);
      if (px < pz) { nx = lx >= 0 ? 1 : -1; nz = 0; pen = px + r - SLOP; }
      else { nx = 0; nz = lz >= 0 ? 1 : -1; pen = pz + r - SLOP; }
    }
    // 局部法向→世界 = R(+yaw)，与上面的 R(-yaw) 互逆，推出方向才指向真实视觉面外侧
    return { wx: nx * c.cos + nz * c.sin, wz: -nx * c.sin + nz * c.cos, pen };
  }

  // 垂直重叠 + 低台阶跳过判定（resolveXZ 与速度松弛共用）
  _xzRelevant(c, feetY, topY, lowLimit) {
    if (feetY >= c.y1 - EPS || topY <= c.y0 + EPS) return false; // 垂直不重叠
    if (lowLimit > 0 && c.y1 - feetY <= lowLimit) return false;
    return true;
  }

  // 圆(r) 与 OBB 在 XZ 平面解算，body: {x,z,feetY,height,grounded}
  // - 多次迭代求解：解决双盒夹角处的角卡与抖动
  // - 贴地时顶面在 STEP_UP 内的低台阶不横推，由 step-up 抬升（顺滑上台阶，不卡角）
  // - 接触余隙 SLOP：推离后保留 5mm 容差，静止贴墙不再毫米级振荡
  // - 接触法向速度消解：推离时剪掉速度法向分量；近接触(余隙内)也做速度松弛，
  //   防止顶墙输入逐帧重建法向速度 → 反复挤入-推出的交替（贴墙顺滑滑动）
  // - 冲突消解/可解性回退：两相邻盒（如 V 形箱法向相反）交替推出会形成极限环 →
  //   检测到反向推出或迭代后仍穿插时，回退到本帧起始位置（上一帧的合法解），停在夹缝口部
  resolveXZ(body, r) {
    const feetY = body.y, topY = body.y + body.height;
    // 贴地：STEP_UP 内的低台阶不横推（由 step-up 抬升，顺滑上台阶）
    // 空中（仅玩家体型）：顶面在 0.3m 内的沿口不横推（蹬沿辅助，起跳越沿顺滑；落地吸附 ≤0.3m 不突兀）
    const lowLimit = body.grounded === true ? STEP_UP + 0.02
      : (body.height !== undefined && body.height >= 1 ? 0.3 : 0);
    const startX = body.x, startZ = body.z;
    let nSumX = 0, nSumZ = 0, conflict = false;
    outer:
    for (let iter = 0; iter < 8; iter++) {
      let pushed = false;
      for (const c of this.colliders) {
        if (!this._xzRelevant(c, feetY, topY, lowLimit)) continue;
        const ct = this._circleOBB(c, body.x, body.z, r);
        if (!ct || ct.pen <= 0) continue; // 余隙内的擦碰不推离（静止接触稳定）
        // 冲突消解：本次推出方向与此前累计推出方向相反（V 形漏斗/两盒对挤构型）
        // → 交替推出永远不收敛，直接回退到起始位置，停在夹缝口部
        if (nSumX * nSumX + nSumZ * nSumZ > 0 && ct.wx * nSumX + ct.wz * nSumZ < -0.25) {
          conflict = true; break outer;
        }
        nSumX += ct.wx; nSumZ += ct.wz;
        // 恢复到精确边界（pen=0）：无滞回带，逐帧落点确定 → 位置稳定
        const amount = ct.pen + SLOP;
        body.x += ct.wx * amount; body.z += ct.wz * amount;
        // 接触响应：速度朝向碰撞面时剪掉法向分量（保留切向 → 顺滑滑动，不再反复挤入）
        if (body.vx !== undefined) {
          const vn = body.vx * ct.wx + body.vz * ct.wz;
          if (vn < 0) { body.vx -= ct.wx * vn; body.vz -= ct.wz * vn; }
        }
        pushed = true;
      }
      if (!pushed) break; // 已完全分离（含余隙）
    }
    if (conflict) {
      body.x = startX; body.z = startZ;
      return;
    }
    // 速度松弛通道：近接触（含余隙带与推离后贴边界）都削掉刺入表面的法向速度，
    // 否则顶墙输入逐帧重建法向速度 → 挤入-推出交替振荡
    if (body.vx !== undefined) {
      for (const c of this.colliders) {
        if (!this._xzRelevant(c, feetY, topY, lowLimit)) continue;
        const ct = this._circleOBB(c, body.x, body.z, r + SLOP);
        if (!ct || ct.pen <= -SLOP) continue; // d ≥ r+SLOP：不接触
        const vn = body.vx * ct.wx + body.vz * ct.wz;
        if (vn < 0) { body.vx -= ct.wx * vn; body.vz -= ct.wz * vn; }
      }
    }
    // 迭代用尽仍穿插：回退到起始位置（上一帧的合法解），位置帧间稳定
    if (this._stillPenetrating(body, r, lowLimit)) {
      body.x = startX; body.z = startZ;
    }
  }

  // 校验圆体是否仍与任一碰撞盒水平穿插（与 resolveXZ 同一套跳过规则）
  _stillPenetrating(body, r, lowLimit) {
    const feetY = body.y, topY = body.y + body.height;
    for (const c of this.colliders) {
      if (feetY >= c.y1 - EPS || topY <= c.y0 + EPS) continue;
      if (lowLimit > 0 && c.y1 - feetY <= lowLimit) continue;
      const dx = body.x - c.x, dz = body.z - c.z;
      if (Math.abs(dx) >= c.ex + r || Math.abs(dz) >= c.ez + r) continue;
      // 世界→局部 = R(-yaw)
      const lx = dx * c.cos - dz * c.sin;
      const lz = dx * c.sin + dz * c.cos;
      const cx = Math.max(-c.hw, Math.min(c.hw, lx));
      const cz = Math.max(-c.hd, Math.min(c.hd, lz));
      const ddx = lx - cx, ddz = lz - cz;
      if (ddx * ddx + ddz * ddz > EPS * EPS) {
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < (r - SLOP) * (r - SLOP)) return true;
      } else return true; // 圆心在盒内
    }
    return false;
  }

  // 地面高度：圆下方可支撑的碰撞盒顶面（含 step-up），最大取 0（甲板）
  // - 顶面接近脚底(±0.25)时用全足印判定：站在其上/经 skip-push 迈入低台阶时不会丢失支撑
  // - 更低的表面用收缩足印(rr)判定：防止贴边站立时悬空挂边
  groundAt(x, z, feetY, r) {
    let g = 0;
    const rr = r * 0.5;
    for (const c of this.colliders) {
      if (c.y1 > feetY + STEP_UP) continue;
      const eff = (c.y1 > feetY - 0.25) ? 0 : rr;
      const dx = x - c.x, dz = z - c.z;
      // 世界→局部 = R(-yaw)
      const ad = Math.abs(dx * c.cos - dz * c.sin) - (c.hw - eff);
      const bd = Math.abs(dx * c.sin + dz * c.cos) - (c.hd - eff);
      if (ad < 0 && bd < 0 && c.y1 > g) g = c.y1;
    }
    return g;
  }

  // 圆心是否在某 OBB 足印内（用于爆炸等）—— 与视觉网格 R(+yaw) 的逆 R(-yaw) 一致
  insideAny(x, z) {
    for (const c of this.colliders) {
      const dx = x - c.x, dz = z - c.z;
      // 世界→局部 = R(-yaw)
      if (Math.abs(dx * c.cos - dz * c.sin) < c.hw && Math.abs(dx * c.sin + dz * c.cos) < c.hd) return true;
    }
    return false;
  }

  // 弹道穿透材质（D2 第 24 章）：返回包含该世界点的 OBB 的 material 标识，
  // 供 game.js 命中木板/薄铁皮后按 penetrationFactor 计算 40% 衰减伤害并决定是否穿透续判。
  // 与 insideAny 同一套 R(-yaw) 世界->局部变换；无命中返回 'air'（无衰减）。
  materialAt(x, y, z) {
    for (const c of this.colliders) {
      if (y < c.y0 || y > c.y1) continue;
      const dx = x - c.x, dz = z - c.z;
      // 世界->局部 = R(-yaw)
      if (Math.abs(dx * c.cos - dz * c.sin) < c.hw && Math.abs(dx * c.sin + dz * c.cos) < c.hd) {
        return c.material || 'air';
      }
    }
    return 'air';
  }

  // 简易视线遮挡检测（OBB 版本，用于 AI/手雷）——粗略：沿直线步进采样
  blockedByMap(x0, y0, z0, x1, y1, z1) {
    const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.6) + 1;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, z = z0 + (z1 - z0) * t;
      for (const c of this.colliders) {
        if (y < c.y0 || y > c.y1) continue;
        const dx = x - c.x, dz = z - c.z;
        // 世界→局部 = R(-yaw)
        if (Math.abs(dx * c.cos - dz * c.sin) < c.hw && Math.abs(dx * c.sin + dz * c.cos) < c.hd) return true;
      }
    }
    return false;
  }

  // B11 翻越探测：沿 (dirX,dirZ) 前方 range 内、脚底到顶高区间的最高障碍顶面高度。
  // 用于 mantle（1.2~1.6m 障碍按住前进/跳跃时手撑翻越），返回 0 表示无可翻越障碍。
  probeFront(x, z, dirX, dirZ, feetY, r, range) {
    let best = 0;
    const len = Math.hypot(dirX, dirZ) || 1;
    const ux = dirX / len, uz = dirZ / len;
    for (const c of this.colliders) {
      if (c.y1 <= feetY + 0.3 || c.y1 > feetY + 1.7) continue; // 只关心 0.3~1.7m 高的障碍
      // 采样前方若干点，命中任一 OBB 足印即认为面向该障碍
      for (let s = 0.35; s <= range; s += 0.3) {
        const sx = x + ux * s - c.x, sz = z + uz * s - c.z;
        // 世界→局部 = R(-yaw)
        if (Math.abs(sx * c.cos - sz * c.sin) < c.hw + r * 0.5 &&
            Math.abs(sx * c.sin + sz * c.cos) < c.hd + r * 0.5) {
          if (c.y1 > best) best = c.y1;
          break;
        }
      }
    }
    return best;
  }
}

// 玩家运动积分（本地玩家与预测共用）
// 跳跃参数按 h = v²/(2·gravityUp) 设计（含离散积分损耗约 4cm）：
//   站立跳 jumpV=6.9    → 实测 ~1.30m（舒服跳上 1.2m 木箱、越过 1.05m 护栏）
//   蹲跳   jumpVLow=7.35 → 实测 ~1.48m（可上 1.4m 矮障碍/双层箱沿）
// 上升段重力 17.5（滞空感）、下落段 26（落地干脆，起跳/落地节奏分明）
export const MOVE = {
  run: 5.2, walk: 2.7, crouch: 2.3, air: 0.4, accel: 14,
  gravity: 20,        // 兼容旧引用
  gravityUp: 17.5,    // 上升段重力
  gravityDown: 26,    // 下落段重力
  jumpV: 6.9,
  jumpVLow: 7.35,
};

/* P1-7：固定 60Hz 子步推进，消除跳跃高度对帧率的依赖。
 * 根因（报告第 3 章）：旧 stepPlayer 用可变 dt 先算一个「整帧常量 vy」，再把 y 位移
 * 拆成若干子步线性外推，重力只在整帧边界衰减一次 → 20fps 单帧 50ms 内上升段重力
 * 被少算，站跳/蹲跳顶点比 60fps 低约 11cm，1.4m 窗口在弱机上打不开。
 * 方案：把每帧 dt 拆成若干 FIXED_STEP_DT(1/60s) 子步，每子步完整重算速度/重力/碰撞。
 * - dt <= FIXED_STEP_DT 时仍是一次积分，60fps 行为与 v1.3.2 逐位一致（既有物理基线零回归）；
 * - 余数在本帧内消化，不跨帧累加，避免 rAF 抖动造成某帧 0 步 / 2 步的确定性漂移；
 * - MOVE 数值、非对称重力曲线、水平子步、台阶吸附均未改动，手感不变。 */
export const FIXED_STEP_DT = 1 / 60;
const MAX_SUBSTEPS = 16;

function integrateStep(b, wishX, wishZ, dt, opts) {
  // b: {x,y,z,vx,vz,vy,crouch,grounded,height}
  // opts.speedMul（v1.3.0 批次 3）：骨折 -50% 移速等状态乘数，默认 1，向后兼容旧调用。
  const speedMul = (opts && opts.speedMul > 0) ? opts.speedMul : 1;
  const speed = (b.crouch ? MOVE.crouch : (opts && opts.walk ? MOVE.walk : MOVE.run)) * speedMul;
  const wl = Math.hypot(wishX, wishZ);
  let tx = 0, tz = 0;
  if (wl > 0.001) { tx = wishX / wl * speed; tz = wishZ / wl * speed; }
  const a = (b.grounded ? MOVE.accel : MOVE.accel * MOVE.air) * dt;
  b.vx += (tx - b.vx) * Math.min(1, a);
  b.vz += (tz - b.vz) * Math.min(1, a);

  // 水平移动子步化：每子步位移 ≤2cm 并立即解算碰撞（接触接近连续，推离量小、无大回弹）
  const moveLen = Math.hypot(b.vx, b.vz) * dt;
  const nSubXZ = Math.min(5, 1 + Math.floor(moveLen / 0.02));
  const subDtXZ = dt / nSubXZ;
  for (let i = 0; i < nSubXZ; i++) {
    b.x += b.vx * subDtXZ;
    b.z += b.vz * subDtXZ;
    b.world.resolveXZ(b, b.radius);
  }

  // 垂直：非对称重力曲线（上升滞空 / 下落干脆）
  const vy = Math.max(-MAX_FALL, b.vy - (b.vy > 0 ? MOVE.gravityUp : MOVE.gravityDown) * dt);
  b.vy = vy;
  // 低帧率/高速下落时垂直子步积分，保证顶面吸附不穿透
  const nSub = Math.max(1, Math.ceil(Math.abs(vy) * dt / (STEP_UP * 0.8)));
  const subDt = dt / nSub;
  for (let i = 0; i < nSub; i++) {
    b.y += vy * subDt;
    const g = b.world.groundAt(b.x, b.z, b.y, b.radius);
    if (b.y <= g) {
      if (b.vy < -LAND_V && opts && opts.onLand) opts.onLand(Math.min(1, (-b.vy - LAND_V) / 7));
      b.y = g; b.vy = 0; b.grounded = true;
      break;
    }
    if (i === nSub - 1) b.grounded = false;
  }
  // 步进上台阶：贴地时若有更高支撑则抬升
  if (b.grounded) {
    const g2 = b.world.groundAt(b.x, b.z, b.y + STEP_UP * 0.9, b.radius);
    if (g2 > b.y && g2 - b.y <= STEP_UP) b.y = g2;
  }
}

export function stepPlayer(b, wishX, wishZ, dt, opts) {
  if (!(dt > 0)) return;
  let remain = dt;
  let n = 0;
  while (remain > 1e-9 && n < MAX_SUBSTEPS) {
    const h = remain >= FIXED_STEP_DT ? FIXED_STEP_DT : remain;
    integrateStep(b, wishX, wishZ, h, opts);
    remain -= h;
    n++;
  }
}
