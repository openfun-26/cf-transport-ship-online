/* 远端玩家（v1.3.0 · 第 7 章增强）：程序化士兵模型、快照缓冲插值、命中判定盒、死亡倒地
 * A10：手部与枪握持贴合（手掌/指节贴到握把与护木）、极端俯仰不穿模（tpitch 钳制）、
 *      跑动姿态自然（摆臂反相 + 前倾）、队色识别条（臂章/头盔/背心）、死亡倒地动画与尸体短时残留。
 * 对外接口不变：RemotePlayers / pushSnapshot / handleJoin / handleLeave / handleRespawn / get /
 *      playFire / markDead / update / setCamPos / hitMeshes / flashHit；快照插值与命中盒逻辑不改。
 * 注：士兵材质全部 MeshLambertMaterial（无 metalness/envMap，无全黑风险；现有 art-smoke 断言）。
 * 朝向：模型面朝本地 +z，group.rotation.y = tyaw + π（与玩家视线方向一致）。
 */
import * as THREE from 'three';

/* ---------- v1.3.3 阶段 A：可独立验证的常量与纯逻辑 ---------- */
/* P0-5 命中盒重排（保持 userData={remoteId,part} 与 hitMeshes() 数组契约不变）。
 * 旧值：头球 r=0.28@y=1.62（覆盖 1.34~1.90），体盒 0.85×1.72×0.7@y=0.9（覆盖 0.04~1.76）；
 * 正面平射时体盒前表面 z=+0.35 比头球前表面 z=+0.28 更靠近射手 7cm，intersectObjects 取
 * 最近命中 → 瞄头几乎必判 body。新值把体盒顶下压到 1.36（头球下缘），头球缩到 r=0.26：
 * 头部高度 1.36~1.88 只剩头球一个可命中体，正面/背面双向一致，不引入 z 前后不对称。 */
export const HITBOX = {
  headRadius: 0.26, headY: 1.62,
  bodyW: 0.85, bodyH: 1.32, bodyD: 0.7, bodyY: 0.70,
};
/* P1-11 远端插值时间轴：服务端 snapshot.time 为 Date.now() 毫秒绝对值，
 * 本地 update 用 performance.now() 单调毫秒。首次收到带 time 的快照时一次性校准
 * offset = localMonotonic - serverTime，之后固定复用，避免两套时钟逐帧相减造成跳变。 */
export const INTERP_DELAY = 0.12;   // 120ms 插值延迟
export const EXTRAP_LIMIT = 0.1;    // 最多 100ms 线性外推
export function alignSnapshotTime(snapTime, localMs, offset) {
  if (typeof snapTime === 'number' && isFinite(snapTime) && snapTime > 0) {
    const off = (offset === null || offset === undefined) ? localMs - snapTime : offset;
    return { offset: off, time: (snapTime + off) / 1000 };
  }
  return { offset, time: localMs / 1000 }; // 无 time（旧服务端 / 单测）退化为本地时间轴
}
/* 用最后两个快照的速度线性外推；extra 在调用方已按 EXTRAP_LIMIT 钳制，此处再兜底一次 */
export function extrapolateValue(prev, cur, span, extra) {
  const e = Math.min(EXTRAP_LIMIT, Math.max(0, extra));
  if (!(span > 1e-3) || e <= 0) return cur;
  return cur + (cur - prev) / span * e;
}
/* flags 位（moving/crouch）由 0/1 突变改为连续趋近，消除蹲起/启停的瞬间跳变 */
export function smoothFlag(cur, target, dt) {
  return cur + (target - cur) * Math.min(1, Math.max(0, dt) * 10);
}

const TEAM_COLORS = {
  BL: { body: 0x2f3134, accent: 0x1a1c1f, vest: 0x232529, helmet: 0x202226, skin: 0xb98d68, strap: 0x9c3128, pouch: 0x3a3d42, trim: 0xb03a2e },
  GR: { body: 0x4a5c72, accent: 0x303d4c, vest: 0x3a4a5e, helmet: 0x41526a, skin: 0xb98d68, strap: 0x2d4a2f, pouch: 0x556680, trim: 0x7fa8d4 },
};

function nameSprite(name, team) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px "Microsoft YaHei", sans-serif';
  g.textAlign = 'center';
  const color = team === 'GR' ? '#6fb3ff' : '#ff7a6f';
  g.fillStyle = 'rgba(0,0,0,0.45)';
  const w = g.measureText(name).width + 20;
  g.fillRect(128 - w / 2, 8, w, 44);
  g.fillStyle = color; g.fillText(name, 128, 40);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: true }));
  sp.scale.set(2.2, 0.55, 1); sp.position.y = 2.15;
  return sp;
}

export class RemotePlayers {
  constructor(scene, physics) {
    this.scene = scene;
    this.physics = physics;
    this.players = new Map();
    this.buffer = [];       // 快照缓冲 [{time, ps}]，time 为服务端时间轴校准后的本地秒
    this.delay = INTERP_DELAY; // 插值延迟 120ms
    this._clockOffset = null;  // P1-11：本地单调时钟 - 服务端 time，一次性校准
    this.myId = null;
    this.onHitEffect = null;
    this._buildGeoCache();
    this._buildMatCache();
    this._flashMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  }

  _buildGeoCache() {
    const G = THREE;
    this.geo = {
      chest: new G.BoxGeometry(0.42, 0.38, 0.24),
      abdomen: new G.BoxGeometry(0.32, 0.22, 0.21),
      hips: new G.BoxGeometry(0.34, 0.18, 0.23),
      vest: new G.BoxGeometry(0.46, 0.3, 0.3),
      vestCol: new G.BoxGeometry(0.1, 0.28, 0.31),
      pack: new G.BoxGeometry(0.32, 0.3, 0.14),
      belt: new G.BoxGeometry(0.38, 0.06, 0.25),
      pouch: new G.BoxGeometry(0.08, 0.1, 0.05),
      radio: new G.BoxGeometry(0.07, 0.1, 0.045),
      antenna: new G.CylinderGeometry(0.006, 0.006, 0.16, 5),
      buckle: new G.BoxGeometry(0.07, 0.05, 0.02),
      collar: new G.BoxGeometry(0.2, 0.06, 0.22),
      head: new G.SphereGeometry(0.145, 10, 9),
      jaw: new G.BoxGeometry(0.14, 0.08, 0.1),
      helmet: new G.SphereGeometry(0.175, 12, 8, 0, Math.PI * 2, 0, Math.PI / 1.7),
      brim: new G.CylinderGeometry(0.18, 0.18, 0.03, 12, 1, false, 0, Math.PI),
      nvg: new G.BoxGeometry(0.055, 0.045, 0.05),
      goggleBand: new G.BoxGeometry(0.3, 0.06, 0.28),
      visor: new G.BoxGeometry(0.21, 0.05, 0.03),
      neckGeo: new G.CylinderGeometry(0.06, 0.07, 0.1, 7),
      thigh: new G.CylinderGeometry(0.088, 0.072, 0.4, 7),
      shin: new G.CylinderGeometry(0.07, 0.056, 0.4, 7),
      boot: new G.BoxGeometry(0.14, 0.09, 0.27),
      kneePad: new G.BoxGeometry(0.1, 0.08, 0.06),
      upperArm: new G.CylinderGeometry(0.06, 0.052, 0.28, 7),
      foreArm: new G.CylinderGeometry(0.05, 0.044, 0.22, 7),
      glove: new G.BoxGeometry(0.085, 0.09, 0.1),
      shoulderPad: new G.SphereGeometry(0.08, 8, 7),
      gunBody: new G.BoxGeometry(0.055, 0.1, 0.46),
      gunBarrel: new G.CylinderGeometry(0.016, 0.016, 0.3, 6),
      gunMag: new G.BoxGeometry(0.04, 0.13, 0.06),
      gunStock: new G.BoxGeometry(0.04, 0.075, 0.16),
      gunSight: new G.BoxGeometry(0.024, 0.045, 0.05),
      gunGrip: new G.BoxGeometry(0.03, 0.07, 0.045),
      gunGuard: new G.BoxGeometry(0.04, 0.05, 0.16),
      // A10 新增：手部贴合 / 队色识别条 / 细节
      palm: new G.BoxGeometry(0.085, 0.05, 0.1),
      finger: new G.BoxGeometry(0.02, 0.032, 0.052),
      glovePlate: new G.BoxGeometry(0.07, 0.03, 0.08),
      teamStripe: new G.BoxGeometry(0.1, 0.032, 0.02),
      helmetStripe: new G.BoxGeometry(0.022, 0.03, 0.12),
      vestTrim: new G.BoxGeometry(0.3, 0.02, 0.02),
      kneeStrap: new G.BoxGeometry(0.11, 0.02, 0.02),
      bootSole: new G.BoxGeometry(0.15, 0.02, 0.28),
      earProt: new G.BoxGeometry(0.03, 0.06, 0.05),
      chinStrap: new G.BoxGeometry(0.14, 0.012, 0.012),
      gunRail: new G.BoxGeometry(0.03, 0.012, 0.2),
      gunScrew: new G.CylinderGeometry(0.004, 0.004, 0.012, 6),
      gunGripPad: new G.BoxGeometry(0.034, 0.06, 0.02),
      gunForePad: new G.BoxGeometry(0.05, 0.03, 0.05),
    };
    this.headHitGeo = new THREE.SphereGeometry(HITBOX.headRadius, 8, 6);
    this.bodyHitGeo = new THREE.BoxGeometry(HITBOX.bodyW, HITBOX.bodyH, HITBOX.bodyD);
    this.hitMat = new THREE.MeshBasicMaterial({ visible: false });
  }

  _buildMatCache() {
    this.mats = {};
    for (const team in TEAM_COLORS) {
      const c = TEAM_COLORS[team];
      // 全部 MeshLambertMaterial（现有 art-smoke 断言：无全黑风险）
      this.mats[team] = {
        body: new THREE.MeshLambertMaterial({ color: c.body }),
        accent: new THREE.MeshLambertMaterial({ color: c.accent }),
        vest: new THREE.MeshLambertMaterial({ color: c.vest }),
        helmet: new THREE.MeshLambertMaterial({ color: c.helmet }),
        skin: new THREE.MeshLambertMaterial({ color: c.skin }),
        boot: new THREE.MeshLambertMaterial({ color: 0x1d1f22 }),
        glove: new THREE.MeshLambertMaterial({ color: 0x2a2d31 }),
        strap: new THREE.MeshLambertMaterial({ color: c.strap }),
        pouch: new THREE.MeshLambertMaterial({ color: c.pouch }),
        trim: new THREE.MeshLambertMaterial({ color: c.trim }),
        trimBright: new THREE.MeshLambertMaterial({ color: c.trim }),
        visor: new THREE.MeshLambertMaterial({ color: 0x12161c }),
        gun: new THREE.MeshLambertMaterial({ color: 0x24262a }),
        gunDark: new THREE.MeshLambertMaterial({ color: 0x17181b }),
        glovePlate: new THREE.MeshLambertMaterial({ color: 0x3a3e44 }),
        sole: new THREE.MeshLambertMaterial({ color: 0x101114 }),
      };
    }
  }

  pushSnapshot(snap) {
    // P1-11：改用服务端 snapshot.time（毫秒）+ 一次性时钟偏移校准，不再逐包用
    // performance.now() 打本地时间戳（旧实现丢弃 time，丢包即冻结、时钟漂移即跳变）。
    const localMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const a = alignSnapshotTime(snap && snap.time, localMs, this._clockOffset);
    this._clockOffset = a.offset;
    this.buffer.push({ time: a.time, ps: snap.ps });
    if (this.buffer.length > 12) this.buffer.shift();
  }

  handleJoin(p) { this.get(p.id, p.name, p.team); }
  handleLeave(id) {
    const r = this.players.get(id);
    if (r) { this.scene.remove(r.group); this.players.delete(id); }
  }
  handleRespawn(id) {
    const r = this.players.get(id);
    if (r) { r.dead = false; r.group.visible = true; r.deathAnim = 0; r.corpseT = 0; r.group.rotation.x = 0; r.group.rotation.z = 0; r.plate.visible = true; }
  }

  get(id, name, team) {
    let r = this.players.get(id);
    if (r) return r;
    const m = this.mats[team] || this.mats.BL;
    const G = this.geo;
    const group = new THREE.Group();
    const mesh = (geo, mat, parent) => { const o = new THREE.Mesh(geo, mat); o.castShadow = true; parent.add(o); return o; };

    /* ---- 躯干（枢轴在髋部 y=0.9；面朝本地 +z） ---- */
    const bodyPivot = new THREE.Group(); bodyPivot.position.y = 0.9; group.add(bodyPivot);
    const hips = mesh(G.hips, m.accent, bodyPivot); hips.position.y = 0.02;
    const abdomen = mesh(G.abdomen, m.body, bodyPivot); abdomen.position.y = 0.21;
    const chest = mesh(G.chest, m.body, bodyPivot); chest.position.y = 0.5;
    mesh(G.collar, m.accent, bodyPivot).position.set(0, 0.66, 0.01);
    const vest = mesh(G.vest, m.vest, bodyPivot); vest.position.set(0, 0.52, 0.02);
    const vestL = mesh(G.vestCol, m.vest, bodyPivot); vestL.position.set(-0.18, 0.52, 0.02);
    const vestR = mesh(G.vestCol, m.vest, bodyPivot); vestR.position.set(0.18, 0.52, 0.02);
    mesh(G.pouch, m.pouch, bodyPivot).position.set(-0.09, 0.42, 0.16);
    mesh(G.pouch, m.pouch, bodyPivot).position.set(0.09, 0.42, 0.16);
    mesh(G.pouch, m.trim, bodyPivot).position.set(0.17, 0.62, 0.15);
    mesh(G.radio, m.gunDark, bodyPivot).position.set(-0.15, 0.62, 0.14);
    mesh(G.antenna, m.gunDark, bodyPivot).position.set(-0.15, 0.74, 0.12);
    const belt = mesh(G.belt, m.accent, bodyPivot); belt.position.y = 0.09;
    mesh(G.buckle, m.trim, bodyPivot).position.set(0, 0.09, 0.13);
    const pack = mesh(G.pack, m.vest, bodyPivot); pack.position.set(0, 0.52, -0.19);
    const strapL = mesh(G.belt, m.strap, bodyPivot); strapL.position.set(-0.12, 0.55, 0.04); strapL.rotation.z = 0.5;
    const strapR = mesh(G.belt, m.strap, bodyPivot); strapR.position.set(0.12, 0.55, 0.04); strapR.rotation.z = -0.5;
    // 队色识别条（背心横条 + 肩章）
    mesh(G.vestTrim, m.trimBright, bodyPivot).position.set(0, 0.66, 0.17);
    mesh(G.teamStripe, m.trimBright, bodyPivot).position.set(0.19, 0.63, 0.04);

    /* ---- 头部（颈+脸+护目镜+盔+帽檐+盔前附件） ---- */
    const headGroup = new THREE.Group(); headGroup.position.y = 0.62; bodyPivot.add(headGroup);
    mesh(G.neckGeo, m.skin, headGroup).position.y = 0.02;
    const head = mesh(G.head, m.skin, headGroup); head.position.y = 0.16;
    mesh(G.jaw, m.skin, headGroup).position.set(0, 0.09, 0.03);
    mesh(G.goggleBand, m.gunDark, headGroup).position.set(0, 0.2, 0.01);
    mesh(G.visor, m.visor, headGroup).position.set(0, 0.2, 0.15);
    const helmet = mesh(G.helmet, m.helmet, headGroup); helmet.position.y = 0.22;
    const brim = mesh(G.brim, m.helmet, headGroup); brim.position.set(0, 0.14, 0.09); brim.rotation.x = Math.PI / 2.1;
    mesh(G.nvg, m.gunDark, headGroup).position.set(0, 0.27, 0.16);
    mesh(G.helmetStripe, m.trimBright, headGroup).position.set(0, 0.275, 0);
    mesh(G.earProt, m.helmet, headGroup).position.set(0.16, 0.2, 0);
    mesh(G.earProt, m.helmet, headGroup).position.set(-0.16, 0.2, 0);
    mesh(G.chinStrap, m.gunDark, headGroup).position.set(0, 0.08, 0.12);

    /* ---- 腿 ---- */
    const mkLeg = (side) => {
      const hip = new THREE.Group(); hip.position.set(0.1 * side, 0.88, 0); group.add(hip);
      mesh(G.thigh, m.accent, hip).position.y = -0.2;
      const knee = new THREE.Group(); knee.position.y = -0.4; hip.add(knee);
      mesh(G.shin, m.accent, knee).position.y = -0.2;
      mesh(G.kneePad, m.vest, knee).position.set(0, -0.02, 0.04);
      mesh(G.kneeStrap, m.gunDark, knee).position.set(0, -0.06, 0.02);
      const boot = mesh(G.boot, m.boot, knee); boot.position.set(0, -0.42, 0.04);
      mesh(G.bootSole, m.sole, knee).position.set(0, -0.47, 0.04);
      return { hip, knee };
    };
    const legL = mkLeg(-1), legR = mkLeg(1);

    /* ---- 手臂（肩→大臂→肘→小臂→手套 + A10 手掌/指节贴合 + 臂章） ---- */
    const mkArm = (side) => {
      const shoulder = new THREE.Group(); shoulder.position.set(0.25 * side, 1.43, 0); group.add(shoulder);
      mesh(G.shoulderPad, m.vest, shoulder);
      mesh(G.teamStripe, m.trimBright, shoulder).position.set(side * 0.055, -0.05, 0.085); // 队色臂章
      mesh(G.upperArm, m.body, shoulder).position.y = -0.14;
      const elbow = new THREE.Group(); elbow.position.y = -0.28; shoulder.add(elbow);
      mesh(G.foreArm, m.body, elbow).position.y = -0.11;
      mesh(G.glove, m.glove, elbow).position.set(0, -0.24, 0.01);
      // 手掌 + 指节（贴合枪握把/护木，随小臂动作）
      const palm = mesh(G.palm, m.glove, elbow); palm.position.set(0, -0.255, 0.05);
      for (let i = 0; i < 3; i++) mesh(G.finger, m.glovePlate, elbow).position.set((i - 1) * 0.024, -0.26, 0.09);
      mesh(G.glovePlate, m.glovePlate, elbow).position.set(0, -0.225, 0.05);
      return { shoulder, elbow, palm };
    };
    const armL = mkArm(-1), armR = mkArm(1);

    /* ---- 枪（面朝 +z）+ A10 握持贴合挂点 ---- */
    const gun = new THREE.Group();
    mesh(G.gunBody, m.gun, gun).position.set(0, 0, 0.05);
    const gbar = mesh(G.gunBarrel, m.gunDark, gun); gbar.rotation.x = Math.PI / 2; gbar.position.set(0, 0.01, 0.36);
    mesh(G.gunMag, m.gunDark, gun).position.set(0, -0.1, 0.12);
    mesh(G.gunStock, m.gun, gun).position.set(0, -0.01, -0.2);
    mesh(G.gunSight, m.gunDark, gun).position.set(0, 0.07, 0.1);
    mesh(G.gunGrip, m.gunDark, gun).position.set(0, -0.08, -0.02);
    mesh(G.gunGuard, m.gun, gun).position.set(0, -0.01, 0.28);
    mesh(G.gunRail, m.gunDark, gun).position.set(0, 0.06, 0.02);
    mesh(G.gunScrew, m.trim, gun).position.set(0.02, 0.068, -0.06);
    mesh(G.gunGripPad, m.glovePlate, gun).position.set(0, -0.08, 0.005);  // 右手握把贴合
    mesh(G.gunForePad, m.glovePlate, gun).position.set(0, -0.03, 0.24);   // 左手护木贴合
    gun.position.set(0.14, 1.2, 0.3);
    gun.rotation.y = 0.04;
    group.add(gun);
    const muzzleRef = new THREE.Object3D(); muzzleRef.position.set(0, 0.01, 0.52); gun.add(muzzleRef);
    // 握持挂点（供贴合参考，不改变命中盒）
    const gripAnchor = new THREE.Object3D(); gripAnchor.position.set(0.14, 1.12, 0.28); gun.add(gripAnchor);
    const foreAnchor = new THREE.Object3D(); foreAnchor.position.set(0.14, 1.19, 0.54); gun.add(foreAnchor);

    /* ---- 命中判定盒（不可见） ---- */
    const bodyHit = new THREE.Mesh(this.bodyHitGeo, this.hitMat);
    bodyHit.position.y = HITBOX.bodyY; bodyHit.userData = { remoteId: id, part: 'body' };
    const headHit = new THREE.Mesh(this.headHitGeo, this.hitMat);
    headHit.position.y = HITBOX.headY; headHit.userData = { remoteId: id, part: 'head' };
    group.add(bodyHit, headHit);

    const plate = nameSprite(name, team); group.add(plate);
    group.visible = false; this.scene.add(group);
    r = {
      id, name, team, group, legL, legR, armL, armR, gun, plate, torso: chest, head, helmet,
      bodyHit, headHit, headGroup, muzzleRef, muzzle: muzzleRef, bodyPivot, gripAnchor, foreAnchor,
      gunBaseX: 0.14, gunBaseY: 1.2, gunBaseZ: 0.3,
      fireAnim: 0, fireMelee: false,
      dead: false, deathAnim: 0, corpseT: 0, walkPhase: 0,
      idleSeed: Math.random() * Math.PI * 2,
      cx: 0, cy: 1, cz: 0, cyaw: 0, cpitch: 0,
      tx: 0, ty: 1, tz: 0, tyaw: 0, tpitch: 0,
      moving: 0, crouch: 0, weapon: 'ak47',
      hp: 100, kills: 0, deaths: 0,
      bobY: 0, bodyLean: 0, fallDir: 1,
    };
    this.players.set(id, r);
    return r;
  }

  playFire(id, melee) {
    const r = this.players.get(id);
    if (!r || r.dead) return;
    r.fireAnim = 1; r.fireMelee = !!melee;
    r.fireCount = (r.fireCount || 0) + 1;
    if (!melee) {
      const p = new THREE.Vector3();
      r.muzzleRef.getWorldPosition(p);
      if (this.onMuzzle) this.onMuzzle(p);
    }
  }

  markDead(id) {
    const r = this.players.get(id);
    if (!r) return;
    if (!r.dead) { r.dead = true; r.deathAnim = 1; r.corpseT = 3.2; r.fallDir = Math.random() < 0.5 ? 1 : -1; }
  }

  update(dt, now) {
    const renderT = now / 1000 - this.delay;
    let s0 = null, s1 = null;
    for (let i = 0; i < this.buffer.length - 1; i++) {
      if (this.buffer[i].time <= renderT && this.buffer[i + 1].time >= renderT) { s0 = this.buffer[i]; s1 = this.buffer[i + 1]; break; }
    }
    const last = this.buffer[this.buffer.length - 1] || null;
    if (!s0) {
      // P1-11：渲染时刻已越过最新快照（丢包/抖动）时，必须取「最后两包」做外推基准。
      // 旧实现在这里令 s0 = s1 = 最新一包，速度为零 → 丢包即冻结，外推无从谈起。
      if (last && renderT > last.time && this.buffer.length >= 2) {
        s0 = this.buffer[this.buffer.length - 2]; s1 = last;
      } else {
        s0 = s1 = last;
      }
    }
    const states = new Map();
    // P1-11：最新快照落后于渲染时刻（丢包/抖动）时，按最后两包的速度线性外推，
    // 最多 EXTRAP_LIMIT(100ms)；超出即钳住，既不无限滑步也不冻结。
    let span = 0, extra = 0;
    if (s0 && s1) {
      span = Math.max(1e-4, s1.time - s0.time);
      extra = Math.min(EXTRAP_LIMIT, Math.max(0, renderT - s1.time));
      const a = Math.min(1, Math.max(0, (renderT - s0.time) / span));
      for (const p of s1.ps) { const q = s0.ps.find(x => x[0] === p[0]); states.set(p[0], { a, q, p }); }
    }
    for (const [id, p] of states) {
      if (id === this.myId) continue;
      let r = this.players.get(id);
      if (!r) r = this.get(id, p.p[13], p.p[14]);
      const [pid, x, y, z, yaw, pitch, hp, dead, weapon, flags] = p.p;
      const prev = p.q ? [p.q[1], p.q[2], p.q[3], p.q[4], p.q[5]] : [x, y, z, yaw, pitch];
      const canExtrap = extra > 0 && !!p.q && span > 1e-3;
      r.tx = canExtrap ? extrapolateValue(prev[0], x, span, extra) : prev[0] + (x - prev[0]) * p.a;
      r.ty = canExtrap ? extrapolateValue(prev[1], y, span, extra) : prev[1] + (y - prev[1]) * p.a;
      r.tz = canExtrap ? extrapolateValue(prev[2], z, span, extra) : prev[2] + (z - prev[2]) * p.a;
      let dy = yaw - prev[3];
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      r.tyaw = prev[3] + dy * p.a; r.tpitch = prev[4] + (pitch - prev[4]) * p.a;
      // P1-11：flags 由 0/1 突变改为平滑过渡（旧实现直接取 s1，蹲起/启停瞬间跳变）
      r.moving = smoothFlag(r.moving, (flags & 1) ? 1 : 0, dt);
      r.crouch = smoothFlag(r.crouch, (flags & 2) ? 1 : 0, dt);
      r.weapon = weapon; r.hp = hp;
      const nowDead = !!dead;
      if (nowDead && !r.dead) { r.dead = true; r.deathAnim = 1; r.corpseT = 3.2; r.fallDir = Math.random() < 0.5 ? 1 : -1; }
      if (!nowDead && r.dead) { r.dead = false; r.deathAnim = 0; r.corpseT = 0; r.group.rotation.x = 0; r.group.rotation.z = 0; }
      r.group.visible = true;
    }

    for (const r of this.players.values()) {
      r.group.position.set(r.tx, r.ty + r.bobY, r.tz);
      // 朝向修复：模型面朝本地 +z，视线方向 (-sin yaw,0,-cos yaw) → +π 偏移
      r.group.rotation.y = r.tyaw + Math.PI;
      // A10 极端俯仰钳制（防头/枪穿模）
      const tp = Math.max(-1.35, Math.min(1.35, r.tpitch || 0));
      r.headGroup.rotation.x = -tp * 0.6;
      const breathe = (r.moving < 0.05 && !r.dead) ? Math.sin(now / 1000 * 1.8 + r.idleSeed) : 0;
      r.bodyPivot.position.y = 0.9 + breathe * 0.01;
      // 双手持枪姿态（rotation.x 负值把手臂摆向前方 +z）
      const aim = -0.9 - tp * 0.8;
      const sway = (r.moving > 0.05 && !r.dead) ? Math.sin(r.walkPhase) * 0.05 : breathe * 0.02;
      r.armR.shoulder.rotation.x = aim + r.bodyLean;
      r.armR.shoulder.rotation.z = -0.15 + sway;
      r.armR.elbow.rotation.x = -0.5;
      r.armL.shoulder.rotation.x = aim - 0.3 + r.bodyLean;
      r.armL.shoulder.rotation.z = 0.5 - sway;
      r.armL.elbow.rotation.x = -0.55;
      // A10 手掌贴合握把/护木（随枪俯仰微调前伸）
      if (r.armR.palm) r.armR.palm.position.z = 0.05 + tp * 0.03;
      if (r.armL.palm) r.armL.palm.position.z = 0.05 + tp * 0.03;
      // 步态：大腿摆动 + 膝盖弯曲 + 身体起伏 + 摆臂反相 + 前倾
      if (r.moving > 0.05 && !r.dead) {
        r.walkPhase += dt * (r.crouch > 0.5 ? 6.5 : 9);
        const sw = Math.sin(r.walkPhase);
        r.legL.hip.rotation.x = sw * 0.55; r.legR.hip.rotation.x = -sw * 0.55;
        r.legL.knee.rotation.x = Math.max(0, -Math.cos(r.walkPhase)) * 0.9;
        r.legR.knee.rotation.x = Math.max(0, Math.cos(r.walkPhase)) * 0.9;
        r.bobY = Math.abs(Math.cos(r.walkPhase)) * 0.045;
        r.bodyLean = 0.10;
        r.armR.shoulder.rotation.x = aim + r.bodyLean - sw * 0.06;
        r.armL.shoulder.rotation.x = aim - 0.3 + r.bodyLean + sw * 0.06;
      } else {
        r.legL.hip.rotation.x *= 0.8; r.legR.hip.rotation.x *= 0.8;
        r.legL.knee.rotation.x *= 0.8; r.legR.knee.rotation.x *= 0.8;
        r.bobY *= 0.8; r.bodyLean = 0;
      }
      r.gun.rotation.x = -tp;
      // 开火动画（后坐 / 挥刀）
      if (r.fireAnim > 0) {
        r.fireAnim = Math.max(0, r.fireAnim - dt * 6);
        if (r.fireMelee) r.armR.shoulder.rotation.x = -1.6 - Math.sin((1 - r.fireAnim) * Math.PI) * 0.9;
        else {
          r.armR.shoulder.rotation.x = aim - r.fireAnim * 0.1;
          r.gun.position.z = r.gunBaseZ - r.fireAnim * 0.05;
          r.gun.rotation.x = -tp + r.fireAnim * 0.08;
        }
      } else r.gun.position.z = r.gunBaseZ;
      // P1-11：蹲起高度按平滑后的连续量过渡，不再 0.72/1 二值跳变
      const crouchScale = 1 - 0.28 * Math.min(1, Math.max(0, r.crouch));
      r.group.scale.y = r.group.scale.y + (crouchScale - r.group.scale.y) * Math.min(1, dt * 10);
      // A10 死亡倒地 + 尸体短时残留（倒地姿态持续到重生，名牌隐藏）
      if (r.dead) {
        if (r.deathAnim > 0) {
          r.deathAnim = Math.max(0, r.deathAnim - dt * 1.4);
          const k = 1 - r.deathAnim;
          r.group.rotation.x = k * Math.PI / 2 * 0.92;
          r.group.rotation.z = k * (r.fallDir || 1) * 0.3;
          r.group.position.y = r.ty + (1 - r.deathAnim) * 0.08;
          r.legL.hip.rotation.x = k * 0.5; r.legR.hip.rotation.x = k * 0.2;
          r.legL.knee.rotation.x = k * 0.6; r.legR.knee.rotation.x = k * 0.3;
          r.armR.shoulder.rotation.z = -0.15 + k * 0.5; r.armL.shoulder.rotation.z = 0.5 - k * 0.5;
          r.headGroup.rotation.x = -0.2 * k;
        }
        if (r.corpseT > 0) {
          r.corpseT -= dt;
          // 残留期内轻微下沉（落地感），不隐藏 group（快照仍会设 visible=true）
          r.group.position.y = r.ty + Math.max(-0.04, (r.corpseT - 3.2) * 0.02);
        }
        r.plate.visible = false;
      } else {
        r.group.rotation.z = 0;
        r.plate.visible = true;
        const camDist = this._camPos ? r.group.position.distanceTo(this._camPos) : 10;
        r.plate.visible = camDist < 45;
      }
    }
  }

  setCamPos(p) { this._camPos = p; }

  hitMeshes() {
    const arr = [];
    for (const r of this.players.values()) if (!r.dead && r.group.visible) arr.push(r.bodyHit, r.headHit);
    return arr;
  }

  flashHit(id) {
    const r = this.players.get(id);
    if (!r) return;
    r.torso.material = this._flashMat;
    clearTimeout(r._flashT);
    r._flashT = setTimeout(() => { try { r.torso.material = this.mats[r.team].body; } catch (e) {} }, 90);
  }

  /* P1-13：每局重建 RemotePlayers，解绑 flash 定时器并释放共享几何/材质缓存。
   * 名牌 CanvasTexture 由 game.js 的 disposeScene(scene) 遍历 material.map 统一释放。 */
  dispose() {
    for (const r of this.players.values()) {
      try { clearTimeout(r._flashT); } catch (e) {}
      try { this.scene.remove(r.group); } catch (e) {}
    }
    this.players.clear();
    this.buffer.length = 0;
    this._clockOffset = null;
    try { for (const k in this.geo) if (this.geo[k] && this.geo[k].dispose) this.geo[k].dispose(); } catch (e) {}
    try {
      if (this.headHitGeo) this.headHitGeo.dispose();
      if (this.bodyHitGeo) this.bodyHitGeo.dispose();
      if (this.hitMat) this.hitMat.dispose();
      if (this._flashMat) this._flashMat.dispose();
    } catch (e) {}
    try {
      for (const team in this.mats) for (const k in this.mats[team]) {
        const m = this.mats[team][k]; if (m && m.dispose) m.dispose();
      }
    } catch (e) {}
  }
}
