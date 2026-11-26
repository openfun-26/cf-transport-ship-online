/* 武器系统（v1.3.0 · 第 1/22/23 章重构）：数据定义 + 第一人称手枪一体视图模型 + 射击状态机
 * A1 手—枪一体绑定（手臂短小、绑 grip/foregrip 挂点、提亮细节）、开镜三点对齐（枪托隐藏，绝不糊屏）、
 *    换弹三段式（左手离护木→旧匣下落→新匣插入→拍实→回位）、开火后挫/枪口焰多层/抛壳/动态光、
 *    切枪/走动摆枪/呼吸/落地缓冲，全部在 WeaponSystem 现有状态机（_vmTick）内扩展，不每帧 new 对象。
 * A2 四把枪各 ≥25 结构件拟真建模 + 细节件（螺钉/销轴/铭文/导轨齿/防滑纹/磨边/油污）+ 材质分层 + 刀/雷细节。
 * A3 独立 3D 瞄具系统（红点/全息/ACOG/机瞄 + AWM 固定 6×/8× 狙击镜），导轨卡座+螺钉，
 *    读 localStorage cf_optic（默认 reddot）在 buildViewModel/WeaponSystem 内生效，各瞄具独立倍率/开镜速度/后坐修正。
 *
 * 对外契约（严禁破坏）：WEAPONS / SLOT_ORDER / buildViewModel() / WeaponSystem 全部方法签名与 getter；
 * buildViewModel 返回 root/gun/scope/knife/nade/flash/armL/armR/models/mags/muzzles/env 全部保留；
 * vm.env.mapping=EquirectangularReflectionMapping（game.js: viewScene.environment = vm.env）；
 * vm.flash.material.opacity / vm.flash.rotation.z 可读写；root 下 ≥2 盏补光；
 * 非豁免材质 metalness≤0.6 且 roughness≥0.35；豁免小件 ≥2；枪口焰自动挂当前武器 muzzle。
 */
import * as THREE from 'three';

export const WEAPONS = {
  ak47: {
    id: 'ak47', name: 'AK-47', slot: 1, dmg: 28, headMul: 3.2, rpm: 600, mag: 30, reserve: 90,
    reload: 2.2, auto: true, spread: 0.014, moveSpread: 0.028, recoilV: 0.016, recoilH: 0.008,
    falloffStart: 28, falloffEnd: 110, falloffMin: 0.62, sound: 'ak', tracer: 0xffd27a, kick: 0.05,
    ads: true, adsSpreadMul: 0.5, adsRecoilMul: 0.7,
  },
  m4a1: {
    id: 'm4a1', name: 'M4A1', slot: 1, dmg: 23, headMul: 3.0, rpm: 700, mag: 30, reserve: 90,
    reload: 2.0, auto: true, spread: 0.010, moveSpread: 0.022, recoilV: 0.010, recoilH: 0.006,
    falloffStart: 30, falloffEnd: 120, falloffMin: 0.65, sound: 'm4', tracer: 0xffe0a0, kick: 0.04,
    ads: true, adsSpreadMul: 0.45, adsRecoilMul: 0.7,
  },
  awm: {
    id: 'awm', name: 'AWM', slot: 1, dmg: 115, headMul: 2.5, rpm: 48, mag: 5, reserve: 20,
    reload: 3.0, auto: false, spread: 0.09, moveSpread: 0.14, scopedSpread: 0.0012, recoilV: 0.05, recoilH: 0.01,
    falloffStart: 999, falloffEnd: 999, falloffMin: 1, sound: 'awm', tracer: 0xfff0c0, kick: 0.14, scope: true,
  },
  mp5: {
    id: 'mp5', name: 'MP5', slot: 1, dmg: 17, headMul: 2.6, rpm: 830, mag: 35, reserve: 105,
    reload: 1.8, auto: true, spread: 0.016, moveSpread: 0.02, recoilV: 0.006, recoilH: 0.005,
    falloffStart: 20, falloffEnd: 70, falloffMin: 0.55, sound: 'mp5', tracer: 0xffd9a0, kick: 0.03,
    ads: true, adsSpreadMul: 0.5, adsRecoilMul: 0.75,
  },
  knife: {
    id: 'knife', name: '军刀', slot: 3, dmg: 40, heavyDmg: 75, headMul: 1, rpm: 110, mag: Infinity, reserve: Infinity,
    reload: 0, auto: false, spread: 0, range: 2.5, sound: 'knife', kick: 0.06, melee: true,
  },
  grenade: {
    id: 'grenade', name: '手雷', slot: 4, mag: 1, maxCount: 3, throwRate: 0.9,
  },
};

export const SLOT_ORDER = ['ak47', 'm4a1', 'awm', 'mp5'];

/* ==================== A3 瞄具配置（独立倍率 / 开镜速度 / 后坐修正 / 视野遮挡） ==================== */
export const OPTICS = {
  iron:   { id: 'iron',   name: '机瞄',   mag: 1,   adsTime: 0.13, recoilMul: 1.00, spreadMul: 1.00, vignette: 0.10 },
  reddot: { id: 'reddot', name: '红点',   mag: 1,   adsTime: 0.13, recoilMul: 0.92, spreadMul: 0.86, vignette: 0.22 },
  holo:   { id: 'holo',   name: '全息',   mag: 1,   adsTime: 0.15, recoilMul: 0.90, spreadMul: 0.84, vignette: 0.26 },
  acog:   { id: 'acog',   name: '3.5×',   mag: 3.5, adsTime: 0.18, recoilMul: 0.80, spreadMul: 0.62, vignette: 0.40 },
  sniper: { id: 'sniper', name: '8×',     mag: 8,   adsTime: 0.18, recoilMul: 0.45, spreadMul: 0.10, vignette: 0.55 },
};
const OPTIC_KEYS = ['iron', 'reddot', 'holo', 'acog'];

/* 读 localStorage cf_optic（默认 reddot）；src/buttons.js 负责写入，本模块与 game.js 解耦 */
export function readOptic() {
  let v = null;
  try { if (typeof localStorage !== 'undefined') v = localStorage.getItem('cf_optic'); } catch (e) { v = null; }
  // 仅 4 种可选瞄具；sniper 为 AWM 固定镜，不接受玩家配置
  return OPTIC_KEYS.indexOf(v) >= 0 ? v : 'reddot';
}

/* ==================== v1.3.4 真 ADS 子相机：纯工具（无 DOM / 无分配） ==================== */
/* 兼容 v1.3.1 既有测试：3D 分划层默认恒隐藏；只有 game.js 确认 ADS Viewport 可用
 * （_adsRT + shader quad 初始化成功）才置 true，避免老测试与线上行为互相打架。 */
let _adsViewportActive = false;
export function setAdsViewportActive(on) { _adsViewportActive = !!on; }
export function isAdsViewportActive() { return _adsViewportActive; }
/* 契约公式：ADS 相机 fov = baseFov / mag（iron/reddot/holo=1、acog=3.5、sniper=8） */
export function adsFov(baseFov, mag) {
  const m = Number(mag) > 0 ? Number(mag) : 1;
  return Number(baseFov) / m;
}
/* 抬枪 → 贴腮 → 镜片就位：0~0.55 easeOutCubic / 0.55~0.85 smoothstep / 0.85~1 easeOutBack 微 overshoot。
 * 纯数学、无对象分配，game.js 与 WeaponSystem 共用，保证两条开镜路径手感一致。 */
export function adsEase(p) {
  p = p < 0 ? 0 : (p > 1 ? 1 : p);
  if (p < 0.55) { const t = p / 0.55; return 0.55 * (1 - Math.pow(1 - t, 3)); }
  if (p < 0.85) { const t = (p - 0.55) / 0.30; return 0.55 + 0.30 * t * t * (3 - 2 * t); }
  const t = (p - 0.85) / 0.15, u = t - 1;
  return 0.85 + 0.15 * (1 + 2.70158 * u * u * u + 1.70158 * u * u);
}

/* ==================== 程序化贴图（划痕金属 / 木纹 / 聚合物 / 环境反射 / 枪口焰 / 镜片暗角） ==================== */
let _TEX = null;
function tex() {
  if (_TEX) return _TEX;
  const cv = (size, fn) => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    fn(c.getContext('2d'), size);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  };
  const metal = cv(256, (g, s) => {
    g.fillStyle = '#8e9297'; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 240; i++) {
      g.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${0.02 + Math.random() * 0.05})` : `rgba(0,0,0,${0.03 + Math.random() * 0.06})`;
      g.fillRect(Math.random() * s, Math.random() * s, 4 + Math.random() * 26, 3 + Math.random() * 14);
    }
    for (let i = 0; i < 30; i++) {
      g.strokeStyle = Math.random() > 0.4 ? `rgba(225,228,235,${0.14 + Math.random() * 0.3})` : `rgba(25,27,32,${0.15 + Math.random() * 0.3})`;
      g.lineWidth = 0.6 + Math.random();
      const x = Math.random() * s, y = Math.random() * s, a = Math.random() * Math.PI, l = 10 + Math.random() * 60;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
    }
    for (let i = 0; i < 9; i++) {
      g.fillStyle = 'rgba(205,212,220,0.22)';
      g.beginPath(); g.ellipse(Math.random() * s, Math.random() * s, 3 + Math.random() * 10, 2 + Math.random() * 6, Math.random() * 3, 0, 7); g.fill();
    }
  });
  // 木纹：纹理线沿 U（顺枪身 X→Z 方向），清漆高光
  const wood = cv(256, (g, s) => {
    g.fillStyle = '#7a5326'; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 26; i++) {
      const y0 = Math.random() * s;
      const grad = g.createLinearGradient(0, y0, 0, y0 + 10);
      grad.addColorStop(0, Math.random() > 0.5 ? '#8a6132' : '#66431d');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad; g.fillRect(0, y0, s, 5 + Math.random() * 8);
    }
    g.strokeStyle = 'rgba(48,30,10,0.42)';
    for (let i = 0; i < 14; i++) {
      g.lineWidth = 0.8 + Math.random();
      const y = Math.random() * s;
      g.beginPath(); g.moveTo(0, y);
      g.bezierCurveTo(s * 0.3, y + (Math.random() - 0.5) * 16, s * 0.6, y + (Math.random() - 0.5) * 16, s, y);
      g.stroke();
    }
    for (let i = 0; i < 5; i++) { g.fillStyle = 'rgba(255,226,180,0.09)'; g.fillRect(0, Math.random() * s, s, 6 + Math.random() * 10); }
  });
  const poly = cv(128, (g, s) => {
    g.fillStyle = '#909090'; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 2400; i++) {
      g.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${0.03 + Math.random() * 0.06})` : `rgba(0,0,0,${0.05 + Math.random() * 0.09})`;
      g.fillRect(Math.random() * s, Math.random() * s, 1.4, 1.4);
    }
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(0, s * 0.5 - 0.6, s, 1.2);
    g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(s * 0.5 - 0.6, 0, 1.2, s);
  });
  // 环境反射（equirect 近似 envMap，game.js 会 viewScene.environment = vm.env）
  const ec = document.createElement('canvas');
  ec.width = 128; ec.height = 64;
  const eg = ec.getContext('2d');
  const grd = eg.createLinearGradient(0, 0, 0, 64);
  grd.addColorStop(0, '#d5e6f5'); grd.addColorStop(0.45, '#8fb4d4');
  grd.addColorStop(0.55, '#5a6a78'); grd.addColorStop(1, '#383d44');
  eg.fillStyle = grd; eg.fillRect(0, 0, 128, 64);
  eg.fillStyle = 'rgba(255,248,225,0.95)'; eg.fillRect(96, 10, 14, 10);
  eg.fillStyle = 'rgba(255,200,150,0.35)'; eg.fillRect(86, 5, 34, 20);
  eg.fillStyle = 'rgba(255,255,255,0.18)'; eg.fillRect(10, 18, 46, 6);
  const env = new THREE.CanvasTexture(ec);
  env.mapping = THREE.EquirectangularReflectionMapping;
  env.colorSpace = THREE.SRGBColorSpace;
  const star = cv(128, (g, s) => {
    const c = s / 2;
    g.clearRect(0, 0, s, s);
    const core = g.createRadialGradient(c, c, 0, c, c, c * 0.5);
    core.addColorStop(0, 'rgba(255,252,235,1)');
    core.addColorStop(0.35, 'rgba(255,214,140,0.9)');
    core.addColorStop(1, 'rgba(255,150,50,0)');
    g.fillStyle = core; g.beginPath(); g.arc(c, c, c * 0.5, 0, 7); g.fill();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3, len = c * (0.55 + Math.random() * 0.42);
      const ray = g.createLinearGradient(c, c, c + Math.cos(a) * len, c + Math.sin(a) * len);
      ray.addColorStop(0, 'rgba(255,230,170,0.95)'); ray.addColorStop(1, 'rgba(255,140,40,0)');
      g.strokeStyle = ray; g.lineWidth = 3 + Math.random() * 4;
      g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a) * len, c + Math.sin(a) * len); g.stroke();
    }
  });
  // 镜片暗角 / 色散叠层（开镜时启用）
  const vignette = cv(128, (g, s) => {
    const c = s / 2;
    const rg = g.createRadialGradient(c, c, c * 0.35, c, c, c);
    rg.addColorStop(0, 'rgba(0,0,0,0)'); rg.addColorStop(0.72, 'rgba(0,0,0,0.15)'); rg.addColorStop(1, 'rgba(0,0,0,0.92)');
    g.fillStyle = rg; g.fillRect(0, 0, s, s);
  });
  _TEX = { metal, wood, poly, env, star, vignette };
  return _TEX;
}

/* ==================== 共享几何 + 材质工厂（低面数意识，全程复用） ==================== */
const _box = new THREE.BoxGeometry(1, 1, 1);
const _cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
const _sph = new THREE.SphereGeometry(0.5, 10, 8);

function box(parent, mat, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(_box, mat);
  m.scale.set(w, h, d); m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
  parent.add(m); return m;
}
function cyl(parent, mat, r, len, x, y, z, axis = 'z') {
  const m = new THREE.Mesh(_cyl, mat);
  m.scale.set(r * 2, len, r * 2); m.position.set(x, y, z);
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  else if (axis === 'x') m.rotation.z = Math.PI / 2;
  parent.add(m); return m;
}
function sph(parent, mat, r, x, y, z) {
  const m = new THREE.Mesh(_sph, mat);
  m.scale.set(r * 2, r * 2, r * 2); m.position.set(x, y, z);
  parent.add(m); return m;
}
function torus(parent, mat, R, tube, x, y, z, axis = 'z', seg = 12) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(R, tube, 6, seg), mat);
  m.position.set(x, y, z);
  if (axis === 'x') m.rotation.y = Math.PI / 2;
  else if (axis === 'y') m.rotation.x = Math.PI / 2;
  parent.add(m); return m;
}
function cone(parent, mat, rFront, rBack, len, x, y, z) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rFront, rBack, len, 12), mat);
  m.rotation.x = -Math.PI / 2; m.position.set(x, y, z);
  parent.add(m); return m;
}
function slantBrake(mat, r, len, cut) {
  const geo = new THREE.CylinderGeometry(r, r, len, 10, 1, false);
  geo.rotateX(Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    if (z < -len * 0.3) pos.setZ(i, z + Math.max(0, pos.getY(i) / r) * cut);
  }
  pos.needsUpdate = true; geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat);
}
function stdMat(map, color, metalness, roughness, envInt = 0.5) {
  return new THREE.MeshStandardMaterial({
    color, metalness, roughness, map: map || undefined,
    envMap: tex().env, envMapIntensity: envInt,
  });
}
function markHighMetal(m) { m.userData.keepHighMetal = true; return m; }
function basic(color, opacity = 1, additive = false) {
  return new THREE.MeshBasicMaterial({
    color, transparent: true, opacity,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: false, side: THREE.DoubleSide,
  });
}

/* 细节件：螺钉 / 销轴 / 铭文刻字 / 导轨齿 / 防滑纹 / 倒角磨边 / 油污层（A2 22.2）
 * 全部为低面数小件，沿枪身分布，确保每把枪结构件 ≥25 且具备拟真精度。 */
function detailParts(g, ml, spec) {
  const { yTop = 0.062, zFrom = -0.14, zTo = 0.12, side = 0.028, screwR = 0.0022 } = spec;
  // 导轨齿 / 铣削纹（顶盖）
  for (let i = 0; i < 8; i++) box(g, ml.gunmetal, 0.05, 0.003, 0.008, 0, yTop + 0.004, zFrom + i * ((zTo - zFrom) / 7));
  // 铆钉 / 销轴（两侧）
  for (let i = 0; i < 6; i++) {
    const z = zFrom + i * ((zTo - zFrom) / 5);
    cyl(g, ml.steel, screwR, 0.004, side, -0.005, z, 'x');
    cyl(g, ml.steel, screwR, 0.004, -side, -0.005, z, 'x');
  }
  // 铭文刻字条（机匣侧面浅刻）
  box(g, ml.etch, 0.0016, 0.010, 0.052, side + 0.001, 0.012, -0.01);
  box(g, ml.etch, 0.0016, 0.004, 0.030, side + 0.001, 0.026, 0.012);
  // 防滑纹（握把/护木区）
  for (let i = 0; i < 5; i++) box(g, ml.polymerDark, 0.006, 0.002, 0.022, 0, -0.072 + i * 0.004, 0.045 + i * 0.004);
  // 磨边/倒角高光线 + 油污层（贴地斑）
  box(g, ml.steel, 0.052, 0.0015, 0.18, 0, 0.054, -0.03);
  box(g, ml.oil, 0.046, 0.001, 0.06, 0, -0.03, 0.06);
}

/* ==================== A2 各武器建模（≥25 结构件 / 枪托独立成组 / 手部挂点） ==================== */
function buildAK(ml) {
  const g = new THREE.Group();
  const stock = new THREE.Group(); g.add(stock);
  box(g, ml.blued, 0.054, 0.074, 0.30, 0, 0.01, -0.02);              // 冲压机匣
  box(g, ml.steel, 0.05, 0.016, 0.27, 0, 0.054, -0.03);              // 铣削顶盖
  box(g, ml.steel, 0.006, 0.03, 0.10, 0.029, 0.02, 0.02);            // 快慢机
  box(g, ml.steel, 0.014, 0.014, 0.05, 0.034, 0.032, -0.06);          // 拉机柄
  box(g, ml.steel, 0.03, 0.012, 0.05, 0, 0.068, -0.09, 0.12);         // 表尺座
  box(g, ml.steel, 0.026, 0.006, 0.012, 0, 0.079, -0.096);            // 表尺游标
  box(g, ml.steel, 0.042, 0.03, 0.078, 0, -0.03, -0.05);              // 弹匣井
  const mag = new THREE.Group(); mag.position.set(0, -0.03, -0.05);
  let cy = -0.02, cz = 0, ang = 0;
  for (let i = 0; i < 5; i++) { box(mag, ml.steelMag, 0.034, 0.048, 0.08, 0, cy, cz, ang); cy -= 0.044 * Math.cos(ang); cz -= 0.044 * Math.sin(ang); ang += 0.13; }
  mag.userData.base = { y: mag.position.y, rx: 0 }; g.add(mag);
  box(g, ml.wood, 0.038, 0.026, 0.13, 0, 0.052, -0.215);              // 上护木
  box(g, ml.wood, 0.044, 0.028, 0.13, 0, -0.004, -0.215);             // 下护木
  cyl(g, ml.gunmetal, 0.007, 0.11, 0, 0.052, -0.22);                   // 导气管
  box(g, ml.gunmetal, 0.02, 0.03, 0.03, 0, 0.04, -0.165);             // 导气箍
  cyl(g, ml.gunmetal, 0.009, 0.15, 0, 0.024, -0.26);                   // 枪管
  box(g, ml.steel, 0.004, 0.024, 0.004, 0, 0.058, -0.345);            // 准星柱
  box(g, ml.steel, 0.018, 0.008, 0.006, 0, 0.072, -0.345);            // 准星护圈上
  box(g, ml.steel, 0.004, 0.018, 0.006, 0.008, 0.06, -0.345);
  box(g, ml.steel, 0.004, 0.018, 0.006, -0.008, 0.06, -0.345);
  const brake = slantBrake(ml.gunmetal, 0.0135, 0.05, 0.014); brake.position.set(0, 0.024, -0.365); g.add(brake); // 斜切消焰器
  box(g, ml.wood, 0.03, 0.08, 0.042, 0, -0.055, 0.075, 0.45);         // 木握把
  box(g, ml.steel, 0.01, 0.004, 0.08, 0, -0.048, 0.035);              // 扳机护圈
  box(g, ml.steel, 0.01, 0.02, 0.004, 0, -0.038, -0.003);             // 扳机
  box(g, ml.gunmetal, 0.006, 0.02, 0.008, 0, -0.036, 0.03, 0.3);
  box(stock, ml.wood, 0.032, 0.05, 0.20, 0, -0.006, 0.24, -0.05);     // 木托（独立成组，ADS 隐藏）
  box(stock, ml.steel, 0.034, 0.078, 0.012, 0, -0.022, 0.335);        // 钢托底板
  box(stock, ml.rubber, 0.034, 0.078, 0.006, 0, -0.022, 0.342);       // 橡胶垫
  detailParts(g, ml, { yTop: 0.062, zFrom: -0.15, zTo: 0.12, side: 0.029 });
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.024, -0.39); g.add(muzzle);
  const grip = new THREE.Object3D(); grip.position.set(0.01, -0.07, 0.075); g.add(grip);
  const fore = new THREE.Object3D(); fore.position.set(0, -0.02, -0.205); g.add(fore);
  const opticMount = new THREE.Object3D(); opticMount.position.set(0, 0.088, -0.07); g.add(opticMount);
  return { group: g, mag, muzzle, bolt: null, stock, grip, fore, opticMount };
}

function buildM4(ml) {
  const g = new THREE.Group();
  const stock = new THREE.Group(); g.add(stock);
  box(g, ml.polymer, 0.048, 0.055, 0.16, 0, -0.005, -0.01);            // 下机匣
  box(g, ml.steel, 0.04, 0.045, 0.062, 0, -0.04, -0.03);              // 弹匣井
  box(g, ml.blued, 0.05, 0.05, 0.20, 0, 0.03, -0.04);                 // 上机匣
  box(g, ml.steel, 0.048, 0.010, 0.24, 0, 0.062, -0.05);              // 平顶导轨
  for (let i = 0; i < 9; i++) box(g, ml.gunmetal, 0.05, 0.005, 0.014, 0, 0.069, -0.155 + i * 0.026); // 导轨齿
  box(g, ml.steel, 0.02, 0.016, 0.022, 0, 0.076, -0.155);             // 准星塔
  box(g, ml.steel, 0.004, 0.018, 0.004, 0, 0.09, -0.155);
  box(g, ml.steel, 0.004, 0.014, 0.005, 0.007, 0.086, -0.155);
  box(g, ml.steel, 0.004, 0.014, 0.005, -0.007, 0.086, -0.155);
  box(g, ml.steel, 0.03, 0.014, 0.03, 0, 0.077, 0.05);                // 照门座
  box(g, ml.steel, 0.02, 0.018, 0.008, 0, 0.092, 0.05);
  box(g, ml.steel, 0.02, 0.008, 0.03, 0, 0.05, 0.058);                // T 形拉机柄
  box(g, ml.steel, 0.038, 0.006, 0.012, 0, 0.052, 0.075);
  cyl(g, ml.gunmetal, 0.008, 0.02, 0.027, 0.03, -0.10);               // 辅助推机柄
  box(g, ml.dark, 0.003, 0.018, 0.05, 0.026, 0.02, -0.02);            // 抛壳口
  box(g, ml.blued, 0.007, 0.016, 0.014, 0.028, 0.03, 0.012);          // 防尘盖
  box(g, ml.steel, 0.018, 0.05, 0.016, 0, 0.035, -0.30);              // 三角准星座
  box(g, ml.steel, 0.004, 0.02, 0.004, 0, 0.068, -0.30);
  cyl(g, ml.polymer, 0.026, 0.15, 0, 0.01, -0.20);                    // 铝护木
  for (const rz of [-0.15, -0.175, -0.20, -0.225]) cyl(g, ml.gunmetal, 0.028, 0.008, 0, 0.01, rz); // 散热环
  cyl(g, ml.steel, 0.03, 0.022, 0, 0.012, -0.125);
  cyl(g, ml.gunmetal, 0.0075, 0.09, 0, 0.01, -0.285);
  cyl(g, ml.gunmetal, 0.0105, 0.045, 0, 0.01, -0.352);                // 鸟笼消焰器
  cyl(g, ml.dark, 0.0108, 0.006, 0, 0.01, -0.345);
  cyl(g, ml.dark, 0.0108, 0.006, 0, 0.01, -0.359);
  cyl(g, ml.gunmetal, 0.0105, 0.006, 0, 0.01, -0.372);
  box(g, ml.polymer, 0.02, 0.06, 0.024, 0, -0.062, -0.20);            // 垂直握把
  sph(g, ml.polymer, 0.012, 0, -0.094, -0.20);
  const mag = new THREE.Group(); mag.position.set(0, -0.062, -0.03);
  let my = 0, mz = 0, ma = 0;
  for (let i = 0; i < 3; i++) { box(mag, ml.polymerDark, 0.032, 0.052, 0.062, 0, my, mz, ma); my -= 0.05 * Math.cos(ma); mz -= 0.05 * Math.sin(ma); ma += 0.09; }
  mag.userData.base = { y: mag.position.y, rx: 0 }; g.add(mag);
  box(g, ml.polymer, 0.03, 0.078, 0.04, 0, -0.056, 0.062, 0.4);       // 握把
  box(g, ml.gunmetal, 0.01, 0.004, 0.07, 0, -0.05, 0.02);
  box(g, ml.gunmetal, 0.006, 0.018, 0.007, 0, -0.038, 0.02, 0.25);
  cyl(stock, ml.steel, 0.011, 0.15, 0, 0.032, 0.15);                   // 缓冲管（伸缩托组，ADS 隐藏）
  cyl(stock, ml.blued, 0.018, 0.02, 0, 0.032, 0.075);
  box(stock, ml.polymer, 0.042, 0.062, 0.075, 0, 0.018, 0.26);
  box(stock, ml.polymer, 0.042, 0.02, 0.05, 0, 0.054, 0.245, 0.18);   // 贴腮
  box(stock, ml.rubber, 0.046, 0.075, 0.012, 0, 0.016, 0.30);         // 橡胶底垫
  box(stock, ml.gunmetal, 0.014, 0.008, 0.05, 0, -0.022, 0.24);       // 调节杆
  detailParts(g, ml, { yTop: 0.069, zFrom: -0.15, zTo: 0.10, side: 0.026, screwR: 0.002 });
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.01, -0.378); g.add(muzzle);
  const grip = new THREE.Object3D(); grip.position.set(0.01, -0.068, 0.062); g.add(grip);
  const fore = new THREE.Object3D(); fore.position.set(0, -0.02, -0.20); g.add(fore);
  const opticMount = new THREE.Object3D(); opticMount.position.set(0, 0.095, -0.05); g.add(opticMount);
  return { group: g, mag, muzzle, bolt: null, stock, grip, fore, opticMount };
}

function buildAWM(ml) {
  const g = new THREE.Group();
  const stock = new THREE.Group(); g.add(stock);
  box(g, ml.olive, 0.05, 0.085, 0.30, 0, -0.01, 0.20);                // 军绿底盘
  box(g, ml.olive, 0.052, 0.03, 0.12, 0, 0.052, 0.21);
  box(stock, ml.dark, 0.056, 0.09, 0.014, 0, -0.005, 0.355);          // 托底板（枪托组，ADS 隐藏）
  box(g, ml.olive, 0.048, 0.07, 0.14, 0, -0.005, 0.02);
  box(g, ml.dark, 0.022, 0.05, 0.038, 0, -0.052, 0.07, 0.35);        // 握区
  box(g, ml.steel, 0.012, 0.008, 0.055, 0, -0.048, 0.055);            // 扳机护圈
  box(g, ml.gunmetal, 0.006, 0.018, 0.007, 0, -0.034, 0.055, 0.3);
  box(g, ml.blued, 0.048, 0.05, 0.20, 0, 0.02, -0.10);               // 皮卡汀尼短导轨
  box(g, ml.steel, 0.04, 0.008, 0.17, 0, 0.052, -0.10);
  const mag = new THREE.Group(); mag.position.set(0, -0.042, -0.10);
  box(mag, ml.steelMag, 0.036, 0.048, 0.095, 0, -0.006, 0, 0.06);
  mag.userData.base = { y: mag.position.y, rx: 0 }; g.add(mag);
  cyl(g, ml.gunmetal, 0.011, 0.04, 0, 0.02, -0.28);                    // 节套
  cyl(g, ml.blued, 0.02, 0.16, 0, 0.02, -0.20);                        // 浮置护管
  cyl(g, ml.gunmetal, 0.009, 0.20, 0, 0.02, -0.36);                    // 重型浮置枪管
  cyl(g, ml.gunmetal, 0.016, 0.075, 0, 0.02, -0.50);                   // 多腔制退器
  for (const bz of [-0.478, -0.498, -0.518]) cyl(g, ml.steel, 0.018, 0.006, 0, 0.02, bz);
  cyl(g, ml.dark, 0.009, 0.01, 0, 0.02, -0.54);
  cyl(g, ml.gunmetal, 0.0035, 0.15, 0.011, -0.008, -0.20);            // 两脚架（收拢）
  cyl(g, ml.gunmetal, 0.0035, 0.15, -0.011, -0.008, -0.20);
  box(g, ml.dark, 0.008, 0.01, 0.012, 0.011, -0.008, -0.125);
  box(g, ml.dark, 0.008, 0.01, 0.012, -0.011, -0.008, -0.125);
  const bolt = new THREE.Group(); bolt.position.set(0.028, 0.055, 0.0); // 旋转后拉枪机
  cyl(bolt, ml.steel, 0.008, 0.10, 0, 0, -0.02);
  cyl(bolt, ml.steel, 0.012, 0.03, 0, 0, 0.045);
  const knobArm = new THREE.Mesh(_cyl, ml.steel);
  knobArm.scale.set(0.008, 0.05, 0.008); knobArm.position.set(0.004, -0.012, 0.012); knobArm.rotation.set(-0.5, 0, -0.5); bolt.add(knobArm);
  sph(bolt, ml.steel, 0.011, 0.014, -0.026, 0.033);
  bolt.userData.baseZ = bolt.position.z; g.add(bolt);
  detailParts(g, ml, { yTop: 0.056, zFrom: -0.18, zTo: 0.16, side: 0.026, screwR: 0.0022 });
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.02, -0.545); g.add(muzzle);
  const grip = new THREE.Object3D(); grip.position.set(0.01, -0.06, 0.07); g.add(grip);
  const fore = new THREE.Object3D(); fore.position.set(0, -0.02, -0.20); g.add(fore);
  const opticMount = new THREE.Object3D(); opticMount.position.set(0, 0.078, -0.10); g.add(opticMount);
  return { group: g, mag, muzzle, bolt, stock, grip, fore, opticMount };
}

function buildMP5(ml) {
  const g = new THREE.Group();
  const stock = new THREE.Group(); g.add(stock);
  cyl(g, ml.blued, 0.026, 0.20, 0, 0.02, -0.02);                       // 圆管机匣
  box(g, ml.polymer, 0.044, 0.05, 0.14, 0, -0.02, 0.01);              // 下机匣
  cyl(g, ml.gunmetal, 0.011, 0.17, 0, 0.052, -0.075);                  // 拉机柄管
  box(g, ml.steel, 0.012, 0.006, 0.05, -0.02, 0.052, -0.03);          // 侧拉机柄
  box(g, ml.steel, 0.008, 0.014, 0.012, -0.026, 0.048, -0.05);
  cyl(g, ml.gunmetal, 0.0075, 0.06, 0, 0.02, -0.15);
  torus(g, ml.steel, 0.011, 0.0018, 0, 0.055, -0.155, 'z');            // 前准星护圈
  box(g, ml.steel, 0.003, 0.014, 0.003, 0, 0.046, -0.155);
  box(g, ml.steel, 0.014, 0.018, 0.02, 0, 0.04, -0.155);
  cyl(g, ml.steel, 0.010, 0.016, 0, 0.052, 0.03);                      // 照门鼓
  box(g, ml.polymer, 0.04, 0.045, 0.13, 0, 0.008, -0.10);             // 环形护木
  torus(g, ml.steel, 0.022, 0.004, 0, 0.008, -0.168, 'z');
  box(g, ml.polymerDark, 0.036, 0.026, 0.06, 0, -0.042, -0.04);        // 弹匣井
  const mag = new THREE.Group(); mag.position.set(0, -0.045, -0.04);
  let cy = -0.01, cz = 0, ca = 0;
  for (let i = 0; i < 3; i++) { box(mag, ml.steelMag, 0.03, 0.042, 0.062, 0, cy, cz, ca); cy -= 0.038 * Math.cos(ca); cz -= 0.038 * Math.sin(ca); ca += 0.22; }
  mag.userData.base = { y: mag.position.y, rx: 0 }; g.add(mag);
  box(g, ml.polymer, 0.03, 0.07, 0.038, 0, -0.062, 0.05, 0.42);       // 握把
  box(g, ml.gunmetal, 0.01, 0.004, 0.06, 0, -0.05, 0.015);
  box(g, ml.gunmetal, 0.006, 0.016, 0.007, 0, -0.038, 0.015, 0.25);
  box(g, ml.dark, 0.002, 0.008, 0.02, 0.023, -0.008, 0.02);           // 快慢机标记
  box(stock, ml.steel, 0.008, 0.008, 0.12, 0.018, 0.025, 0.14);       // 伸缩托双滑轨（ADS 隐藏）
  box(stock, ml.steel, 0.008, 0.008, 0.12, -0.018, 0.025, 0.14);
  box(stock, ml.polymer, 0.042, 0.055, 0.02, 0, 0.02, 0.205);
  box(stock, ml.rubber, 0.046, 0.07, 0.014, 0, 0.005, 0.218);         // 肩垫
  detailParts(g, ml, { yTop: 0.052, zFrom: -0.13, zTo: 0.10, side: 0.024, screwR: 0.002 });
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.02, -0.185); g.add(muzzle);
  const grip = new THREE.Object3D(); grip.position.set(0.01, -0.072, 0.05); g.add(grip);
  const fore = new THREE.Object3D(); fore.position.set(0, -0.02, -0.10); g.add(fore);
  const opticMount = new THREE.Object3D(); opticMount.position.set(0, 0.082, -0.06); g.add(opticMount);
  return { group: g, mag, muzzle, bolt: null, stock, grip, fore, opticMount };
}

/* 军刀：开刃斜面 / 血槽 / 护手 / 缠绳柄 / 柄尾配重 / 刃口高光 */
function buildKnife(ml) {
  const g = new THREE.Group();
  const holder = new THREE.Group(); holder.rotation.y = -Math.PI / 2; g.add(holder);
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.018); shape.lineTo(-0.28, 0.022);
  shape.quadraticCurveTo(-0.36, 0.02, -0.41, 0.004);
  shape.lineTo(0, -0.014); shape.lineTo(0, 0.018);
  const bladeGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.004, bevelEnabled: true, bevelThickness: 0.0035, bevelSize: 0.0045, bevelSegments: 2 });
  bladeGeo.translate(0, 0, -0.002);
  holder.add(new THREE.Mesh(bladeGeo, ml.blade));
  box(holder, ml.bladeEdge, 0.30, 0.004, 0.007, -0.15, -0.008, 0);     // 刃口亮线
  box(holder, ml.dark, 0.16, 0.002, 0.0055, -0.14, 0.008, 0);          // 血槽
  box(holder, ml.steel, 0.014, 0.06, 0.015, 0.006, 0.002, 0);          // 护手
  cyl(holder, ml.gripWrap, 0.0105, 0.10, 0.062, 0.001, 0, 'x');         // 缠绳柄芯
  for (let i = 0; i < 5; i++) torus(holder, ml.gripWrap, 0.0115, 0.0028, 0.026 + i * 0.018, 0.001, 0, 'x');
  sph(holder, ml.steel, 0.0075, 0.115, 0.001, 0);                       // 柄尾配重
  box(holder, ml.steel, 0.012, 0.014, 0.016, 0.122, 0.001, 0);
  // 握刀的简化手（跟随刀姿态）
  const hand = new THREE.Group(); hand.position.set(0.02, -0.02, 0.05); g.add(hand);
  box(hand, ml.arm, 0.05, 0.05, 0.16, 0, -0.06, 0.08, 0.5);
  box(hand, ml.glove, 0.05, 0.05, 0.06, 0, -0.02, 0.01);
  return { group: g };
}

/* 手雷：弹体棱纹 / 引信座 / 保险杆 / 拉环 / 保险销 / 握持手 */
function buildNade(ml) {
  const g = new THREE.Group();
  const body = sph(g, ml.nade, 0.048, 0, 0, 0); body.scale.set(0.096, 0.108, 0.096);
  for (const [R, Y] of [[0.0455, -0.02], [0.0475, 0.005], [0.043, 0.028]]) torus(g, ml.nadeDark, R, 0.0045, 0, Y, 0, 'y');
  for (let i = 0; i < 4; i++) box(g, ml.nadeDark, 0.004, 0.09, 0.004, Math.cos(i * Math.PI / 2) * 0.046, 0, Math.sin(i * Math.PI / 2) * 0.046); // 竖向棱
  cyl(g, ml.nadeDark, 0.012, 0.016, 0, 0.058, 0);                       // 引信座
  box(g, ml.steel, 0.006, 0.05, 0.016, 0.024, 0.04, 0, 0, 0, -0.12);  // 保险杆
  box(g, ml.steel, 0.006, 0.02, 0.016, 0.012, 0.068, 0, 0, 0, 0.7);
  torus(g, ml.steel, 0.011, 0.0018, 0.034, 0.066, 0.014, 'x');         // 拉环
  cyl(g, ml.steel, 0.002, 0.02, 0.026, 0.06, 0.014, 'x');              // 保险销
  const hand = new THREE.Group(); hand.position.set(0, -0.09, 0.03); g.add(hand);
  box(hand, ml.arm, 0.05, 0.05, 0.16, 0, -0.06, 0.08, 0.5);
  box(hand, ml.glove, 0.055, 0.055, 0.06, 0, -0.01, 0.01);
  return { group: g };
}

/* ==================== A1 手—枪一体绑定：短小手臂，绑 grip/foregrip 挂点 ==================== */
/* 材质提亮（袖口/手套/缝线/护腕/指节），从画面下缘斜向上伸到握把与护木，不遮挡中央。 */
function buildArmRig(ml, right) {
  const g = new THREE.Group();
  const s = right ? 1 : -1;
  // 前臂（袖）：从画面下缘斜向上伸入（沿 +z 向后、+y 向上到挂点）
  const fore = box(g, ml.arm, 0.058, 0.058, 0.17, 0, -0.085, 0.10, 0.62, 0, s * 0.12);
  // 袖口 / 护腕（明暗层次）
  box(g, ml.cuff, 0.064, 0.064, 0.028, 0, -0.038, 0.035, 0.62, 0, s * 0.12);
  box(g, ml.stitch, 0.066, 0.003, 0.004, 0, -0.028, 0.028, 0.62, 0, s * 0.12);
  // 手掌（手套）
  const palm = box(g, ml.glove, 0.05, 0.045, 0.062, 0, -0.008, -0.005, 0.3, 0, s * 0.1);
  // 四指（指节 + 缝线）
  for (let i = 0; i < 4; i++) {
    const fx = (i - 1.5) * 0.0125;
    box(g, ml.glove, 0.011, 0.026, 0.03, fx, 0.006, -0.035, -0.5, 0, 0);   // 指节
    box(g, ml.knuckle, 0.012, 0.008, 0.006, fx, 0.018, -0.046, -0.5, 0, 0); // 关节高光
    box(g, ml.stitch, 0.011, 0.002, 0.02, fx, 0.012, -0.03, -0.5, 0, 0);   // 缝线
  }
  // 拇指
  box(g, ml.glove, 0.014, 0.024, 0.026, s * -0.028, -0.006, -0.014, 0, 0, s * 0.5);
  // 手背护腕带
  box(g, ml.cuff, 0.052, 0.02, 0.05, 0, 0.012, 0.012, 0.3, 0, 0);
  g.userData.isArmRig = true;
  return { group: g, fore, palm, side: s };
}

/* ==================== A3 独立 3D 瞄具（导轨卡座 + 螺钉 + 镜片 + 发光分划 + 暗角/色散） ====================
 * v1.3.4：镜框外壳(frame) / 镜片(lens) / 发光分划(reticle) 三拆分，各自具名 + userData.part，
 * 互不合并、可单独热替换；分划几何与外壳彻底分离。 */
function buildOpticModel(ml, type) {
  const g = new THREE.Group();
  const T = tex();
  const tag = (m, part, name) => { if (m) { m.userData.part = part; m.name = name || part; } return m; };
  // frame 用空几何主网格承载全部外壳机械件（子件坐标沿用旧值，视觉零变化）
  const frame = tag(new THREE.Mesh(new THREE.BufferGeometry(), ml.anodized), 'frame', 'opticFrame');
  g.add(frame);
  let lens = null, reticle = null;
  // 通用导轨卡座 + 双螺钉（所有瞄具都有，归入 frame）
  box(frame, ml.anodized, 0.034, 0.014, 0.05, 0, -0.012, 0);
  for (const sz of [-0.016, 0.016]) { cyl(frame, ml.steel, 0.0026, 0.006, 0.012, -0.004, sz, 'x'); cyl(frame, ml.steel, 0.0026, 0.006, -0.012, -0.004, sz, 'x'); }
  const lensMat = markHighMetal(new THREE.MeshStandardMaterial({ color: 0x2a3c55, metalness: 0.7, roughness: 0.08, envMap: T.env, envMapIntensity: 1.4 }));
  const addPart = (m) => { m.visible = false; g.add(m); return m; };
  if (type === 'iron') {
    // 机瞄：照门 + 准星（无实体镜片，保留不可见 lens 占位以统一三拆分契约）
    box(frame, ml.blued, 0.026, 0.016, 0.012, 0, 0.012, 0.016);
    box(frame, ml.blued, 0.006, 0.02, 0.006, 0, 0.022, 0.016);
    box(frame, ml.blued, 0.004, 0.014, 0.004, 0, 0.018, -0.03);
    lens = tag(new THREE.Mesh(_box, lensMat), 'lens', 'opticLens');
    lens.scale.set(0.001, 0.001, 0.001); addPart(lens);
    reticle = tag(new THREE.Mesh(new THREE.PlaneGeometry(0.002, 0.002), basic(0xffb020, 0.9, true)), 'reticle', 'opticReticle');
    reticle.position.set(0, 0.018, -0.032); addPart(reticle);
  } else if (type === 'reddot') {
    // 红点 1×：圆镜筒 + 红色发光点 + 镜片反光 + 边缘畸变环
    cyl(frame, ml.anodized, 0.016, 0.052, 0, 0.014, -0.004);
    torus(frame, ml.blued, 0.016, 0.003, 0, 0.014, -0.032, 'z');
    lens = tag(cyl(g, lensMat, 0.015, 0.003, 0, 0.014, -0.033), 'lens', 'opticLens'); lens.rotation.x = Math.PI / 2;
    reticle = tag(new THREE.Mesh(new THREE.SphereGeometry(0.0022, 8, 6), basic(0xff2a20, 1, true)), 'reticle', 'opticReticle');
    reticle.position.set(0, 0.014, -0.036); addPart(reticle);
    cyl(frame, ml.blued, 0.006, 0.01, 0.014, 0.03, -0.004, 'y');            // 高低调节钮
  } else if (type === 'holo') {
    // 全息 1×：方视窗 + 环形分划（分划 root 为 Mesh，发光点与圈为独立子 Mesh，均不并入外壳）
    box(frame, ml.anodized, 0.042, 0.036, 0.05, 0, 0.018, -0.004);
    box(frame, ml.dark, 0.034, 0.028, 0.003, 0, 0.018, -0.031);
    lens = tag(box(g, lensMat, 0.034, 0.028, 0.002, 0, 0.018, -0.032), 'lens', 'opticLens');
    reticle = tag(new THREE.Mesh(new THREE.TorusGeometry(0.008, 0.0012, 6, 20), basic(0xff5a3a, 1, true)), 'reticle', 'opticReticle');
    reticle.position.set(0, 0.018, -0.035); addPart(reticle);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0016, 8, 6), basic(0xff3a20, 1, true));
    dot.userData.part = 'reticle'; reticle.add(dot);
    box(frame, ml.blued, 0.008, 0.01, 0.02, 0.024, 0.04, -0.004);
  } else if (type === 'acog') {
    // 3.5× 战术镜：锥筒 + 三角/十字分划 + 倍率视差
    cyl(frame, ml.anodized, 0.019, 0.075, 0, 0.016, -0.012);
    cone(frame, ml.anodized, 0.024, 0.019, 0.028, 0, 0.016, -0.062);
    lens = tag(cyl(g, lensMat, 0.022, 0.003, 0, 0.016, -0.078), 'lens', 'opticLens'); lens.rotation.x = Math.PI / 2;
    const chevGeo = new THREE.BufferGeometry();
    const pts = new Float32Array([0, 0.03, -0.08, -0.008, 0.014, -0.08, 0.008, 0.014, -0.08]);
    chevGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    reticle = tag(new THREE.Mesh(chevGeo, basic(0xffb020, 1, true)), 'reticle', 'opticReticle');
    reticle.material.side = THREE.DoubleSide; addPart(reticle);
    const tri = new THREE.Mesh(new THREE.PlaneGeometry(0.01, 0.008), basic(0xffcc44, 1, true));
    tri.position.set(0, 0.02, -0.081); tri.userData.part = 'reticle'; reticle.add(tri);
    cyl(frame, ml.blued, 0.008, 0.012, 0, 0.034, -0.012, 'y');              // 变倍/风偏钮
    cyl(frame, ml.blued, 0.006, 0.01, 0.02, 0.016, -0.012, 'x');
  } else if (type === 'sniper') {
    // AWM 固定 6×/8× 狙击镜：长镜筒 + 物镜喇叭 + 目镜 + 十字分划 + 调焦钮 + 变倍环
    cyl(frame, ml.anodized, 0.017, 0.16, 0, 0.02, -0.02);
    cone(frame, ml.anodized, 0.026, 0.017, 0.05, 0, 0.02, -0.125);
    cone(frame, ml.anodized, 0.017, 0.021, 0.045, 0, 0.02, 0.062);
    lens = tag(cyl(g, lensMat, 0.024, 0.003, 0, 0.02, -0.152), 'lens', 'opticLens'); lens.rotation.x = Math.PI / 2;
    cyl(frame, ml.blued, 0.0145, 0.016, 0, 0.02, -0.01);                    // 变倍环
    cyl(frame, ml.blued, 0.009, 0.018, 0, 0.045, -0.02, 'y');               // 高低钮
    cyl(frame, ml.blued, 0.009, 0.016, 0.024, 0.02, -0.02, 'x');            // 风偏钮
    box(frame, ml.steel, 0.02, 0.012, 0.02, 0, -0.008, 0.02);              // 镜座环
    // 十字分划（细线 + 密位刻度）：root 为一条横向 Mesh，其余为独立子 Mesh
    const mkLine = (w, h, x, y) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), basic(0x10161c, 0.95));
      m.position.set(x, y, -0.156); m.userData.part = 'reticle'; return m;
    };
    reticle = tag(mkLine(0.04, 0.0012, 0, 0.02), 'reticle', 'opticReticle'); addPart(reticle);
    reticle.add(mkLine(0.0012, 0.04, 0, 0.02));
    for (let i = 1; i <= 3; i++) { reticle.add(mkLine(0.008, 0.001, 0, 0.02 + i * 0.006)); reticle.add(mkLine(0.008, 0.001, 0, 0.02 - i * 0.006)); reticle.add(mkLine(0.001, 0.008, i * 0.006, 0.02)); reticle.add(mkLine(0.001, 0.008, -i * 0.006, 0.02)); }
    const ctr = new THREE.Mesh(new THREE.SphereGeometry(0.0012, 6, 5), basic(0x10161c, 0.95));
    ctr.position.set(0, 0.02, -0.156); ctr.userData.part = 'reticle'; reticle.add(ctr);
  }
  /* v1.3.1 黑圆盘根因对象：0.12m 平面距相机 0.09m 张角 67° + opticRig 脱离枪身。
   * v1.3.4 保留引用兼容旧测试，但恒隐藏；暗角/色散改由 ADS 独立通道 GLSL 完成，绝不叠主场景。 */
  const vig = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.12), new THREE.MeshBasicMaterial({ map: T.vignette, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  vig.position.set(0, 0.02, -0.09); vig.visible = false; vig.userData.part = 'legacyVig'; g.add(vig);
  const chroma = new THREE.Mesh(new THREE.RingGeometry(0.02, 0.055, 24), basic(0x3a6cff, 0.0, true));
  chroma.position.set(0, 0.02, -0.088); chroma.visible = false; chroma.userData.part = 'legacyChroma'; g.add(chroma);
  g.userData = {
    type, reticle, vig, chroma, lens: true, frame, lensMesh: lens,
    parts: { frame, lens, reticle },
  };
  return g;
}

/* ==================== v1.3.4 CC0 GLB 可选覆盖（零新增依赖 / 失败静默回退） ====================
 * 方案选择：build.mjs 将 three 全量 inline，动态 import('three/examples/.../GLTFLoader.js')
 * 无法被 esbuild 静态解析，且外链 CDN 违反零网络请求约束。因此用极简 glTF 2.0 GLB 读取
 * （GLB chunk + BufferView/Accessor + POSITION/NORMAL/indices + 基础 PBR），只读用户放在同源
 * 的合规 GLB；加载/解析任何失败都返回 false，程序化 mesh 原样保留。 */
const GLB_MAGIC = 0x46546c67;
const GLB_JSON = 0x4e4f534a;
const GLB_BIN = 0x004e4942;

function readGlbAccessor(dv, gltf, idx, asIndex) {
  const acc = gltf.accessors[idx];
  const bv = gltf.bufferViews[acc.bufferView];
  const comp = acc.componentType;
  const comps = acc.type === 'VEC3' ? 3 : (acc.type === 'VEC4' ? 4 : (acc.type === 'VEC2' ? 2 : 1));
  const width = comp === 5121 ? 1 : (comp === 5123 ? 2 : 4);
  const stride = bv.byteStride || (comps * width);
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = (asIndex && comp === 5125) ? new Uint32Array(acc.count * comps)
    : (asIndex ? new Uint16Array(acc.count * comps) : new Float32Array(acc.count * comps));
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < comps; c++) {
      const o = base + i * stride + c * width;
      out[i * comps + c] = comp === 5126 ? dv.getFloat32(o, true)
        : comp === 5125 ? dv.getUint32(o, true)
          : comp === 5123 ? dv.getUint16(o, true)
            : comp === 5121 ? dv.getUint8(o) : dv.getInt8(o);
    }
  }
  return out;
}

async function parseCc0Glb(buffer) {
  const head = new DataView(buffer);
  if (head.byteLength < 20 || head.getUint32(0, true) !== GLB_MAGIC || head.getUint32(4, true) !== 2) throw new Error('bad glb');
  const total = Math.min(head.getUint32(8, true), buffer.byteLength);
  let off = 12, json = null, bin = null;
  while (off + 8 <= total) {
    const clen = head.getUint32(off, true), ctype = head.getUint32(off + 4, true);
    const view = new Uint8Array(buffer, off + 8, clen);
    if (ctype === GLB_JSON) json = JSON.parse(new TextDecoder().decode(view));
    else if (ctype === GLB_BIN) bin = view;
    off += 8 + clen + ((4 - (clen & 3)) & 3);
  }
  if (!json || !bin) throw new Error('glb chunks missing');
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const group = new THREE.Group();
  for (const mesh of (json.meshes || [])) {
    for (const prim of (mesh.primitives || [])) {
      if (!prim.attributes || prim.attributes.POSITION === undefined) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(readGlbAccessor(dv, json, prim.attributes.POSITION, false), 3));
      if (prim.attributes.NORMAL !== undefined) geo.setAttribute('normal', new THREE.BufferAttribute(readGlbAccessor(dv, json, prim.attributes.NORMAL, false), 3));
      else geo.computeVertexNormals();
      if (prim.indices !== undefined) geo.setIndex(new THREE.BufferAttribute(readGlbAccessor(dv, json, prim.indices, true), 1));
      const src = (json.materials || [])[prim.material] || {};
      const pbr = src.pbrMetallicRoughness || {};
      const c = pbr.baseColorFactor || [0.62, 0.64, 0.67, 1];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(c[0], c[1], c[2]),
        metalness: Math.min(0.6, Number(pbr.metallicFactor) || 0),
        roughness: Math.max(0.35, pbr.roughnessFactor === undefined ? 0.6 : Number(pbr.roughnessFactor)),
      });
      group.add(new THREE.Mesh(geo, mat));
    }
  }
  if (!group.children.length) throw new Error('glb primitives empty');
  return group;
}

/* window.__CF_LOAD_CC0_GLB__({ slot|weapon|optic, url }) → Promise<boolean>
 * 例：{ weapon: 'ak47', url: '/glb/ak47_cc0.glb' } / { optic: 'reddot', url: '/glb/eotech_cc0.glb' }
 * 失败一律 false，绝不影响程序化默认模型。 */
export async function loadCc0Glb(vm, opts) {
  try {
    if (!vm || !opts) return false;
    const url = opts.url || opts.src;
    if (typeof url !== 'string' || !url || typeof fetch !== 'function') return false;
    const slot = opts.slot || opts.weapon || opts.optic;
    if (!slot) return false;
    const res = await fetch(url);
    if (!res || res.ok === false || typeof res.arrayBuffer !== 'function') return false;
    const group = await parseCc0Glb(await res.arrayBuffer());
    if (opts.optic || (vm.optics && vm.optics[slot])) {
      const o = vm.optics[slot];
      o.traverse((n) => { if (n.isMesh) n.visible = false; });
      o.add(group); o.userData.glbRoot = group;
    } else if (vm.models && vm.models[slot]) {
      const m = vm.models[slot];
      m.group.traverse((n) => { if (n.isMesh) n.visible = false; });
      m.group.add(group); m.glbRoot = group;
    } else return false;
    if (!vm._glbLoaded) vm._glbLoaded = [];
    vm._glbLoaded.push({ slot, url });
    return true;
  } catch (e) { return false; }
}

export function installGlbLoader(vm) {
  if (typeof window === 'undefined') return;
  window.__CF_LOAD_CC0_GLB__ = (opts) => loadCc0Glb(vm, opts);
  window.__CF_GLB_LOADED__ = () => (vm && vm._glbLoaded) ? vm._glbLoaded.slice() : [];
}

/* ==================== 第一人称视图模型 ==================== */
let VM = null; // 模块级注册表：WeaponSystem._vmTick 每帧驱动内部动画（game.js 无需改动）

export function buildViewModel() {
  const T = tex();
  /* 材质分层：发蓝钢 / 磷化 / 阳极氧化铝 / 聚合物颗粒 / 木纹(顺枪身) / 橡胶 / 油污 / 刻字 / 手臂提亮
   * 大面件 metalness≤0.6、roughness≥0.35 保证最差光照下不全黑（现有 art-smoke 断言）。 */
  const ml = {
    blued: stdMat(T.metal, 0x3e434b, 0.55, 0.45, 0.7),
    steel: stdMat(T.metal, 0x5c626b, 0.52, 0.5, 0.6),
    steelMag: stdMat(T.metal, 0x474c54, 0.5, 0.55, 0.55),
    gunmetal: stdMat(T.metal, 0x30343a, 0.52, 0.55, 0.55),
    dark: stdMat(T.poly, 0x17181b, 0.35, 0.72, 0.35),
    polymer: stdMat(T.poly, 0x2c2e31, 0.12, 0.72, 0.4),
    polymerDark: stdMat(T.poly, 0x202225, 0.15, 0.68, 0.4),
    olive: stdMat(T.poly, 0x4a5238, 0.1, 0.78, 0.4),
    wood: stdMat(T.wood, 0x9a6830, 0.0, 0.62, 0.45),
    gripWrap: stdMat(T.poly, 0x1c1c20, 0.05, 0.9, 0.3),
    rubber: stdMat(T.poly, 0x141518, 0.05, 0.92, 0.3),            // 托底板/贴腮
    anodized: stdMat(T.metal, 0x2b3038, 0.45, 0.5, 0.6),          // 铝合金阳极氧化
    phosphated: stdMat(T.metal, 0x35383d, 0.4, 0.62, 0.5),        // 磷化处理
    etch: stdMat(T.metal, 0x9aa2ac, 0.3, 0.5, 0.5),               // 铭文刻字（浅）
    oil: stdMat(T.poly, 0x0d0f12, 0.2, 0.85, 0.3),                // 油污/指纹层
    blade: markHighMetal(new THREE.MeshStandardMaterial({ color: 0xdfe6ee, metalness: 1.0, roughness: 0.16, envMap: T.env, envMapIntensity: 1.1 })),
    bladeEdge: markHighMetal(new THREE.MeshStandardMaterial({ color: 0xf2f7fb, metalness: 1.0, roughness: 0.08, envMap: T.env, envMapIntensity: 1.3 })),
    lens: markHighMetal(new THREE.MeshStandardMaterial({ color: 0x2a3c55, metalness: 0.7, roughness: 0.08, envMap: T.env, envMapIntensity: 1.4 })),
    nade: stdMat(T.poly, 0x3d5230, 0.25, 0.6, 0.45),
    nadeDark: stdMat(T.poly, 0x27331e, 0.3, 0.62, 0.4),
    arm: stdMat(T.poly, 0x6b7280, 0.05, 0.82, 0.4),               // 提亮：作战服袖
    cuff: stdMat(T.poly, 0x4b525c, 0.05, 0.85, 0.35),             // 护腕
    glove: stdMat(T.poly, 0x3a4048, 0.05, 0.85, 0.35),            // 手套（不再近黑）
    knuckle: stdMat(T.poly, 0x565e68, 0.05, 0.8, 0.4),            // 指节护片
    stitch: stdMat(T.poly, 0x8b939d, 0.05, 0.8, 0.4),             // 缝线
  };

  const root = new THREE.Group();
  // gun（game.js 控制整体位置/可见性）；gunRig 内部由 _vmTick 驱动（ADS 对齐/后坐/摆动/换弹倾斜）
  const gun = new THREE.Group();
  const gunRig = new THREE.Group(); gun.add(gunRig);
  const models = { ak47: buildAK(ml), m4a1: buildM4(ml), awm: buildAWM(ml), mp5: buildMP5(ml) };
  for (const id in models) {
    const m = models[id];
    m.group.visible = false;
    // 结构件数量（A2 ≥25，测试断言）：traverse 计数
    let n = 0; m.group.traverse(o => { if (o.isMesh) n++; }); m.partCount = n;
    gunRig.add(m.group);
  }
  models.ak47.group.visible = true;
  gun.position.set(0.22, -0.2, -0.45);
  root.add(gun);

  // A3 瞄具：一次性建好全部 4 种 + AWM 狙击镜，运行时按 cf_optic 切换可见性（切枪/改配置即时生效）
  const opticRig = new THREE.Group();
  opticRig.position.set(0, 0.10, -0.10);
  const optics = {};
  for (const type of OPTIC_KEYS.concat(['sniper'])) {
    const o = buildOpticModel(ml, type);
    o.visible = false;
    optics[type] = o;
    opticRig.add(o);
  }
  optics[readOptic()].visible = true;
  optics.sniper.visible = false; // AWM 时才显示
  gunRig.add(opticRig);

  // A1 手臂：真实渲染手臂绑在 gunRig 的 grip/foregrip 挂点，枪动手跟着动
  const armsRig = new THREE.Group();
  const armRrig = buildArmRig(ml, true);
  const armLrig = buildArmRig(ml, false);
  armRrig.group.position.set(0.01, -0.07, 0.075);   // 右手握握把
  armLrig.group.position.set(-0.02, -0.02, -0.20);  // 左手托护木
  armLrig.group.rotation.y = 0.18;
  armsRig.add(armRrig.group, armLrig.group);
  gunRig.add(armsRig);

  // AWM 狙击镜外观兼容组（game.js 会设 vm.scope.visible/position；真正的 8× 镜在 opticRig.sniper）
  const scope = new THREE.Group(); scope.visible = false; root.add(scope);

  // 军刀 / 手雷（含各自简化握持手）
  const knife = buildKnife(ml).group;
  knife.position.set(0.24, -0.22, -0.4); knife.rotation.y = 0.3; knife.visible = false; root.add(knife);
  const nade = buildNade(ml).group;
  nade.position.set(0.24, -0.24, -0.4); nade.visible = false; root.add(nade);

  // 枪口焰：主 Mesh + 2 个共享材质的子层（多层叠加）。game.js 读写 flash.material.opacity / rotation.z
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffe0b0, map: T.star, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const flash = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), flashMat);
  const layer2 = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.14), flashMat);
  layer2.position.z = 0.004; layer2.rotation.z = 0.7; flash.add(layer2);
  const layer3 = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), flashMat);
  layer3.position.z = -0.004; layer3.rotation.z = -0.4; flash.add(layer3);
  flash.position.set(0.22, -0.17, -0.78);
  root.add(flash);

  // 兼容层：armR/armL 保留字段与语义（右/左臂控制对象，game.js 会写 position/visible）。
  // 真实渲染手臂已在 gunRig 下绑挂点（枪动手跟），此处为空 Group 以兼容 game.js 的旧写入而不报错。
  const armR = new THREE.Group(); const armL = new THREE.Group();
  armR.position.set(0.2, -0.23, -0.28); armL.position.set(-0.02, -0.25, -0.5);
  root.add(armR, armL);

  root.renderOrder = 999;
  // 补光（root 子节点，随 root 加入 viewScene 自动生效；现有 art-smoke 断言 ≥2 盏 DirectionalLight）
  const rimLight = new THREE.DirectionalLight(0xa8c4de, 0.9); rimLight.position.set(-0.25, 0.7, -0.95);
  const fillLight = new THREE.DirectionalLight(0xe6ecf2, 0.6); fillLight.position.set(0.45, -0.15, 1.0);
  root.add(rimLight, fillLight);
  // 枪口动态光（viewScene 内，开火瞬间提亮；PointLight 不参与 DirectionalLight 计数）
  const muzzlePL = new THREE.PointLight(0xffc888, 0, 1.2, 2); muzzlePL.position.set(0.1, -0.1, -0.7); root.add(muzzlePL);

  const vm = {
    root, gun, scope, knife, nade, flash, armL, armR,
    models,
    env: T.env,   // 契约字段：mapping 已设为 EquirectangularReflectionMapping
    mags: { ak47: models.ak47.mag, m4a1: models.m4a1.mag, awm: models.awm.mag, mp5: models.mp5.mag },
    muzzles: { ak47: models.ak47.muzzle, m4a1: models.m4a1.muzzle, awm: models.awm.muzzle, mp5: models.mp5.muzzle },
    // 新增字段（不删改旧字段）
    gunRig, opticRig, optics, armsRig, armRrig, armLrig, muzzlePL, ml,
    _glbLoaded: [],
  };
  VM = vm;
  installGlbLoader(vm); // v1.3.4：挂 window.__CF_LOAD_CC0_GLB__（无 window 时静默跳过）
  return vm;
}

function smooth(t) { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); }
/* 安全事件派发（node 无 document/CustomEvent 时静默跳过） */
function emit(name, detail) {
  try {
    if (typeof CustomEvent === 'undefined') return;
    // 统一事件总线：document 与 window 各派发一次。
    // ui.js 监听 document；layout.js / WeaponSystem 监听 window；
    // 每个监听方只挂在其中一个目标上，故不会重复处理。
    if (typeof document !== 'undefined' && document.dispatchEvent)
      document.dispatchEvent(new CustomEvent(name, { detail }));
    if (typeof window !== 'undefined' && window.dispatchEvent)
      window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch (e) {}
}

/* 批次 2：翻越 / 治疗事件的双总线监听。
 * 工程主程 cf:mantle 在 document 派发、game.js cf:medic 在 document 派发；
 * emit() 兼容在 document + window 双派发。这里两个目标都挂，用 detail 引用 + 时间窗去重，
 * 保证一次事件恰好处理一次（不重复触发动画），且 node/无 window 环境安全跳过。 */
function bindArtEvent(name, handler) {
  let lastDetail = null, lastT = 0;
  const fn = (e) => {
    const d = e && e.detail;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (d && d === lastDetail && now - lastT < 80) return;
    lastDetail = d; lastT = now;
    try { handler(d || {}); } catch (err) {}
  };
  try {
    if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener(name, fn);
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener(name, fn);
  } catch (e) {}
}

/* ==================== 武器状态机（本地玩家；对外签名不变） ==================== */
export class WeaponSystem {
  constructor(weapons = ['ak47', 'pistolLike']) {
    this.primary = 'ak47';
    this.slots = { 1: 'ak47', 2: 'mp5', 3: 'knife', 4: 'grenade' };
    this.current = 1;
    this.ammo = {};
    this.reset(['ak47']);
    this.state = 'idle';
    this.timer = 0;
    this.fireCd = 0;
    this.scoped = false;
    this.ads = false;
    this.viewmodel = null;
    this.recoilPitch = 0; this.recoilYaw = 0;
    this.kickZ = 0;
    this.lastShot = -1;
    this.shotIndex = 0;
    // v1.3 视图模型动画状态（构造时一次性分配，不每帧 new）
    this._vmSeenShot = 0;
    this._boltT = 0;
    this._innerKick = 0;
    this._lastWid = null;
    this._adsL = 0;
    this._adsT = 0;                  // v1.3.4：抬枪→贴腮→镜片就位分段进度
    this._opticSwitch = 0;           // v1.3.4：瞄具切换过渡（0~1）
    this._lastOpticId = null;
    this._bobT = 0;
    this._breathT = 0;
    this._landDip = 0;
    this._shellPool = null;   // 惰性创建（需 VM）
    this._shellI = 0;
    this._lastAds = false;
    this._lastReload = false;
    this._optic = OPTICS[readOptic()];
    // 批次 2：翻越 / 治疗叠加动画状态（纯数值，不进入 state 状态机）
    this._mantleT = 0;
    this._mantleDur = 0.55;
    this._mantleK = 0;
    this._medicTarget = 0;
    this._medicK = 0;
    // cf:mantle 手撑翻越（约 0.55s）/ cf:medic 低头取物操作，与换弹动画互斥
    bindArtEvent('cf:mantle', (d) => {
      const t = Number(d && d.t);
      this._mantleDur = (isFinite(t) && t > 0) ? Math.min(1.2, t) : 0.55;
      this._mantleT = this._mantleDur;
    });
    bindArtEvent('cf:medic', (d) => { this._medicTarget = (d && d.on) ? 1 : 0; });
    try {
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('cf:optic', () => { this._optic = OPTICS[readOptic()]; });
      }
    } catch (e) {}
  }

  reset(primary) {
    primary = Array.isArray(primary) ? primary[0] : primary;
    this.primary = primary || 'ak47';
    this.slots = { 1: this.primary, 2: 'mp5', 3: 'knife', 4: 'grenade' };
    this.current = 1;
    this.ammo = {};
    for (const id of [this.primary, 'mp5']) {
      const w = WEAPONS[id];
      if (w) this.ammo[id] = { mag: w.mag, reserve: w.reserve };
    }
    this.ammo.knife = { mag: Infinity, reserve: Infinity };
    this.ammo.grenade = { count: WEAPONS.grenade.maxCount };
    this.state = 'idle'; this.timer = 0; this.fireCd = 0; this.scoped = false; this.ads = false;
    this._boltT = 0; this._innerKick = 0; this._lastWid = null; this._adsL = 0; this._adsT = 0; this._opticSwitch = 0; this._lastOpticId = null; this._landDip = 0;
    this._mantleT = 0; this._mantleK = 0; this._medicTarget = 0; this._medicK = 0;
    this._optic = OPTICS[readOptic()];
  }

  get weapon() { return WEAPONS[this.slots[this.current]] || WEAPONS.knife; }
  get wid() { return this.slots[this.current]; }
  get opticMag() { return this._optic ? this._optic.mag : 1; } // 供工程主程可选接入 FOV 倍率
  get optic() { return this._optic; }

  switchSlot(s) {
    if (s === this.current || this.state === 'switch') return false;
    if (s === 4 && this.ammo.grenade.count <= 0) return false;
    this.current = s;
    this.state = 'switch';
    this.timer = 0.35;
    this.scoped = false;
    this.ads = false;
    return true;
  }

  next() {
    let s = this.current;
    for (let i = 0; i < 4; i++) {
      s = s % 4 + 1;
      if (s !== 4 || this.ammo.grenade.count > 0) return this.switchSlot(s);
    }
    return false;
  }

  startReload() {
    const w = this.weapon;
    if (w.melee || this.state !== 'idle' || this.scoped) return false;
    const a = this.ammo[this.wid];
    if (!a || a.mag >= w.mag || (a.reserve !== Infinity && a.reserve <= 0)) return false;
    this.state = 'reload';
    this.timer = w.reload;
    this.ads = false;
    return true;
  }

  setAds(on) {
    if (!on) { this.ads = false; return this.ads; }
    const w = this.weapon;
    if (w.ads && this.state === 'idle' && !this.scoped) this.ads = true;
    return this.ads;
  }

  toggleScope() {
    const w = this.weapon;
    if (!w.scope || this.state !== 'idle') return this.scoped;
    this.scoped = !this.scoped;
    return this.scoped;
  }

  // 新增（不改对外签名）：落地缓冲下压，供未来 game.js onLand 接线；内部由 _vmTick 衰减
  onLand(v = 0.5) { this._landDip = Math.min(0.14, 0.02 + v * 0.1); }

  update(dt, wishMoving) {
    const out = { fired: false, dry: false, wantThrow: false, meleeSwing: null };
    if (this.state === 'reload' || this.state === 'switch' || this.state === 'throwing') {
      this.timer -= dt;
      if (this.timer <= 0) {
        if (this.state === 'reload') {
          const w = this.weapon, a = this.ammo[this.wid];
          const need = w.mag - a.mag;
          const take = a.reserve === Infinity ? need : Math.min(need, a.reserve);
          a.mag += take;
          if (a.reserve !== Infinity) a.reserve -= take;
        }
        if (this.state === 'throwing') out.wantThrow = true;
        this.state = 'idle';
      }
    }
    this.fireCd -= dt;
    this._vmTick(dt, wishMoving);
    return out;
  }

  /* ---- 视图模型内部动画（A1/A3：不改对外签名，不每帧 new 对象） ---- */
  _vmTick(dt, wishMoving) {
    const vm = VM;
    if (!vm) return;
    // 批次 2：翻越 sin 包络(0→1→0，约 0.55s 完成) / 治疗平滑渐入渐出（纯数值，不碰 state 状态机）
    if (this._mantleT > 0) {
      this._mantleT = Math.max(0, this._mantleT - dt);
      const p = 1 - this._mantleT / (this._mantleDur || 0.55);
      this._mantleK = Math.sin(Math.max(0, Math.min(1, p)) * Math.PI);
    } else this._mantleK = 0;
    const mt = this._medicTarget || 0;
    this._medicK += (mt - this._medicK) * Math.min(1, dt * 9);
    if (Math.abs(this._medicK - mt) < 0.002) this._medicK = mt;
    const wid = this.wid;
    const isGun = !(wid === 'knife' || wid === 'grenade');
    const opticId = wid === 'awm' ? 'sniper' : (this._optic ? this._optic.id : 'reddot');
    const cfg = OPTICS[opticId] || OPTICS.reddot;

    // 各枪子模型显隐（现有 art-smoke 断言）
    for (const id in vm.models) vm.models[id].group.visible = (id === wid);
    // 枪口焰挂到当前武器 muzzle（现有 art-smoke 断言 vm.flash.parent === vm.muzzles[wid]）
    const mz = vm.muzzles[wid];
    if (mz && vm.flash.parent !== mz) { mz.add(vm.flash); vm.flash.position.set(0, 0, 0); }

    // 瞄具可见性（A3：按 cf_optic / AWM 固定狙击镜切换，进入对局即时生效）
    for (const type in vm.optics) vm.optics[type].visible = (type === opticId) && isGun;

    // 开火检测（供拉栓/内部后坐/枪口光/抛壳）
    if (this.shotIndex !== this._vmSeenShot) {
      this._vmSeenShot = this.shotIndex;
      this._boltT = wid === 'awm' ? 0.55 : 0;
      this._innerKick = 1;
      vm.muzzlePL.intensity = 2.2;
      this._spawnShell(vm, wid);
      emit('cf:fire', { wid });
    }
    this._innerKick = Math.max(0, this._innerKick - dt * 7);
    this._boltT = Math.max(0, this._boltT - dt);
    this._landDip = Math.max(0, this._landDip - dt * 3.5);
    vm.muzzlePL.intensity = Math.max(0, vm.muzzlePL.intensity - dt * 26);

    // ADS 过渡 0.12~0.18s（各瞄具独立 adsTime），开镜事件驱动 HUD 淡出（与 layout.js 联动）
    const adsTarget = (this.ads || this.scoped) ? 1 : 0;
    const speed = 1 / Math.max(0.06, cfg.adsTime);
    this._adsL += (adsTarget - this._adsL) * Math.min(1, dt * speed * 3.2);
    const adsL = this._adsL;
    if (adsTarget !== (this._lastAds ? 1 : 0)) {
      this._lastAds = !!adsTarget;
      emit('cf:ads', { on: !!adsTarget, optic: opticId, mag: cfg.mag });
    }

    // 走动摆枪 / 静止呼吸 / 落地缓冲下压
    this._bobT += dt * (wishMoving ? 9 : 2.2);
    this._breathT += dt;
    const bob = wishMoving ? Math.sin(this._bobT) * 0.012 : Math.sin(this._breathT * 1.6) * 0.003;
    const dip = this._landDip;

    // 批次 2：翻越 / 治疗叠加包络（与换弹/切枪互斥，翻越优先、治疗让位，绝不叠加进 state 状态机）
    const busy = (this.state === 'reload' || this.state === 'switch');
    const mK = busy ? 0 : this._mantleK;           // 翻越：左手前下撑 + 枪身下沉再抬回
    let hK = busy ? 0 : this._medicK;              // 治疗：左手取物 + 低头看手
    hK *= (1 - Math.min(1, mK * 2));

    // gunRig：ADS 三点对齐（镜轴落屏幕中心）+ 枪身整体下移后推（枪托隐藏，绝不糊屏）
    vm.gunRig.position.set(0, bob - dip - adsL * 0.05 - mK * 0.05 - hK * 0.02,
      -adsL * 0.10 + this._innerKick * 0.012 - mK * 0.015);
    vm.gunRig.rotation.x = this._innerKick * 0.05 + adsL * 0.02 + hK * 0.12 + mK * 0.05; // 低头看手
    vm.gunRig.rotation.z = (this.state === 'reload' ? 0.14 : 0) * (1 - adsL) - (wishMoving ? Math.sin(this._bobT * 0.5) * 0.01 : 0);

    // armsRig：手臂随 gunRig 动（绑 grip/fore 挂点）；换弹时左手离护木
    let reloadP = 0;
    if (this.state === 'reload') reloadP = Math.min(1, 1 - this.timer / (this.weapon.reload || 1));
    const leftOff = (this.state === 'reload') ? Math.sin(Math.min(1, reloadP * 1.6) * Math.PI) : 0;
    vm.armLrig.group.position.y = -0.02 + leftOff * 0.10 - mK * 0.07 - hK * 0.10;
    vm.armLrig.group.position.z = -0.20 + leftOff * 0.06 - mK * 0.13 - hK * 0.02;
    vm.armLrig.group.rotation.x = leftOff * 0.8 + mK * 0.95 + hK * 0.5;
    vm.armLrig.group.rotation.z = -hK * 0.45 - mK * 0.2;   // 取物内扣 / 撑地外翻
    vm.armRrig.group.rotation.z = this._innerKick * 0.06;
    // 切枪 0.35s 下沉/抬入有重量感
    const switchK = this.state === 'switch' ? Math.sin((1 - this.timer / 0.35) * Math.PI) : 0;
    vm.armsRig.position.y = -switchK * 0.06 - adsL * 0.02;

    // v1.3.1 A1 修复：ADS 时不再做 opticRig 的 position/scale 动画——瞄具组固定挂枪
    //（创建值 position(0,0.10,-0.10)、scale 1），随 gunRig 一起动，绝不脱离枪身漂浮。
    // 镜内视觉（暗角/色散/分划）全部交给屏幕空间 #scopeOverlay（ui.js + index.template.html），
    // 3D vig/chroma/reticle 恒隐藏（材质对象保留，避免其它引用报错）。
    const o = vm.optics[opticId];
    if (o && o.userData) {
      if (o.userData.vig) o.userData.vig.visible = false;
      if (o.userData.chroma) o.userData.chroma.visible = false;
      if (o.userData.reticle) o.userData.reticle.visible = false;
    }

    const model = vm.models[wid];
    if (!model) return;
    const g = model.group;
    // 切枪：内侧翻转入场
    if (this.state === 'switch') { g.rotation.y = switchK * 0.5; g.position.y = -switchK * 0.03; }
    else { g.rotation.y = 0; g.position.y = 0; }
    // 开火内部微后挫 + ADS 枪身下沉（枪托隐藏，避免后部糊屏）
    g.position.z = -this._innerKick * 0.014 - adsL * 0.06;
    g.position.y -= adsL * 0.03 + this._innerKick * 0.01;
    // C7 复核修复：开镜过渡中更早隐藏枪托（adsTarget=1 时阈值 0.12），避免前几帧枪托贴近相机糊屏
    if (model.stock) model.stock.visible = adsL < (adsTarget ? 0.12 : 0.55);
    // 手/挂点贴合：armsRig 挂点跟随当前枪的 grip/fore 局部位置（微调，保持握持贴合）
    if (model.grip && model.fore) {
      vm.armRrig.group.position.x = 0.01 + model.grip.position.x * 0.2;
      vm.armLrig.group.position.x = -0.02 + model.fore.position.x * 0.2;
    }

    // 换弹三段式：旧匣脱离下落 → 新匣从下方插入 → 拍实 → 左手回位（HUD 进度环联动）
    const mag = model.mag;
    if (mag && mag.userData.base) {
      const b = mag.userData.base;
      if (this.state === 'reload') {
        const w = this.weapon;
        const p = Math.min(1, 1 - this.timer / w.reload);
        let e, rot;
        if (p < 0.30) { e = smooth(p / 0.30); rot = e * 0.7; }                 // 旧匣脱离下落
        else if (p < 0.50) { e = 1; rot = 0.7; }                               // 悬空（取新匣）
        else if (p < 0.86) { e = 1 - smooth((p - 0.50) / 0.36); rot = 0.7 * e; } // 新匣从下方插入
        else { e = 0; rot = -0.05 * Math.sin((p - 0.86) / 0.14 * Math.PI); }   // 拍实
        mag.position.y = b.y - 0.11 * e;
        mag.rotation.x = b.rx + rot;
        // 进度事件节流（约每 5% 一次，避免每帧 new 事件对象）
        if (p - (this._lastReloadEmit || 0) > 0.05 || !this._lastReload) {
          this._lastReloadEmit = p; emit('cf:reload', { p, on: true });
        }
      } else {
        mag.position.y = b.y; mag.rotation.x = b.rx;
        if (this._lastReload) { this._lastReloadEmit = 0; emit('cf:reload', { p: 1, on: false }); }
      }
    }
    this._lastReload = (this.state === 'reload');

    // AWM 拉栓：后拉 - 停顿 - 复位 + 旋开（开火后 0.55s）
    if (model.bolt) {
      const bolt = model.bolt;
      let off = 0;
      if (this._boltT > 0) {
        const p = 1 - this._boltT / 0.55;
        if (p < 0.3) off = smooth(p / 0.3);
        else if (p < 0.5) off = 1;
        else off = 1 - smooth((p - 0.5) / 0.5);
      }
      bolt.position.z = bolt.userData.baseZ + off * 0.055;
      bolt.rotation.z = off * 0.55;
    }
  }

  /* 抛壳：预分配弹壳池（首次惰性创建，之后零分配），viewScene 内物理弹跳 */
  _spawnShell(vm, wid) {
    if (wid === 'knife' || wid === 'grenade') return;
    if (!this._shellPool) {
      this._shellPool = [];
      const geo = new THREE.CylinderGeometry(0.0035, 0.0035, 0.018, 6);
      const mat = new THREE.MeshStandardMaterial({ color: 0xc8a24a, metalness: 0.55, roughness: 0.4, envMap: vm.env, envMapIntensity: 0.6 });
      for (let i = 0; i < 8; i++) {
        const m = new THREE.Mesh(geo, mat); m.visible = false; vm.root.add(m);
        this._shellPool.push({ m, life: 0, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0 });
      }
    }
    const s = this._shellPool[this._shellI = (this._shellI + 1) % this._shellPool.length];
    const mz = vm.muzzles[wid];
    s.m.position.set((mz ? mz.position.x : 0) + 0.03, (mz ? mz.position.y : 0) + 0.02, (mz ? mz.position.z : 0) + 0.08);
    s.m.visible = true; s.life = 1.1;
    s.vx = 0.5 + Math.random() * 0.3; s.vy = 0.5 + Math.random() * 0.3; s.vz = 0.2;
    s.rx = Math.random() * 8; s.rz = Math.random() * 8;
  }
  _tickShells(dt) {
    if (!this._shellPool) return;
    for (const s of this._shellPool) {
      if (s.life <= 0) continue;
      s.life -= dt;
      s.vy -= 3.2 * dt;
      s.m.position.x += s.vx * dt; s.m.position.y += s.vy * dt; s.m.position.z += s.vz * dt;
      s.m.rotation.x += s.rx * dt; s.m.rotation.z += s.rz * dt;
      if (s.m.position.y < -0.34) { s.m.position.y = -0.34; s.vy = -s.vy * 0.35; s.vx *= 0.6; }
      if (s.life <= 0) s.m.visible = false;
    }
  }

  tryFire(dt, firing, heavy) {
    const w = this.weapon;
    const out = { fired: false, dry: false, wantThrow: false, melee: null };
    if (this.state !== 'idle' || this.fireCd > 0) return out;
    if (this.wid === 'grenade') {
      if (firing && this.ammo.grenade.count > 0) {
        this.state = 'throwing'; this.timer = 0.45;
        this.ammo.grenade.count--;
        out.wantThrow = true;
      }
      return out;
    }
    if (w.melee) {
      if (firing) { this.fireCd = 60 / w.rpm; out.melee = { dmg: heavy ? w.heavyDmg : w.dmg, range: w.range, heavy }; return out; }
      return out;
    }
    const canAuto = w.auto ? firing : (firing && !this._lastFireHeld);
    this._lastFireHeld = firing;
    if (!canAuto) return out;
    const a = this.ammo[this.wid];
    if (a.mag <= 0) { if (!this._lastDry) { out.dry = true; this._lastDry = true; } return out; }
    this._lastDry = false;
    a.mag--;
    this.fireCd = 60 / w.rpm;
    this.shotIndex++;
    out.fired = true;
    return out;
  }

  consumeRecoil(dt) {
    this.recoilPitch *= Math.max(0, 1 - dt * 7);
    this.recoilYaw *= Math.max(0, 1 - dt * 7);
    this.kickZ *= Math.max(0, 1 - dt * 9);
    this._tickShells(dt);
  }

  addRecoil(w, scoped, ads) {
    const opticMul = this._optic ? this._optic.recoilMul : 1;
    const mul = (ads && w.adsRecoilMul ? w.adsRecoilMul : (scoped ? 0.45 : 1)) * opticMul;
    this.recoilPitch += w.recoilV * mul;
    this.recoilYaw += (Math.random() - 0.5) * 2 * w.recoilH * mul;
    this.kickZ = w.kick;
  }

  spread(w, moving, crouch, scoped, ads) {
    if (w.melee || this.wid === 'grenade') return 0;
    let s = scoped && w.scopedSpread !== undefined ? w.scopedSpread : w.spread;
    if (ads && w.adsSpreadMul) s = w.spread * w.adsSpreadMul;
    s *= this._optic ? this._optic.spreadMul : 1;
    if (moving) s += w.moveSpread * (ads ? 0.75 : 1);
    if (crouch) s *= 0.75;
    return s;
  }
}
