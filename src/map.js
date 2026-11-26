/* 运输船地图：高质量程序化纹理 + 布局搭建，输出 solidMeshes(射线检测) 与 colliders(OBB)
 * v1.1：同材质盒子几何合并为单一 Mesh（draw call 大幅下降）；
 *       重复装饰件（栏杆立柱/系缆桩/集装箱角件等）使用 InstancedMesh；
 *       新增扶手栏杆、管道细节、舱门门框、照明灯具、天线雷达等装饰建模（不参与通行 → collide=false）。
 *       玩法布局与出生点完全不变（唯一例外：甲板护栏改为纯装饰，移动由隐形边界墙负责）。 */
import * as THREE from 'three';

function canvasTex(size, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 噪点斑驳（通用磨损效果）
function grime(g, s, n, alpha, size = 30) {
  g.globalAlpha = alpha; g.fillStyle = '#000';
  for (let i = 0; i < n; i++) {
    const x = Math.random() * s, y = Math.random() * s;
    g.fillRect(x, y, size * (0.3 + Math.random() * 0.7), size * (0.15 + Math.random() * 0.4));
  }
  g.globalAlpha = 1;
}

function deckTex() {
  return canvasTex(512, (g, s) => {
    // 基底：金属甲板
    const base = g.createLinearGradient(0, 0, 0, s);
    base.addColorStop(0, '#5d636b'); base.addColorStop(0.5, '#565c64'); base.addColorStop(1, '#51575f');
    g.fillStyle = base; g.fillRect(0, 0, s, s);
    // 分格钢板 + 焊缝
    g.strokeStyle = '#3a3f45'; g.lineWidth = 5;
    for (let i = 0; i <= s; i += 128) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i, s); g.stroke();
      g.beginPath(); g.moveTo(0, i); g.lineTo(s, i); g.stroke();
    }
    // 铆钉
    g.fillStyle = '#464b52';
    for (let x = 24; x < s; x += 128) for (let y = 24; y < s; y += 128) {
      g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
      g.fillStyle = '#6a7078'; g.beginPath(); g.arc(x - 1, y - 1, 2, 0, 7); g.fill(); g.fillStyle = '#464b52';
    }
    // 防滑花纹（菱形凸点）
    g.fillStyle = 'rgba(255,255,255,0.10)';
    for (let x = 0; x < s; x += 32) for (let y = 0; y < s; y += 32) {
      const ox = ((x / 32 + y / 32) % 2) * 16;
      g.beginPath();
      g.moveTo(x + ox + 8, y + 2); g.lineTo(x + ox + 14, y + 8);
      g.lineTo(x + ox + 8, y + 14); g.lineTo(x + ox + 2, y + 8);
      g.closePath(); g.fill();
    }
    // 磨损与油污分层（B4 去掉突兀的暗红斑点，改低饱和灰褐油污 + 大块磨损）
    g.fillStyle = 'rgba(60,58,52,0.16)';
    for (let i = 0; i < 12; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath(); g.ellipse(x, y, 18 + Math.random() * 30, 8 + Math.random() * 14, Math.random() * 3, 0, 7); g.fill();
    }
    g.fillStyle = 'rgba(30,32,34,0.10)';
    for (let i = 0; i < 6; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath(); g.ellipse(x, y, 30 + Math.random() * 40, 12 + Math.random() * 20, 0, 0, 7); g.fill();
    }
    grime(g, s, 26, 0.10, 36);
    // 划痕
    g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1.5;
    for (let i = 0; i < 14; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + 40 + Math.random() * 60, y + (Math.random() - 0.5) * 20); g.stroke();
    }
  }, 8, 30);
}

function containerTex(base, dark) {
  return canvasTex(512, (g, s) => {
    g.fillStyle = base; g.fillRect(0, 0, s, s);
    // 瓦楞波纹（带明暗立体感）
    for (let x = 0; x < s; x += 32) {
      const grad = g.createLinearGradient(x, 0, x + 32, 0);
      grad.addColorStop(0, dark); grad.addColorStop(0.35, base);
      grad.addColorStop(0.55, 'rgba(255,255,255,0.14)'); grad.addColorStop(1, dark);
      g.fillStyle = grad; g.fillRect(x, 0, 32, s);
    }
    // 上下边框梁
    g.fillStyle = dark; g.fillRect(0, 0, s, 26); g.fillRect(0, s - 26, s, 26);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 24, s, 5); g.fillRect(0, s - 29, s, 5);
    // 立柱铆钉
    g.fillStyle = 'rgba(0,0,0,0.4)';
    for (let x = 16; x < s; x += 32) for (let y of [10, s - 12]) { g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fill(); }
    // 喷涂编号
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.font = 'bold 44px monospace';
    g.save(); g.globalAlpha = 0.75;
    g.fillText('CF-2481', 48, 96);
    g.font = 'bold 22px monospace';
    g.fillText('MAX GROSS 30480KG', 48, 132);
    g.restore();
    // B4 边缘金属高光（上下框梁 + 四角立柱亮边）
    g.fillStyle = 'rgba(255,255,255,0.16)';
    g.fillRect(0, 24, s, 2); g.fillRect(0, s - 28, s, 2);
    g.fillRect(2, 26, 2, s - 54); g.fillRect(s - 4, 26, 2, s - 54);
    // B4 掉漆斑块（露出底金属），与锈迹流挂分层
    g.fillStyle = 'rgba(150,150,150,0.22)';
    for (let i = 0; i < 12; i++) {
      const x = Math.random() * s, y = 40 + Math.random() * (s - 80);
      g.beginPath(); g.ellipse(x, y, 3 + Math.random() * 9, 2 + Math.random() * 6, Math.random() * 3, 0, 7); g.fill();
    }
    // 底部脏污渐变
    const grimeGrad = g.createLinearGradient(0, s * 0.55, 0, s);
    grimeGrad.addColorStop(0, 'rgba(0,0,0,0)'); grimeGrad.addColorStop(1, 'rgba(30,20,10,0.4)');
    g.fillStyle = grimeGrad; g.fillRect(0, s * 0.55, s, s * 0.45);
    // 锈迹流挂
    g.fillStyle = 'rgba(90,50,30,0.30)';
    for (let i = 0; i < 9; i++) {
      const x = Math.random() * s, w = 4 + Math.random() * 10;
      g.fillRect(x, 30 + Math.random() * 60, w, 60 + Math.random() * 180);
    }
    // 划痕掉漆
    g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 2;
    for (let i = 0; i < 16; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + 30 + Math.random() * 50, y + (Math.random() - 0.5) * 24); g.stroke();
    }
    grime(g, s, 18, 0.08, 26);
  }, 1, 1);
}

function crateTex() {
  return canvasTex(256, (g, s) => {
    g.fillStyle = '#8a6a3c'; g.fillRect(0, 0, s, s);
    // 木板
    for (let y = 0; y < s; y += 64) {
      g.fillStyle = y % 128 === 0 ? '#93744a' : '#7d5f34';
      g.fillRect(0, y, s, 60);
      // 木纹
      g.strokeStyle = 'rgba(60,40,18,0.35)'; g.lineWidth = 1.5;
      for (let i = 0; i < 5; i++) {
        const wy = y + 8 + Math.random() * 46;
        g.beginPath(); g.moveTo(0, wy);
        g.bezierCurveTo(s * 0.3, wy + (Math.random() - 0.5) * 6, s * 0.6, wy + (Math.random() - 0.5) * 6, s, wy);
        g.stroke();
      }
      // 板缝
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y + 60, s, 4);
    }
    // 角部铁护角
    g.fillStyle = '#3d434b';
    g.fillRect(0, 0, 26, 26); g.fillRect(s - 26, 0, 26, 26);
    g.fillRect(0, s - 26, 26, 26); g.fillRect(s - 26, s - 26, 26, 26);
    g.fillStyle = '#555c66';
    for (const [x, y] of [[13, 13], [s - 13, 13], [13, s - 13], [s - 13, s - 13]]) {
      g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fill();
    }
    // B4 钉头高光（金属反光点）
    g.fillStyle = '#8a929c';
    for (const [x, y] of [[13, 13], [s - 13, 13], [13, s - 13], [s - 13, s - 13]]) {
      g.beginPath(); g.arc(x - 1, y - 1, 1.2, 0, 7); g.fill();
    }
    // 铁丝捆扎
    g.fillStyle = 'rgba(60,64,70,0.5)';
    g.fillRect(0, s * 0.3 - 4, s, 8); g.fillRect(0, s * 0.7 - 4, s, 8);
    grime(g, s, 14, 0.12, 20);
  });
}

function wallTex() {
  return canvasTex(256, (g, s) => {
    const base = g.createLinearGradient(0, 0, 0, s);
    base.addColorStop(0, '#83858a'); base.addColorStop(1, '#76787c');
    g.fillStyle = base; g.fillRect(0, 0, s, s);
    // 横向面板
    g.strokeStyle = '#66686c'; g.lineWidth = 4;
    for (let y = 0; y <= s; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); }
    // 铆钉线
    g.fillStyle = '#5c5e63';
    for (let y = 16; y < s; y += 64) for (let x = 12; x < s; x += 40) {
      g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fill();
    }
    // 通风格栅
    g.fillStyle = '#56585c';
    g.fillRect(s * 0.3, s * 0.42, s * 0.4, 26);
    g.fillStyle = '#4a4c50';
    for (let x = s * 0.3 + 3; x < s * 0.7; x += 8) g.fillRect(x, s * 0.42 + 2, 3, 22);
    // 污渍
    g.fillStyle = 'rgba(40,40,30,0.14)';
    for (let i = 0; i < 12; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath(); g.ellipse(x, y, 10 + Math.random() * 20, 6 + Math.random() * 14, Math.random(), 0, 7); g.fill();
    }
    grime(g, s, 16, 0.08, 24);
  }, 4, 1);
}

function hullTex() {
  return canvasTex(512, (g, s) => {
    // 红氧化物船壳
    const base = g.createLinearGradient(0, 0, 0, s);
    base.addColorStop(0, '#7d4034'); base.addColorStop(0.6, '#6e3529'); base.addColorStop(1, '#4c2a22');
    g.fillStyle = base; g.fillRect(0, 0, s, s);
    // 钢板接缝
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 4;
    for (let y = 0; y <= s; y += 170) { g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); }
    for (let x = 0; x <= s; x += 256) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, s); g.stroke(); }
    // 锈迹流挂（自上而下）
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * s, y = Math.random() * s * 0.6;
      const w = 3 + Math.random() * 12, h = 40 + Math.random() * 160;
      const rg = g.createLinearGradient(0, y, 0, y + h);
      rg.addColorStop(0, 'rgba(120,70,40,0.5)'); rg.addColorStop(1, 'rgba(120,70,40,0)');
      g.fillStyle = rg; g.fillRect(x, y, w, h);
    }
    // 吃水线附近藻类附着 + 水线亮带（B4 与海面波光衔接）
    g.fillStyle = 'rgba(40,60,50,0.35)';
    g.fillRect(0, s - 60, s, 60);
    g.fillStyle = 'rgba(180,210,225,0.18)';
    g.fillRect(0, s - 62, s, 3);
    grime(g, s, 20, 0.10, 30);
  }, 6, 1);
}

function seaTex() {
  return canvasTex(512, (g, s) => {
    const grad = g.createLinearGradient(0, 0, 0, s);
    grad.addColorStop(0, '#2e5a7a'); grad.addColorStop(1, '#1d3c55');
    g.fillStyle = grad; g.fillRect(0, 0, s, s);
    g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = 2;
    for (let i = 0; i < 40; i++) {
      g.beginPath();
      const y = Math.random() * s, x = Math.random() * s;
      g.moveTo(x, y); g.bezierCurveTo(x + 30, y + 4, x + 60, y - 4, x + 92, y);
      g.stroke();
    }
    // 浪尖泡沫
    g.fillStyle = 'rgba(255,255,255,0.10)';
    for (let i = 0; i < 22; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath(); g.ellipse(x, y, 14 + Math.random() * 20, 2 + Math.random() * 3, 0, 0, 7); g.fill();
    }
  }, 8, 8);
}

// 三套氛围预设（v1.3.0 · 第 4/6 章）：白天清透高对比 / 黄昏暖橙侧光长阴影 / 夜晚冷蓝月光+灯具发光
// 每套参数互不相同，applyTime 返回本套参数，便于测试断言"氛围权威且三档不同"。
export const ATMO_PRESETS = {
  day: {
    sky: ['#3f6ea8', '#5989c2', '#7fa9d4', '#a9c8e4', '#d3e0ea'],
    fog: 0x9db8d4, fogNear: 55, fogFar: 240,
    sun: 0xfff1d6, sunI: 1.85, sunPos: [30, 50, -20],
    hemi: 0xbfd6e8, ground: 0x4a4438, hemiI: 0.78,
    sea: 0x9fc0dc, lamp: 0xffe2a8, ambient: 0x404850, ambientI: 0.42,
    glow: null, cloud: 'rgba(255,255,255,0.16)',
  },
  dusk: {
    sky: ['#2b1f4e', '#5c3670', '#9a4f6a', '#d8814e', '#f0b070', '#e8c890'],
    fog: 0xc27a4a, fogNear: 45, fogFar: 210,
    sun: 0xffb066, sunI: 1.50, sunPos: [-40, 18, 30],
    hemi: 0xd8a68a, ground: 0x54382c, hemiI: 0.55,
    sea: 0xb98a6a, lamp: 0xffd8a0, ambient: 0x40302a, ambientI: 0.36,
    glow: [40, 380, 'rgba(255,230,180,0.95)'], cloud: 'rgba(255,190,150,0.18)',
  },
  night: {
    sky: ['#071226', '#0d2038', '#16294a', '#243a5e', '#314a6e'],
    fog: 0x243a5e, fogNear: 54, fogFar: 220,
    sun: 0x9fc4ff, sunI: 0.85, sunPos: [-25, 40, 25],
    hemi: 0x6f8dbf, ground: 0x1a2436, hemiI: 0.62,
    sea: 0x5d7fb0, lamp: 0xfff4d0, ambient: 0x2a3a58, ambientI: 0.45,
    glow: [44, 120, 'rgba(200,220,255,0.55)'], cloud: 'rgba(150,180,220,0.12)',
  },
};

// 渐变天穹：多段线性渐变 + 逐像素抖动噪声（打散 8bit 同心圆色带）+ 云层 + 多环太阳/月光晕。
// 不使用单一 createRadialGradient（那是旧版色带根因）。node stub 下 getImageData 不可用时安全跳过噪声。
function buildSky(mode) {
  const p = ATMO_PRESETS[mode] || ATMO_PRESETS.day;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 512);
  const stops = p.sky;
  for (let i = 0; i < stops.length; i++) grad.addColorStop(i / (stops.length - 1), stops[i]);
  g.fillStyle = grad; g.fillRect(0, 0, 128, 512);
  // 抖动噪声（dithering）：消除大面积渐变产生的同心圆/条带色带
  let img = null;
  try { img = g.getImageData(0, 0, 128, 512); } catch (e) { img = null; }
  if (img && img.data && img.data.length) {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * 8;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
    try { g.putImageData(img, 0, 0); } catch (e) { }
  }
  // 云层：多个横向椭圆条带（非单一径向）
  for (let i = 0; i < 14; i++) {
    const y = 40 + Math.random() * 320;
    const x = Math.random() * 128;
    g.fillStyle = p.cloud;
    g.beginPath(); g.ellipse(x, y, 24 + Math.random() * 34, 4 + Math.random() * 8, (Math.random() - 0.5) * 0.2, 0, 7); g.fill();
  }
  // 太阳/月亮：多环低透明度叠加 + 噪声，避免单一径向渐变的硬色带
  if (p.glow) {
    const [gx, gy, col] = p.glow;
    for (let r = 64; r > 4; r -= 6) {
      g.globalAlpha = 0.02 + (1 - r / 64) * 0.05;
      g.fillStyle = col;
      g.beginPath(); g.arc(gx, gy, r, 0, 7); g.fill();
    }
    g.globalAlpha = 1;
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(360, 24, 16),
    new THREE.MeshBasicMaterial({ map: t, side: THREE.BackSide, fog: false, depthWrite: false })
  );
  sky.renderOrder = -10;
  sky.name = '__cfSky';
  return sky;
}

export function buildMap(scene, quality, shadows = false) {
  const colliders = [];
  const solidMeshes = [];
  const deco = quality !== 'low'; // 低画质跳过小型装饰件

  const texDeck = deckTex(), texCrate = crateTex(), texWall = wallTex(), texHull = hullTex();
  const texCont = {
    red: containerTex('#a8382c', '#7e2a20'), blue: containerTex('#2f5f8f', '#224466'),
    green: containerTex('#3d7a4a', '#2c5a36'), orange: containerTex('#c07a28', '#8f5c1e'),
    gray: containerTex('#6a6f75', '#50545a'),
  };

  const matDeck = new THREE.MeshLambertMaterial({ map: texDeck });
  const matCrate = new THREE.MeshLambertMaterial({ map: texCrate });
  const matWall = new THREE.MeshLambertMaterial({ map: texWall });
  const matHull = new THREE.MeshLambertMaterial({ map: texHull });
  const matCont = {};
  for (const k in texCont) matCont[k] = new THREE.MeshLambertMaterial({ map: texCont[k] });
  const matInvis = new THREE.MeshBasicMaterial({ visible: false });
  // 装饰件材质（不参与贴图，直接纯色）
  const matDark = new THREE.MeshLambertMaterial({ color: 0x565c66 }); // B4 近黑装饰件提亮
  const matPipe = new THREE.MeshLambertMaterial({ color: 0x8a8f96 });
  const matLamp = new THREE.MeshBasicMaterial({ color: 0xffe2a8 });   // 灯具发光面
  const matLampRed = new THREE.MeshBasicMaterial({ color: 0xff5540 }); // 天线警示灯
  const matBuoy = new THREE.MeshLambertMaterial({ color: 0xd9682f });  // 救生圈

  // ---------- 几何合批：同材质的所有盒子合并为单个 Mesh ----------
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const uPos = unit.attributes.position.array;
  const uNrm = unit.attributes.normal.array;
  const uUv = unit.attributes.uv.array;
  const uIdx = unit.index.array;
  const batches = new Map(); // mat -> {pos, nrm, uv, idx, n}
  function pushBox(mat, x, y, z, w, h, d, yaw) {
    let b = batches.get(mat);
    if (!b) { b = { pos: [], nrm: [], uv: [], idx: [], n: 0 }; batches.set(mat, b); }
    const cs = Math.cos(yaw || 0), sn = Math.sin(yaw || 0);
    const base = b.n;
    for (let i = 0; i < uPos.length; i += 3) {
      const px = uPos[i] * w, py = uPos[i + 1] * h, pz = uPos[i + 2] * d;
      b.pos.push(x + px * cs + pz * sn, y + h / 2 + py, z - px * sn + pz * cs);
      const nx = uNrm[i], nz = uNrm[i + 2];
      b.nrm.push(nx * cs + nz * sn, uNrm[i + 1], -nx * sn + nz * cs);
    }
    for (let i = 0; i < uUv.length; i++) b.uv.push(uUv[i]);
    for (let i = 0; i < uIdx.length; i++) b.idx.push(uIdx[i] + base);
    b.n += uPos.length / 3;
  }

  // 弹道穿透材质标识（v1.3.0 批次 3 · D2）：与 ballistics.js BALLISTICS.PENETRATION 对齐。
  // 木板/薄铁皮/甲板衰减 40%（x0.6），集装箱/混凝土不可穿透（x0），装饰薄件按薄铁皮。
  const materialOf = (mat) => {
    if (mat === matCrate) return 'wood';
    if (mat === matDeck) return 'deck';
    if (mat === matHull) return 'thinSteel';
    if (mat === matWall) return 'concrete';
    if (mat === matInvis) return 'air';
    for (const k in matCont) if (mat === matCont[k]) return 'container';
    return 'thinSteel'; // 栏杆 / 管道 / 灯具等装饰薄件
  };

  // solid(x,y,z底面中心, w,h,d, material, yaw, collide)
  // collide=false 的装饰盒同样参与合批（可被子弹命中），但不生成 OBB 碰撞体
  function solid(x, y, z, w, h, d, mat, yaw = 0, collide = true) {
    if (collide) {
      colliders.push({ x, z, y0: y, y1: y + h, hw: w / 2, hd: d / 2, yaw, material: materialOf(mat) });
    }
    if (mat === matInvis) return; // 隐形边界墙不再生成网格（原本也不可见）
    pushBox(mat || matWall, x, y, z, w, h, d, yaw);
  }

  // InstancedMesh 装饰件助手：boxes: [x, yCenter, z, yaw?]
  function instBoxes(mat, list, w, h, d) {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(w, h, d), mat, list.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    list.forEach((it, i) => {
      q.setFromAxisAngle(up, it[3] || 0);
      p.set(it[0], it[1], it[2]);
      m4.compose(p, q, s);
      im.setMatrixAt(i, m4);
    });
    im.instanceMatrix.needsUpdate = true;
    if (shadows) { im.castShadow = true; im.receiveShadow = true; }
    scene.add(im);
    solidMeshes.push(im);
    return im;
  }
  // 竖直圆柱装饰件：list: [x, yCenter, z]
  function instCylY(mat, list, r, h) {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(new THREE.CylinderGeometry(r, r, h, 10), mat, list.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
    list.forEach((it, i) => {
      p.set(it[0], it[1], it[2]);
      m4.compose(p, q, s);
      im.setMatrixAt(i, m4);
    });
    im.instanceMatrix.needsUpdate = true;
    if (shadows) { im.castShadow = true; im.receiveShadow = true; }
    scene.add(im);
    solidMeshes.push(im);
    return im;
  }
  // 水平圆柱（沿 Z 轴的管道）
  function pipeZ(x, y, z, len, r, mat) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), mat || matPipe);
    m.rotation.x = Math.PI / 2;
    m.position.set(x, y, z);
    if (shadows) { m.castShadow = true; }
    scene.add(m);
    solidMeshes.push(m);
    return m;
  }

  // ---------- 海面 / 船体 ----------
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshBasicMaterial({ map: seaTex() }));
  sea.rotation.x = -Math.PI / 2; sea.position.y = -2.2;
  scene.add(sea);
  // 船体顶面必须低于甲板底面(-1)，否则与甲板共面导致 z-fighting（地板闪烁）
  solid(0, -2.5, 0, 23, 1.45, 83, matHull);                    // 船体侧舷（-2.5 ~ -1.05）
  solid(0, -2.5, 41.5, 23, 1.45, 3, matHull, 0, true);          // 船艉
  solid(0, -2.5, -41.5, 23, 1.45, 3, matHull, 0, true);         // 船艏

  // ---------- 甲板 ----------
  solid(0, -1, 0, 22, 1, 82, matDeck, 0, false);               // 地板(不再作为碰撞体，地面高度由 0 提供)
  colliders.push({ x: 0, z: 0, y0: -1, y1: 0, hw: 11, hd: 41, yaw: 0, material: 'deck' });

  // ---------- 护栏（改为纯装饰建模：踢脚板 + 立柱 + 双层扶手，collide=false）----------
  // 移动边界由 ±11.3 的隐形墙负责（原 0.4 实体护栏碰撞移除，子弹可穿过栏杆缝隙，更真实）
  for (const side of [-1, 1]) {
    solid(side * 10.8, 0, 0, 0.42, 0.22, 81.6, matHull, 0, false);          // 踢脚板
    solid(side * 10.8, 0.96, 0, 0.08, 0.09, 81.6, matDark, 0, false);       // 顶扶手
    solid(side * 10.8, 0.5, 0, 0.06, 0.06, 81.6, matDark, 0, false);        // 中横杆
  }
  // 边界隐形墙
  solid(-11.3, 0, 0, 0.5, 14, 82, matInvis);
  solid(11.3, 0, 0, 0.5, 14, 82, matInvis);
  solid(0, 0, 41.2, 23, 14, 0.5, matInvis);
  solid(0, 0, -41.2, 23, 14, 0.5, matInvis);

  // 栏杆立柱（InstancedMesh）
  if (deco) {
    const posts = [];
    for (let z = -40; z <= 40.01; z += 2.5) {
      posts.push([-10.8, 0.58, z], [10.8, 0.58, z]);
    }
    instBoxes(matDark, posts, 0.09, 0.92, 0.09);
    // 系缆桩
    const bollards = [];
    for (const z of [-38, -19, 0, 19, 38]) bollards.push([-9.9, 0.2, z], [9.9, 0.2, z]);
    instCylY(matDark, bollards, 0.15, 0.4);
  }

  // ---------- 船舱（两端出生点） ----------
  // pipeGapX: BL 舱管道豁口在左侧(-9.2..-7.1)，GR 舱在右侧(7.1..9.2)
  function cabin(zSign, gapX) {
    const zBack = 41 * zSign, zFront = 33 * zSign;
    // 背墙与侧墙
    solid(0, 0, zBack, 19, 3, 0.5, matWall);
    solid(-9.2, 0, zSign * 37, 0.5, 3, 8.5, matWall);
    solid(9.2, 0, zSign * 37, 0.5, 3, 8.5, matWall);
    // 前墙：门洞 x∈[-5,-2.5] 与 [2.5,5]，管道豁口在 gapX 侧
    solid(0, 0, zFront, 5, 3, 0.5, matWall);              // 中段
    solid(-6.05 * (gapX < 0 ? -1 : 1), 0, zFront, 2.1, 3, 0.5, matWall); // 豁口与门之间
    solid(gapX * 6.05, 0, zFront, 2.1, 3, 0.5, matWall);
    solid(gapX * 7.1, 0, zFront, 4.2, 3, 0.5, matWall);   // 角落段
    // 门洞横梁
    solid(-3.75, 2.4, zFront, 2.5, 0.6, 0.5, matWall);
    solid(3.75, 2.4, zFront, 2.5, 0.6, 0.5, matWall);
    // 天花板（避开门口上空，保证管道口通行高度）
    solid(0, 3, zSign * 37.5, 19, 0.35, 7, matWall, 0, false);
    // 舱内照明
    const lamp = new THREE.Mesh(boxGeoDeco, matLamp);
    lamp.scale.set(3, 0.08, 0.3); lamp.position.set(0, 2.85, zSign * 37);
    scene.add(lamp);
    // 舱内台阶（通往管道二楼，靠豁口侧墙，向船艏方向升高）
    for (let i = 0; i < 5; i++) {
      const h = (i + 1) * 0.48;
      const zc = zSign * (40.2 - i);
      solid(gapX * 7.9, 0, zc, 2.0, h, 1.0, matWall);
    }

    if (!deco) return;
    // ---- 装饰件（不参与通行，collide=false）----
    // 门框包边（左右柱 + 顶梁）
    for (const dx of [-5.07, -2.43, 2.43, 5.07]) {
      solid(dx, 0, zFront, 0.14, 2.45, 0.62, matDark, 0, false);
    }
    for (const dx of [-3.75, 3.75]) {
      solid(dx, 2.42, zFront, 2.6, 0.14, 0.62, matDark, 0, false);   // 门楣
      solid(dx, 2.62, zFront + zSign * 0.02, 0.6, 0.12, 0.16, matLamp, 0, false); // 门顶壁灯
    }
    // 舱门外侧走线管（沿前墙）
    pipeZ(gapX * 8.9, 2.72, zFront + zSign * 0.32, 5.4, 0.06, matPipe);
    // 侧墙通风格栅
    for (const dz of [-2.2, 2.2]) {
      solid(-9.47, 1.4, zSign * 37 + dz, 0.06, 0.4, 0.6, matDark, 0, false);
      solid(9.47, 1.4, zSign * 37 + dz, 0.06, 0.4, 0.6, matDark, 0, false);
    }
    // 舱顶天线（桅杆 + 横杆 + 警示灯）
    const ax = gapX * 4.5, az = zSign * 39.3;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 2.4, 8), matPipe);
    mast.position.set(ax, 3.35 + 1.2, az);
    if (shadows) mast.castShadow = true;
    scene.add(mast); solidMeshes.push(mast);
    solid(ax, 4.35, az, 1.1, 0.05, 0.05, matDark, 0, false);
    solid(ax, 5.0, az, 0.7, 0.05, 0.05, matDark, 0, false);
    solid(ax, 5.6, az, 0.12, 0.12, 0.12, matLampRed, 0, false);
  }
  const boxGeoDeco = new THREE.BoxGeometry(1, 1, 1);
  cabin(1, 1); cabin(-1, -1);

  // ---------- 管道二楼（两侧高台走廊，从己方船舱进入） ----------
  // 顶面 2.38 略低于台阶 2.4，避免共面 z-fighting
  solid(-8.15, 0, -23.15, 2.3, 2.38, 26.3, matCont.gray, 0, true);   // BL 侧管道台
  solid(8.15, 0, 23.15, 2.3, 2.38, 26.3, matCont.gray, 0, true);     // GR 侧管道台

  if (deco) {
    // 管道细节：每侧两根沿走廊的输运管 + 支架（点对称）
    const brackets = [];
    for (const [side, zc] of [[-1, -23.15], [1, 23.15]]) {
      pipeZ(side * 7.55, 2.82, zc, 25.4, 0.1, matPipe);
      pipeZ(side * 8.72, 3.08, zc, 25.4, 0.08, matPipe);
      for (let i = 0; i < 4; i++) {
        const bz = zc + (i - 1.5) * 6.5;
        brackets.push([side * 7.55, 2.6, bz], [side * 8.72, 2.68, bz]);
      }
      // 外沿安全栏杆（防止视觉上"无栏可扶"；内沿保持可跳下）
      const railPosts = [];
      for (let i = 0; i < 8; i++) railPosts.push([side * 9.26, 2.83, zc + (i - 3.5) * 3.3]);
      instBoxes(matDark, railPosts, 0.07, 0.9, 0.07);
      solid(side * 9.26, 3.22, zc, 0.06, 0.07, 25.6, matDark, 0, false);
      // 低碰撞护栏：顶面 3.38，站立可越过但行走被挡（对应视觉栏杆）
      colliders.push({ x: side * 9.26, z: zc, y0: 2.38, y1: 3.3, hw: 0.07, hd: 12.9, yaw: 0, material: 'thinSteel' });
    }
    instBoxes(matDark, brackets, 0.08, 0.5, 0.08);
  }

  // ---------- 中央 V 形集装箱 ----------
  const conts = [];
  const mkCont = (x, z, yaw, col, stack = 0) => {
    solid(x, 0, z, 2.44, 2.4, 6.2, matCont[col], yaw);
    if (stack) solid(x, 2.4, z, 2.44, 2.4, 6.2, matCont[stack], yaw);
    conts.push([x, z, yaw, stack]);
  };
  mkCont(-1.8, -3.2, THREE.MathUtils.degToRad(-25), 'red');     // V 左腿
  mkCont(1.8, 3.2, THREE.MathUtils.degToRad(25), 'blue');       // V 右腿
  mkCont(6.5, -7, Math.PI / 2, 'green');                        // 侧翼掩体
  mkCont(-6.5, 7, Math.PI / 2, 'orange');
  mkCont(5.8, 15, 0, 'gray', 'blue');                           // 双层箱
  mkCont(-5.8, -15, 0, 'green', 'orange');
  mkCont(3.2, 24, 0.35, 'red');
  mkCont(-3.2, -24, 0.35, 'blue');
  mkCont(6.8, -30, Math.PI / 2, 'green');
  mkCont(-6.8, 30, Math.PI / 2, 'orange');

  // 集装箱角件（8 个/箱，InstancedMesh，装饰）
  if (deco) {
    const castings = [];
    for (const [x, z, yaw, stack] of conts) {
      const cs = Math.cos(yaw), sn = Math.sin(yaw);
      const tops = stack ? [0.1, 2.3, 2.5, 4.7] : [0.1, 2.3];
      for (const ly of tops) {
        for (const [lx, lz] of [[-1.14, -3.02], [1.14, -3.02], [-1.14, 3.02], [1.14, 3.02]]) {
          castings.push([x + lx * cs + lz * sn, ly, z - lx * sn + lz * cs, yaw]);
        }
      }
    }
    instBoxes(matDark, castings, 0.17, 0.17, 0.17);
  }

  // ---------- 木箱群 ----------
  const mkCrate = (x, z, stack = 1) => {
    for (let i = 0; i < stack; i++) solid(x, i * 1.2, z, 1.2, 1.2, 1.2, matCrate, (i % 2 ? 0.2 : 0));
  };
  mkCrate(2.6, -6.2, 2); mkCrate(3.6, -5.0, 1);                 // 借木箱爬 V 箱
  mkCrate(-2.6, 6.2, 2); mkCrate(-3.6, 5.0, 1);
  mkCrate(7.8, -14, 1); mkCrate(-7.8, 14, 1);
  mkCrate(0, -18, 2); mkCrate(1.3, -17, 1);
  mkCrate(0, 18, 2); mkCrate(-1.3, 17, 1);
  mkCrate(-4.5, -28, 1); mkCrate(4.5, 28, 1);
  mkCrate(-1.5, -9.5, 1); mkCrate(1.5, 9.5, 1);
  mkCrate(9.0, -6, 1); mkCrate(-9.0, 6, 1);

  // ---------- 舱面小物（装饰）：舱盖板 + 救生圈 + 照明灯杆 + 雷达桅杆 ----------
  if (deco) {
    // 甲板舱盖板（微凸出地面 2cm，避免 z-fighting）
    solid(6.5, -0.03, -20, 3.2, 0.05, 4.2, matHull, 0, false);
    solid(-6.5, -0.03, 20, 3.2, 0.05, 4.2, matHull, 0, false);
    // 救生圈挂于两舱背墙外侧
    for (const zs of [-1, 1]) {
      const buoy = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.08, 8, 18), matBuoy);
      buoy.position.set(zs * 3.2, 1.7, zs * 41.28);
      if (shadows) buoy.castShadow = true;
      scene.add(buoy);
    }
    // 照明灯杆（4 根：灯罩 + 发光灯头）
    const lampHeads = [], lampHoods = [];
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = sx * 9.7, z = sz * 21;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.4, 8), matPipe);
      pole.position.set(x, 1.7, z);
      if (shadows) pole.castShadow = true;
      scene.add(pole); solidMeshes.push(pole);
      lampHeads.push([x, 3.42, z]);
      lampHoods.push([x, 3.56, z]);
    }
    instBoxes(matLamp, lampHeads, 0.55, 0.16, 0.35);
    instBoxes(matDark, lampHoods, 0.62, 0.06, 0.42);
    // 船艏/船艉雷达桅杆（B4：天线杆落地 + 底座连接件，横杆/天线箱不再悬浮）
    for (const zs of [-1, 1]) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 3.6, 8), matPipe);
      mast.position.set(0, 1.8, zs * 40.6); // 底 y=0 落在甲板，顶 y=3.6 覆盖横杆与天线箱
      if (shadows) mast.castShadow = true;
      scene.add(mast); solidMeshes.push(mast);
      solid(0, 0, zs * 40.6, 0.5, 0.24, 0.5, matDark, 0, false);      // 桅杆基座（连接件）
      solid(0, 3.1, zs * 40.6, 1.5, 0.06, 0.06, matDark, 0, false);   // 俄桅横杆
      solid(0, 3.35, zs * 40.6, 0.8, 0.1, 0.12, matDark, 0, false);   // 雷达天线箱
    }
  }

  // ---------- 合批几何落盘：每个材质一个 Mesh ----------
  for (const [mat, b] of batches) {
    if (!b.n) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    g.setIndex(b.idx);
    const mesh = new THREE.Mesh(g, mat);
    if (shadows) { mesh.castShadow = true; mesh.receiveShadow = true; }
    scene.add(mesh);
    solidMeshes.push(mesh);
  }
  unit.dispose();

  // ---------- 灯光 ----------
  const hemi = new THREE.HemisphereLight(0xbfd6e8, 0x4a4438, 0.7);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1d6, 1.8);
  sun.position.set(30, 50, -20);
  if (shadows) {
    sun.castShadow = true;
    sun.shadow.mapSize.set(quality === 'high' ? 2048 : 1024, quality === 'high' ? 2048 : 1024);
    sun.shadow.camera.left = -48; sun.shadow.camera.right = 48;
    sun.shadow.camera.top = 48; sun.shadow.camera.bottom = -48;
    sun.shadow.camera.near = 5; sun.shadow.camera.far = 160;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
  }
  scene.add(sun);
  const ambient = new THREE.AmbientLight(0x404850, 0.42);
  scene.add(ambient);

  // 返回灯具发光材质 / 环境光 / 海面，供 applyTime 三套氛围调色（房主对局内切换时重刷）
  return { colliders, solidMeshes, sea, hemi, sun, ambient, lampMat: matLamp, matDark };
}

export const SPAWN_Y = 1.0;

// 氛围服务端权威化（v1.3.0 · 第 4 章）：由 welcome.atmo 决定，对局内锁定不可改；
// 房主 setAtmo 全服广播后客户端再次调用本函数重刷（因此必须幂等：先移除旧天穹，避免叠加多个天空球）。
// 三套参数互不相同；返回本套 preset，便于测试断言。
export function applyTime(scene, mode, lights) {
  const key = ATMO_PRESETS[mode] ? mode : 'day';
  const p = ATMO_PRESETS[key];
  if (scene) {
    if (scene.__cfSky && scene.remove) { try { scene.remove(scene.__cfSky); } catch (e) { } }
    const sky = buildSky(key);
    if (scene.add) scene.add(sky);
    scene.__cfSky = sky;
    scene.fog = new THREE.Fog(p.fog, p.fogNear, p.fogFar);
  }
  if (lights) {
    const { sun, hemi, sea, lampMat, ambient } = lights;
    if (sun) {
      sun.color.set(p.sun); sun.intensity = p.sunI;
      sun.position.set(p.sunPos[0], p.sunPos[1], p.sunPos[2]);
    }
    if (hemi) { hemi.color.set(p.hemi); hemi.groundColor.set(p.ground); hemi.intensity = p.hemiI; }
    if (ambient) { ambient.color.set(p.ambient); ambient.intensity = p.ambientI; }
    if (sea && sea.material && sea.material.color) sea.material.color.set(p.sea);
    if (lampMat && lampMat.color) lampMat.color.set(p.lamp); // 夜晚灯具发光提亮
  }
  return p;
}
