/* 特效（v1.3.0 · 第 17/25 章增强）：多层枪口焰 / 曳光 / 差异弹着 / 血雾 / 爆炸
 * 新增 A8：手雷抛物线虚线预览（重力真实积分 + 障碍截断 + 随时间淡出）+ 圆形落点环 + 首次弹跳点预测；
 *          弹痕贴花（金属/木/甲板差异化，对象池上限回收，15s 渐隐）；抛壳物理弹跳；
 *          爆炸火光/烟尘/冲击波环/地面焦痕。
 * 对外接口不变：constructor(scene) / tracer / impact / blood / muzzle / explode / update / setCameraQuat
 * 新增方法：nadePreview / hideNadePreview / setNadeObstacles / decal / shellCasing / scorch
 * 全部对象池复用，零每帧分配（预览积分用模块级临时向量）。
 */
import * as THREE from 'three';

/* ---------- 程序化贴图 ---------- */
function makeTex(size, draw, transparent = true) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (!transparent) { g.fillStyle = '#000'; g.fillRect(0, 0, size, size); }
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function radialTex(inner, mid, edge) {
  return makeTex(64, (g, s) => {
    const c = s / 2;
    const grad = g.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0, inner); grad.addColorStop(0.4, mid); grad.addColorStop(1, edge);
    g.fillStyle = grad; g.fillRect(0, 0, s, s);
  });
}
function streakTex() {
  return makeTex(64, (g, s) => {
    const grad = g.createLinearGradient(0, 0, s, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.28)');
    grad.addColorStop(0.85, 'rgba(255,255,255,0.85)');
    grad.addColorStop(1, 'rgba(255,255,255,1)');
    g.fillStyle = grad; g.fillRect(0, s * 0.3, s, s * 0.4);
  });
}
function smokeTex() {
  return makeTex(64, (g, s) => {
    const c = s / 2;
    const grad = g.createRadialGradient(c, c, s * 0.08, c, c, c);
    grad.addColorStop(0, 'rgba(255,255,255,0.85)'); grad.addColorStop(0.5, 'rgba(255,255,255,0.4)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, s, s);
    g.fillStyle = 'rgba(0,0,0,0.28)';
    for (let i = 0; i < 26; i++) { const a = Math.random() * 7, r = Math.random() * c * 0.8; g.beginPath(); g.arc(c + Math.cos(a) * r, c + Math.sin(a) * r, 2 + Math.random() * 5, 0, 7); g.fill(); }
  });
}
function fireTex() {
  return makeTex(128, (g, s) => {
    const c = s / 2;
    const grad = g.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0, 'rgba(255,252,225,1)'); grad.addColorStop(0.22, 'rgba(255,210,120,0.95)');
    grad.addColorStop(0.55, 'rgba(240,120,40,0.65)'); grad.addColorStop(1, 'rgba(120,30,10,0)');
    g.fillStyle = grad; g.beginPath(); g.arc(c, c, c, 0, 7); g.fill();
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * 7, r = c * (0.5 + Math.random() * 0.45);
      g.fillStyle = `rgba(255,${160 + Math.random() * 60 | 0},60,${0.25 + Math.random() * 0.3})`;
      g.beginPath(); g.arc(c + Math.cos(a) * r, c + Math.sin(a) * r, 3 + Math.random() * 9, 0, 7); g.fill();
    }
  });
}
/* 弹痕贴花：金属（亮孔+放射裂纹）/ 木（暗孔+木裂）/ 甲板（灰孔+扬尘） */
function decalTex(kind) {
  return makeTex(64, (g, s) => {
    const c = s / 2;
    g.clearRect(0, 0, s, s);
    const ring = g.createRadialGradient(c, c, 1, c, c, c);
    if (kind === 'metal') {
      ring.addColorStop(0, 'rgba(10,12,16,0.95)'); ring.addColorStop(0.28, 'rgba(120,130,140,0.55)'); ring.addColorStop(0.5, 'rgba(30,34,40,0.25)'); ring.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = ring; g.fillRect(0, 0, s, s);
      g.strokeStyle = 'rgba(200,210,220,0.5)'; g.lineWidth = 1;
      for (let i = 0; i < 6; i++) { const a = i * 1.05; g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a) * c * 0.8, c + Math.sin(a) * c * 0.8); g.stroke(); }
    } else if (kind === 'wood') {
      ring.addColorStop(0, 'rgba(18,10,4,0.95)'); ring.addColorStop(0.3, 'rgba(90,60,30,0.6)'); ring.addColorStop(0.6, 'rgba(40,25,12,0.2)'); ring.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = ring; g.fillRect(0, 0, s, s);
      g.strokeStyle = 'rgba(60,38,18,0.7)'; g.lineWidth = 1.4;
      for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(c - c * 0.8, c - 8 + i * 8); g.lineTo(c + c * 0.8, c - 10 + i * 9); g.stroke(); }
    } else {
      ring.addColorStop(0, 'rgba(15,16,18,0.9)'); ring.addColorStop(0.3, 'rgba(110,112,116,0.5)'); ring.addColorStop(0.62, 'rgba(70,72,76,0.18)'); ring.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = ring; g.fillRect(0, 0, s, s);
    }
  });
}
function scorchTex() {
  return makeTex(64, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c, c, c * 0.05, c, c, c);
    gr.addColorStop(0, 'rgba(8,7,6,0.92)'); gr.addColorStop(0.5, 'rgba(20,16,12,0.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    for (let i = 0; i < 18; i++) { const a = Math.random() * 7, r = Math.random() * c * 0.9; g.beginPath(); g.arc(c + Math.cos(a) * r, c + Math.sin(a) * r, 2 + Math.random() * 6, 0, 7); g.fill(); }
  });
}

/* 木箱区域表（与 map.js 木箱坐标一致，弹着材质判定） */
const CRATE_ZONES = [
  [2.6, -6.2], [3.6, -5.0], [-2.6, 6.2], [-3.6, 5.0], [7.8, -14], [-7.8, 14],
  [0, -18], [1.3, -17], [0, 18], [-1.3, 17], [-4.5, -28], [4.5, 28],
  [-1.5, -9.5], [1.5, 9.5], [9.0, -6], [-9.0, 6],
];
function inCrateZone(p) {
  for (let i = 0; i < CRATE_ZONES.length; i++) {
    const z = CRATE_ZONES[i];
    if (Math.abs(p.x - z[0]) < 0.75 && Math.abs(p.z - z[1]) < 0.75 && p.y < 2.6) return true;
  }
  return false;
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 0, 1);

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this._cameraQuat = new THREE.Quaternion();
    this._nadeHitTest = null;   // 可选：fn(x,y,z)=>bool，遇障碍截断抛物线
    this._gravity = 16;         // 与 game.js 手雷积分一致

    const tGlow = radialTex('rgba(255,255,255,1)', 'rgba(255,255,255,0.45)', 'rgba(255,255,255,0)');
    const tStar = radialTex('rgba(255,240,210,1)', 'rgba(255,190,110,0.6)', 'rgba(255,120,40,0)');
    const tDot = radialTex('rgba(255,255,255,1)', 'rgba(255,255,255,0.7)', 'rgba(255,255,255,0)');
    const tStreak = streakTex();
    const tSmoke = smokeTex();
    const tFire = fireTex();
    const tSoft = radialTex('rgba(255,255,255,0.9)', 'rgba(255,255,255,0.35)', 'rgba(255,255,255,0)');
    this._decalTex = { metal: decalTex('metal'), wood: decalTex('wood'), deck: decalTex('deck') };
    this._scorchTex = scorchTex();

    const quad = (tex, color, blending, opacity = 1) => new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity, blending, depthWrite: false, side: THREE.DoubleSide })
    );

    /* ---- 曳光弹池 ---- */
    this.tracers = [];
    const tGeo = new THREE.BoxGeometry(0.045, 0.045, 1);
    for (let i = 0; i < 32; i++) {
      const m = new THREE.Mesh(tGeo, new THREE.MeshBasicMaterial({ map: tStreak, color: 0xffd27a, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
      const head = quad(tGlow, 0xffe8b0, THREE.AdditiveBlending); head.scale.set(0.16, 0.16, 1); head.visible = false;
      m.visible = false; scene.add(m, head);
      this.tracers.push({ m, head, life: 0 });
    }
    /* ---- 通用粒子池 ---- */
    this.parts = [];
    for (let i = 0; i < 110; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 0.08), new THREE.MeshBasicMaterial({ map: tDot, color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.visible = false; scene.add(m);
      this.parts.push({ m, life: 0, life0: 1, vx: 0, vy: 0, vz: 0, grav: 0, drag: 0, grow: 0, size: 0.08 });
    }
    /* ---- 烟雾池 ---- */
    this.smokes = [];
    for (let i = 0; i < 28; i++) {
      const m = quad(tSmoke, 0x9a9a9a, THREE.NormalBlending, 0); m.visible = false; scene.add(m);
      this.smokes.push({ m, life: 0, life0: 1, vx: 0, vy: 0, vz: 0, grow: 1.5, size: 0.3, spin: 0 });
    }
    /* ---- 血雾池 ---- */
    this.bloods = [];
    for (let i = 0; i < 10; i++) {
      const m = quad(tSoft, 0x8a1414, THREE.NormalBlending, 0); m.visible = false; scene.add(m);
      this.bloods.push({ m, life: 0, life0: 1, vx: 0, vy: 0, vz: 0, grow: 2.2, size: 0.22 });
    }
    /* ---- 爆炸火球 + 冲击波环 ---- */
    this.fires = [];
    for (let i = 0; i < 2; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 12), new THREE.MeshBasicMaterial({ map: tFire, color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.visible = false; scene.add(m); this.fires.push({ m, life: 0 });
    }
    this.rings = [];
    const ringGeo = new THREE.RingGeometry(0.55, 1, 28);
    for (let i = 0; i < 2; i++) {
      const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: tSoft, color: 0xffe0b0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2; m.visible = false; scene.add(m); this.rings.push({ m, life: 0 });
    }
    /* ---- 枪口焰池 ---- */
    this.muzzles = [];
    for (let i = 0; i < 10; i++) {
      const core = quad(tStar, 0xffd9a0, THREE.AdditiveBlending);
      const glow = quad(tGlow, 0xffc878, THREE.AdditiveBlending);
      core.visible = glow.visible = false; scene.add(core, glow);
      this.muzzles.push({ core, glow, life: 0, size: 0.5, rot: 0 });
    }

    /* ---- A8 弹痕贴花池（上限回收，15s 渐隐） ---- */
    this.decals = [];
    const decalGeo = new THREE.PlaneGeometry(0.16, 0.16);
    for (let i = 0; i < 24; i++) {
      const m = new THREE.Mesh(decalGeo, new THREE.MeshBasicMaterial({ map: this._decalTex.deck, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
      m.visible = false; scene.add(m);
      this.decals.push({ m, life: 0, life0: 15 });
    }
    this._di = 0;
    /* ---- A8 抛壳池（物理弹跳 + 滚动） ---- */
    this.shells = [];
    const shellGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.028, 6);
    const shellMat = new THREE.MeshLambertMaterial({ color: 0xc8a24a });
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(shellGeo, shellMat); m.visible = false; scene.add(m);
      this.shells.push({ m, life: 0, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0, bounces: 0 });
    }
    this._shi = 0;
    /* ---- A8 手雷抛物线预览（虚线 + 落点环 + 首次弹跳点） ---- */
    this.previewPts = new Float32Array(40 * 3);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.previewPts, 3));
    this.previewLine = new THREE.Line(pg, new THREE.LineDashedMaterial({ color: 0xffb35c, dashSize: 0.22, gapSize: 0.14, transparent: true, opacity: 0.9, depthWrite: false }));
    this.previewLine.visible = false; this.previewLine.frustumCulled = false; scene.add(this.previewLine);
    this.previewRing = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.36, 28), new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
    this.previewRing.rotation.x = -Math.PI / 2; this.previewRing.visible = false; scene.add(this.previewRing);
    this.previewBounce = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.17, 20), new THREE.MeshBasicMaterial({ color: 0x7ab4ff, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
    this.previewBounce.rotation.x = -Math.PI / 2; this.previewBounce.visible = false; scene.add(this.previewBounce);
    this.previewFade = 0;

    // 动态光
    this.flashLight = new THREE.PointLight(0xffcc88, 0, 9, 2);
    scene.add(this.flashLight);
    this.flashLife = 0;
    this._fi = 0; this._ri = 0; this._mi = 0; this._bi = 0; this._si = 0;

    /* ---- 批次 2 / C4 连杀奖励表现：空袭红圈 / 空投箱 / 直升机 / 小飞机（全部对象池，零每帧分配） ---- */
    this._ksMarks = [];
    const markGeo = new THREE.RingGeometry(0.86, 1, 40);
    const markInnerGeo = new THREE.RingGeometry(0.40, 0.44, 32);
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const ring = new THREE.Mesh(markGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
      ring.rotation.x = -Math.PI / 2;
      const inner = new THREE.Mesh(markInnerGeo, new THREE.MeshBasicMaterial({ color: 0xff8a4a, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
      inner.rotation.x = -Math.PI / 2; inner.position.y = 0.002;
      g.add(ring, inner); g.visible = false; scene.add(g);
      this._ksMarks.push({ g, ring, inner, life: 0, life0: 1 });
    }
    this._ksMarkI = 0;

    this._ksProps = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x4a5238, roughness: 0.82, metalness: 0.1 }));
      const accent = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xff8a2a, roughness: 0.7, metalness: 0.15 }));
      const rotor = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.02, 0.06), new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.6 }));
      const chute = new THREE.Mesh(new THREE.ConeGeometry(0.9, 0.5, 10, 1, true), new THREE.MeshStandardMaterial({ color: 0xd8c8a0, roughness: 0.9, side: THREE.DoubleSide }));
      const trail = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 1.6), new THREE.MeshBasicMaterial({ map: tStreak, color: 0xffb060, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      g.add(body, accent, rotor, chute, trail); g.visible = false; scene.add(g);
      this._ksProps.push({ g, body, accent, rotor, chute, trail, type: '', life: 0, life0: 1, x: 0, y: 0, z: 0, spin: 0 });
    }
    this._ksPropI = 0;
  }

  /* ---------- 曳光弹 ---------- */
  tracer(from, to) {
    _v1.subVectors(to, from);
    const len = _v1.length();
    if (len < 0.5) return;
    let t = null;
    for (const x of this.tracers) if (x.life <= 0) { t = x; break; }
    if (!t) t = this.tracers[this._ti = ((this._ti || 0) + 1) % this.tracers.length];
    const m = t.m, head = t.head;
    m.position.copy(from).addScaledVector(_v1, 0.5);
    m.scale.set(1, 1, len); m.lookAt(to);
    m.material.opacity = 0.95; m.material.color.setHex(0xffd27a); m.visible = true;
    head.position.copy(to); head.material.opacity = 0.9; head.scale.set(0.14, 0.14, 1); head.visible = true;
    t.life = t.life0 = 0.09;
  }

  _spawnPart(pos, color, size, speed, spread, life, grav, drag, grow) {
    let p = null;
    for (const x of this.parts) if (x.life <= 0) { p = x; break; }
    if (!p) return;
    p.m.position.copy(pos); p.m.rotation.set(0, 0, Math.random() * 6.28);
    p.m.material.color.setHex(color); p.m.material.opacity = 1; p.m.material.blending = THREE.AdditiveBlending;
    p.size = size; p.m.scale.set(size, size, 1); p.m.visible = true;
    p.life = p.life0 = life * (0.7 + Math.random() * 0.6);
    p.vx = (Math.random() - 0.5) * speed; p.vy = Math.random() * speed * spread; p.vz = (Math.random() - 0.5) * speed;
    p.grav = grav; p.drag = drag; p.grow = grow || 0;
  }
  _spawnSmoke(pos, color, size, life, vy, grow) {
    const p = this.smokes[this._si = ((this._si || 0) + 1) % this.smokes.length];
    p.m.position.copy(pos); p.m.material.color.setHex(color); p.m.material.opacity = 0.55;
    p.size = size; p.m.scale.set(size, size, 1); p.m.visible = true;
    p.life = p.life0 = life * (0.75 + Math.random() * 0.5);
    p.vx = (Math.random() - 0.5) * 0.6; p.vy = vy * (0.7 + Math.random() * 0.6); p.vz = (Math.random() - 0.5) * 0.6;
    p.grow = grow; p.spin = (Math.random() - 0.5) * 2;
  }

  /* ---------- A8 弹痕贴花（对象池，差异化，15s 渐隐） ---------- */
  decal(pos, normal, material) {
    const kind = material === 'wood' ? 'wood' : (material === 'deck' ? 'deck' : 'metal');
    const d = this.decals[this._di = (this._di + 1) % this.decals.length];
    d.m.position.copy(pos);
    d.m.material.map = this._decalTex[kind];
    d.m.material.opacity = 0.95;
    d.m.visible = true;
    d.life = d.life0 = 15;
    // 贴花朝向命中面法线（默认朝 +z，PlaneGeometry 法线 +z）
    if (normal) { _q1.setFromUnitVectors(_up, normal); d.m.quaternion.copy(_q1); }
    else d.m.quaternion.identity();
    d.m.position.addScaledVector(normal || _up, 0.006);
    d.m.scale.setScalar(0.9 + Math.random() * 0.5);
  }
  /* 地面焦痕（爆炸） */
  scorch(pos) {
    const d = this.decals[this._di = (this._di + 1) % this.decals.length];
    d.m.position.set(pos.x, (pos.y || 0) + 0.02, pos.z);
    d.m.material.map = this._scorchTex;
    d.m.material.opacity = 0.85; d.m.visible = true;
    d.life = d.life0 = 15;
    d.m.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    d.m.scale.setScalar(6 + Math.random() * 2);
  }
  /* 抛壳物理弹跳（世界空间，供 effects 侧使用；第一人称抛壳在 weapons.js 内） */
  shellCasing(pos, vel) {
    const s = this.shells[this._shi = (this._shi + 1) % this.shells.length];
    s.m.position.copy(pos); s.m.visible = true;
    s.life = 6; s.bounces = 0;
    s.vx = vel ? vel.x : 0.6; s.vy = vel ? vel.y : 1.2; s.vz = vel ? vel.z : 0.2;
    s.rx = Math.random() * 12; s.rz = Math.random() * 12;
  }

  /* ---------- 弹着：金属火花 / 木箱碎屑 / 甲板扬尘 + 弹痕贴花 ---------- */
  impact(pos, normal) {
    let type = 'metal';
    if (normal && normal.y > 0.6) type = 'deck';
    else if (inCrateZone(pos)) type = 'wood';
    this.decal(pos, normal, type);
    if (type === 'metal') {
      for (let i = 0; i < 6; i++) this._spawnPart(pos, i % 3 ? 0xffd070 : 0xfff3d0, 0.05, 3.6, 0.9, 0.28, -10, 2.5);
      this._spawnSmoke(pos, 0x777777, 0.22, 0.5, 0.7, 1.6); this._flash(pos, 1.4, 0.05);
    } else if (type === 'wood') {
      for (let i = 0; i < 6; i++) this._spawnPart(pos, 0x9a7038, 0.07, 2.6, 0.8, 0.35, -9, 2);
      for (let i = 0; i < 2; i++) this._spawnPart(pos, 0xffcc80, 0.04, 3, 0.9, 0.2, -10, 2);
      this._spawnSmoke(pos, 0x8a7455, 0.26, 0.55, 0.7, 1.7);
    } else {
      for (let i = 0; i < 4; i++) this._spawnSmoke(pos, 0x8f9295, 0.3, 0.65, 0.9, 2.2);
      for (let i = 0; i < 4; i++) this._spawnPart(pos, 0xffe0a0, 0.045, 2.8, 1, 0.25, -10, 2.5);
    }
  }
  _flash(pos, intensity, life) {
    this.flashLight.position.copy(pos); this.flashLight.intensity = intensity;
    this.flashLife = Math.max(this.flashLife, life);
  }

  /* ---------- 血雾 ---------- */
  blood(pos) {
    for (let i = 0; i < 8; i++) this._spawnPart(pos, i % 2 ? 0x8a1414 : 0x6e0d0d, 0.06, 2.4, 0.7, 0.32, -9, 2);
    for (let i = 0; i < 2; i++) {
      const b = this.bloods[this._bi = ((this._bi || 0) + 1) % this.bloods.length];
      b.m.position.copy(pos); b.m.material.opacity = 0.7; b.size = 0.22; b.m.scale.set(b.size, b.size, 1); b.m.visible = true;
      b.life = b.life0 = 0.4; b.vx = (Math.random() - 0.5) * 1.2; b.vy = Math.random() * 1.2; b.vz = (Math.random() - 0.5) * 1.2; b.grow = 2.6;
    }
  }

  /* ---------- 枪口焰 ---------- */
  muzzle(worldPos) {
    const mu = this.muzzles[this._mi = ((this._mi || 0) + 1) % this.muzzles.length];
    mu.core.position.copy(worldPos); mu.glow.position.copy(worldPos);
    mu.size = 0.45 + Math.random() * 0.2; mu.rot = Math.random() * 6.28;
    mu.life = mu.life0 = 0.055; mu.core.visible = mu.glow.visible = true;
    this._flash(worldPos, 2.6, 0.05);
    this._spawnSmoke(worldPos, 0x8a8a8a, 0.16, 0.45, 0.9, 2.2);
  }

  /* ---------- 爆炸：火球 + 冲击波环 + 火星 + 烟柱 + 焦痕 ---------- */
  explode(pos) {
    const f = this.fires[this._fi = ((this._fi || 0) + 1) % this.fires.length];
    f.m.position.copy(pos); f.m.scale.set(0.5, 0.5, 0.5); f.m.material.opacity = 1; f.m.visible = true; f.life = f.life0 = 0.5;
    const r = this.rings[this._ri = ((this._ri || 0) + 1) % this.rings.length];
    r.m.position.set(pos.x, pos.y + 0.06, pos.z); r.m.scale.set(0.5, 0.5, 0.5); r.m.material.opacity = 0.85; r.m.visible = true; r.life = r.life0 = 0.4;
    for (let i = 0; i < 22; i++) this._spawnPart(pos, i % 3 ? 0xffb050 : 0xfff0c0, 0.09, 8.5, 1.1, 0.6, -8, 1.4);
    for (let i = 0; i < 12; i++) {
      _v2.set(pos.x + (Math.random() - 0.5) * 1.2, pos.y + Math.random() * 0.6, pos.z + (Math.random() - 0.5) * 1.2);
      this._spawnSmoke(_v2, 0x4a4a4a, 0.9, 1.4, 2.2, 1.8);
    }
    this.scorch(pos);
    this._flash(pos, 6.5, 0.28);
  }

  /* ---------- A8 手雷抛物线预览 ----------
   * origin/velocity 为 THREE.Vector3；opts: { gravity, hitTest, alpha }。
   * 按重力真实积分，遇障碍（hitTest 回调或地面）截断；终点落点环；首次弹跳点二次预测；随时间淡出。
   */
  setNadeObstacles(fn) { this._nadeHitTest = fn || null; }
  nadePreview(origin, velocity, opts = {}) {
    const g = opts.gravity || this._gravity;
    const hit = opts.hitTest || this._nadeHitTest;
    const dt = 0.05;
    _v3.copy(origin); _v4.copy(velocity);
    let n = 0;
    const max = 40;
    let landX = _v3.x, landZ = _v3.z, landY = _v3.y;
    let bvx = 0, bvy = 0, bvz = 0;
    for (let i = 0; i < max; i++) {
      this.previewPts[n * 3] = _v3.x; this.previewPts[n * 3 + 1] = _v3.y; this.previewPts[n * 3 + 2] = _v3.z; n++;
      _v4.y -= g * dt;
      _v3.x += _v4.x * dt; _v3.y += _v4.y * dt; _v3.z += _v4.z * dt;
      const blocked = hit ? hit(_v3.x, _v3.y, _v3.z) : false;
      if (blocked || _v3.y <= 0.12) {
        landX = _v3.x; landZ = _v3.z; landY = Math.max(0.02, _v3.y);
        bvx = _v4.x * 0.72; bvy = -_v4.y * 0.42; bvz = _v4.z * 0.72;
        break;
      }
    }
    // 用最后一点补齐剩余（避免旧数据残留）
    for (let i = n; i < max; i++) { this.previewPts[i * 3] = _v3.x; this.previewPts[i * 3 + 1] = _v3.y; this.previewPts[i * 3 + 2] = _v3.z; }
    const pos = this.previewLine.geometry.attributes.position;
    pos.needsUpdate = true;
    this.previewLine.geometry.setDrawRange(0, n);
    this.previewLine.computeLineDistances();
    this.previewLine.visible = n > 1;
    // 落点环
    this.previewRing.position.set(landX, landY + 0.03, landZ);
    this.previewRing.visible = true;
    // 首次弹跳点：以反弹速度继续积分到第二次落地
    _v3.set(landX, landY, landZ); _v4.set(bvx, bvy, bvz);
    let bx = landX, bz = landZ, by = landY;
    for (let i = 0; i < 24; i++) {
      _v4.y -= g * dt;
      _v3.x += _v4.x * dt; _v3.y += _v4.y * dt; _v3.z += _v4.z * dt;
      if (_v3.y <= 0.12 || (hit && hit(_v3.x, _v3.y, _v3.z))) { bx = _v3.x; bz = _v3.z; by = Math.max(0.02, _v3.y); break; }
    }
    this.previewBounce.position.set(bx, by + 0.03, bz);
    this.previewBounce.visible = Math.abs(bvy) > 1.2;
    this.previewFade = 1;
    if (opts.alpha !== undefined) this.previewFade = opts.alpha;
    this.previewLine.material.opacity = 0.9 * this.previewFade;
    this.previewRing.material.opacity = 0.8 * this.previewFade;
    this.previewBounce.material.opacity = 0.7 * this.previewFade;
  }
  hideNadePreview() {
    this.previewLine.visible = false; this.previewRing.visible = false; this.previewBounce.visible = false;
    // C5：松手后彻底清理残留轨迹数据，避免下一帧复用旧点
    this.previewLine.geometry.setDrawRange(0, 0);
    this.previewFade = 0;
  }

  /* ---------- 每帧推进（零分配） ---------- */
  update(dt) {
    const cq = this._cameraQuat;
    for (const t of this.tracers) {
      if (t.life > 0) {
        t.life -= dt; const k = Math.max(0, t.life / t.life0);
        t.m.material.opacity = 0.95 * k; t.head.material.opacity = 0.9 * k; t.head.quaternion.copy(cq);
        if (t.life <= 0) { t.m.visible = false; t.head.visible = false; }
      }
    }
    for (const p of this.parts) {
      if (p.life > 0) {
        p.life -= dt; p.vy += p.grav * dt;
        if (p.drag) { const d = Math.max(0, 1 - p.drag * dt); p.vx *= d; p.vy *= d; p.vz *= d; }
        p.m.position.x += p.vx * dt; p.m.position.y += p.vy * dt; p.m.position.z += p.vz * dt;
        p.m.quaternion.copy(cq);
        const k = Math.max(0, p.life / p.life0); p.m.material.opacity = k;
        if (p.grow) { const s = p.size * (1 + (1 - k) * p.grow); p.m.scale.set(s, s, 1); }
        if (p.life <= 0) p.m.visible = false;
      }
    }
    for (const p of this.smokes) {
      if (p.life > 0) {
        p.life -= dt;
        p.m.position.x += p.vx * dt; p.m.position.y += p.vy * dt; p.m.position.z += p.vz * dt;
        p.m.quaternion.copy(cq); p.m.rotation.z += p.spin * dt;
        const k = Math.max(0, p.life / p.life0); p.m.material.opacity = 0.55 * k * k;
        const s = p.size * (1 + (1 - k) * p.grow); p.m.scale.set(s, s, 1);
        if (p.life <= 0) p.m.visible = false;
      }
    }
    for (const b of this.bloods) {
      if (b.life > 0) {
        b.life -= dt;
        b.m.position.x += b.vx * dt; b.m.position.y += b.vy * dt; b.m.position.z += b.vz * dt;
        b.m.quaternion.copy(cq);
        const k = Math.max(0, b.life / b.life0); b.m.material.opacity = 0.7 * k;
        const s = b.size * (1 + (1 - k) * b.grow); b.m.scale.set(s, s, 1);
        if (b.life <= 0) b.m.visible = false;
      }
    }
    for (const f of this.fires) {
      if (f.life > 0) {
        f.life -= dt; const k = Math.max(0, f.life / f.life0);
        const s = 0.5 + (1 - k) * 6.2; f.m.scale.set(s, s, s); f.m.material.opacity = k;
        if (f.life <= 0) f.m.visible = false;
      }
    }
    for (const r of this.rings) {
      if (r.life > 0) {
        r.life -= dt; const k = Math.max(0, r.life / r.life0);
        const s = 0.5 + (1 - k) * 8.5; r.m.scale.set(s, s, 1); r.m.material.opacity = 0.85 * k;
        if (r.life <= 0) r.m.visible = false;
      }
    }
    for (const mu of this.muzzles) {
      if (mu.life > 0) {
        mu.life -= dt; const k = Math.max(0, mu.life / mu.life0);
        mu.core.quaternion.copy(cq); mu.glow.quaternion.copy(cq); mu.core.rotation.z = mu.rot;
        const s = mu.size * (0.7 + 0.5 * (1 - k));
        mu.core.scale.set(s, s, 1); mu.glow.scale.set(s * 2.2, s * 2.2, 1);
        mu.core.material.opacity = k; mu.glow.material.opacity = 0.7 * k;
        if (mu.life <= 0) { mu.core.visible = false; mu.glow.visible = false; }
      }
    }
    // 弹痕贴花：15s 渐隐（最后 3s 线性淡出）
    for (const d of this.decals) {
      if (d.life > 0) {
        d.life -= dt;
        if (d.life < 3) d.m.material.opacity = 0.95 * Math.max(0, d.life / 3);
        if (d.life <= 0) { d.m.visible = false; d.m.material.opacity = 0; }
      }
    }
    // 抛壳：物理弹跳 + 滚动
    for (const s of this.shells) {
      if (s.life > 0) {
        s.life -= dt; s.vy -= 9.8 * dt;
        s.m.position.x += s.vx * dt; s.m.position.y += s.vy * dt; s.m.position.z += s.vz * dt;
        s.m.rotation.x += s.rx * dt; s.m.rotation.z += s.rz * dt;
        if (s.m.position.y < 0.02) {
          s.m.position.y = 0.02;
          if (s.bounces < 4 && Math.abs(s.vy) > 0.4) { s.vy = -s.vy * 0.4; s.vx *= 0.7; s.vz *= 0.7; s.bounces++; }
          else { s.vy = 0; s.rx *= 0.9; s.rz *= 0.9; }
        }
        if (s.life <= 0) s.m.visible = false;
      }
    }
    // 抛物线预览随时间淡出
    if (this.previewLine.visible && this.previewFade > 0) {
      this.previewFade = Math.max(0, this.previewFade - dt * 0.6);
      this.previewLine.material.opacity = 0.9 * this.previewFade;
      this.previewRing.material.opacity = 0.8 * this.previewFade;
      this.previewBounce.material.opacity = 0.7 * this.previewFade;
      if (this.previewFade <= 0) this.hideNadePreview();
    }
    if (this.flashLife > 0) {
      this.flashLife -= dt; this.flashLight.intensity *= Math.max(0, 1 - dt * 18);
      if (this.flashLife <= 0) this.flashLight.intensity = 0;
    }
    // 批次 2 / C4 空袭红圈脉动 + 飞行体 / 空投箱推进（对象池，零每帧分配）
    for (const m of this._ksMarks) {
      if (m.life > 0) {
        m.life -= dt;
        const k = Math.max(0, m.life / m.life0);
        const phase = (1 - k) * 12;
        m.ring.scale.setScalar(1 + 0.06 * Math.sin(phase));
        m.ring.material.opacity = 0.35 + 0.4 * Math.abs(Math.sin(phase));
        m.inner.material.opacity = 0.45 * k;
        if (m.life <= 0) m.g.visible = false;
      }
    }
    for (const p of this._ksProps) {
      if (p.life > 0) {
        p.life -= dt;
        if (p.type === 'airdrop') {
          p.y = Math.max(0.35, p.y - dt * 2.4);
          p.g.position.y = p.y;
          p.chute.visible = p.y > 0.6;
          p.body.rotation.y += dt * 0.4;
        } else if (p.type === 'heli') {
          p.spin += dt * 22; p.rotor.rotation.y = p.spin;
          p.x += dt * 3.2; p.g.position.x = p.x;
          p.trail.material.opacity = 0.4 + 0.3 * Math.abs(Math.sin(p.spin));
        } else if (p.type === 'bomber') {
          p.x += dt * 9; p.y = Math.max(0.4, p.y - dt * 2.0); p.z += dt * 2;
          p.g.position.set(p.x, p.y, p.z);
          p.g.rotation.z = -0.35;
          p.trail.material.opacity = 0.65;
        }
        if (p.life <= 0) p.g.visible = false;
      }
    }
  }

  /* ---------- 批次 2 / C4 连杀奖励表现（保持现有接口，仅新增方法；全部对象池） ---------- */
  /* 空袭红圈地面警示环（x,z 世界坐标，r 半径），带脉动，life 到期自动隐藏 */
  showAirstrikeMark(x, z, r) {
    const m = this._ksMarks[this._ksMarkI = (this._ksMarkI + 1) % this._ksMarks.length];
    const R = (Number(r) > 0 ? Number(r) : 3);
    m.g.position.set(Number(x) || 0, 0.05, Number(z) || 0);
    m.g.scale.setScalar(R);
    m.g.visible = true;
    m.life = m.life0 = 4;
    return m.g;
  }
  clearAirstrikeMarks() {
    for (const m of this._ksMarks) { m.life = 0; m.g.visible = false; }
  }
  _spawnKsProp(type, x, z, life) {
    const p = this._ksProps[this._ksPropI = (this._ksPropI + 1) % this._ksProps.length];
    p.type = type; p.life = p.life0 = life;
    p.x = Number(x) || 0; p.z = Number(z) || 0;
    p.y = type === 'airdrop' ? 8 : 6; p.spin = 0;
    p.g.visible = true; p.g.position.set(p.x, p.y, p.z);
    p.g.rotation.set(0, 0, 0); p.g.scale.setScalar(1);
    const { body, accent, rotor, chute, trail } = p;
    body.visible = accent.visible = true;
    rotor.visible = (type === 'heli');
    chute.visible = (type === 'airdrop');
    trail.visible = (type === 'heli' || type === 'bomber');
    if (type === 'airdrop') {
      body.scale.set(0.6, 0.5, 0.6);
      accent.scale.set(0.62, 0.06, 0.62); accent.position.set(0, 0.28, 0);
      chute.scale.set(1, 1, 1); chute.position.set(0, 1.1, 0);
      trail.material.opacity = 0;
    } else if (type === 'heli') {
      body.scale.set(1.5, 0.34, 0.42);
      accent.scale.set(0.5, 0.12, 0.3); accent.position.set(-0.85, 0.02, 0);
      rotor.scale.set(1, 1, 1); rotor.position.set(0, 0.28, 0);
      trail.scale.set(0.4, 1, 1); trail.position.set(0, -0.3, 0.1);
      trail.material.opacity = 0.4;
    } else {
      body.scale.set(0.9, 0.22, 0.3);
      accent.scale.set(1.5, 0.05, 0.12); accent.position.set(0, 0.02, 0);
      trail.scale.set(0.3, 1.6, 1); trail.position.set(-0.2, -0.05, 0);
      trail.material.opacity = 0.6;
    }
    return p.g;
  }
  showAirdrop(x, z) { return this._spawnKsProp('airdrop', x, z, 6); }
  showHelicopter(x, z) { return this._spawnKsProp('heli', x, z, 8); }
  showBomber(x, z) { return this._spawnKsProp('bomber', x, z, 3); }

  /* C5 引信火花：数量 / 尺寸 / 速度随温雷时长 cook(0..1) 递增 */
  fuseSpark(pos, cook) {
    if (!pos) return;
    const p = Math.max(0, Math.min(1, Number(cook) || 0));
    const n = 1 + Math.floor(p * 5);
    for (let i = 0; i < n; i++) {
      this._spawnPart(pos, i % 2 ? 0xffd27a : 0xfff0c0, 0.03 + p * 0.03, 1.4 + p * 2.2, 0.9, 0.16, -8, 3);
    }
  }

  setCameraQuat(q) { this._cameraQuat.copy(q); }
}
