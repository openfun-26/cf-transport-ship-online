# 真 ADS 子相机 Viewport 方案（WebGL GLSL + JS 参考方案文档）

> 文档性质：参考方案（reference only）。本文所有代码块均为**待评审的参考片段**，尚未集成、尚未落产品代码。
> 适用范围：运输船 Online v1.3.3 线上版本；Three.js 0.187.0；esbuild 0.28.2；单文件 IIFE 构建。
> 命名说明：文件名沿用 `v134`，对应源码中已存在的 v1.3.4 遗留基础设施（`setAdsViewportActive`、`_vmRT`、三拆分镜组）。本文件不改动 `VERSION.md`，产品版本仍为 1.3.3。
> 变更边界：本轮仅新增本文档。不修改 `src/*`、`server.js`、`index.template.html`、`dist/`、`VERSION.md`、`package.json`、任何既有测试或其它成员文件。

---

## 0. 事实基线（与现有代码逐条对齐）

写方案前已核对源码，以下事实是本文所有设计的约束前提：

| 事实 | 位置 | 本文如何使用 |
|---|---|---|
| `OPTICS` 表：`iron/reddot/holo` mag=1、`acog` mag=3.5、`sniper` mag=8；`vignette` 分别 0.10 / 0.22 / 0.26 / 0.40 / 0.55 | `src/weapons.js:53-59` | 倍率来源；暗角强度直接沿用现有 `vignette` 值，保持单一真值来源 |
| `setAdsViewportActive(on)` / `isAdsViewportActive()`，默认 `false`，3D 分划层默认恒隐藏 | `src/weapons.js:70-75` | 作为整条管线的显式开关，初始化成功才置 `true` |
| `adsFov(baseFov, mag) = baseFov / mag` 契约 | `src/weapons.js:76-80` | ADS 相机 FOV 直接调用，不重复实现 |
| `adsEase(p)` 分段 easing：0 至 0.55 easeOutCubic / 0.55 至 0.85 smoothstep / 0.85 至 1 easeOutBack 微 overshoot | `src/weapons.js:81-89` | 抬枪到贴腮到镜片就位的唯一缓动函数 |
| 离屏 `_vmRT`（WebGLRenderTarget，LinearFilter / RGBA / depthBuffer）+ `_vmQuadScene` + `_vmQuadCam`（Ortho -1,1,1,-1） | `src/game.js:238-261` | 复用其正交相机与合成思路；新方案的世界 RT 另起 `_adsRT`，不覆盖 `_vmRT` |
| 主相机 `PerspectiveCamera(fov or 75, aspect, 0.08, 400)`；`viewCam` `PerspectiveCamera(58, aspect, 0.01, 3)` | `src/game.js:222-224` | ADS 相机渲染**世界**，必须用主相机的 0.08/400；0.01/3 只属于枪模场景 |
| `_vmScale`：拟真档 0.7、流畅档 0.5；`w = innerWidth * basePR * _vmScale` | `src/game.js:113, 241-242, 298` | ADS RT 分辨率沿用同一公式 |
| 黑圆盘根因：0.12m 平面距相机 0.09m，张角约 67 度；`opticRig` 曾脱离枪身 | `src/weapons.js:589-594`；`VERSION.md` v1.3.1 | 镜片效果一律放屏幕空间 shader；`legacyVig` / `legacyChroma` 恒隐藏；`opticRig` 固定挂枪 |
| 镜组三拆分 `frame` / `lens` / `reticle`，均有 `userData.part` 标记；`addPart()` 默认 `visible=false` | `src/weapons.js:511-599` | 热替换按 `part` 精确摘除，不误伤分划 |
| `window.__CF_LOAD_CC0_GLB__({slot or weapon or optic, url})` 已存在，返回 `Promise<boolean>`，失败静默 `false` | `src/weapons.js:671-703` | 直接沿用该 API，不另造同名接口 |
| 实际 GLB 方案为手写极简 glTF 2.0 解析器，而非 `GLTFLoader` | `src/weapons.js:602-666` | 本文同时给出动态 import 设计思路与真实落地差异，见第 5 节 |

---

## 1. 方案总览

### 1.1 原理

当前线上镜内视觉由屏幕空间 DOM SVG overlay 完成（`ui.js` + `index.template.html`）。它便宜、稳定，但有三个天花板：

1. **没有真缩放**：只是把 HUD 圆圈画大，FOV 不变，远处目标像素数不变。
2. **没有视差**：头部摆动时镜内画面与枪身不同步，缺少贴腮的物理感。
3. **没有真实镜片光学**：反光带、径向色散、桶形畸变只能靠 CSS 渐变近似。

真 ADS 子相机方案把「放大」交给第二台 PerspectiveCamera，把「镜片」交给一个全屏 shader quad：

- 开镜时，用 `adsCam`（FOV = `baseFov / mag`）渲染**主场景**到 `_adsRT`；
- 用一个覆盖全屏的 quad，以 `ShaderMaterial` 采样 `_adsRT`，在 fragment 中一次性完成畸变、暗角、高光、色散；
- 主场景的正常渲染在 ADS 激活时被这张 quad 取代（未激活时完全走原路径，零回归）；
- 枪模仍走现有 `viewScene` / `viewCam` 路径合成在最上层；狙击镜开镜由现有 `vm.root.visible = !ws.scoped` 隐藏枪模。

### 1.2 流程（ASCII）

```text
              [ 每帧 render() ]
                      |
        +-------------+-------------+
        |                           |
   ADS 未激活                   ADS 激活（ads || scoped）
        |                           |
  render(scene, camera)      1) setRenderTarget(_adsRT)
  render(viewScene,viewCam)       render(scene, adsCam)      <- 世界，窄 FOV，真放大
  直接输出屏幕                 2) setRenderTarget(null)
                                render(adsQuadScene, adsQuadCam)
                                      -> ShaderMaterial 采样 _adsRT
                                      -> 畸变 / 暗角 / 高光 / 色散
                               3) 现有 _vmRT / viewScene 路径合成枪模在顶层
                                      -> 1x 镜可见实体分划
                                      -> 8x 镜由 vm.root.visible=false 隐去
```

### 1.3 为什么优于 DOM SVG

| 维度 | DOM SVG overlay | 真 ADS 子相机 Viewport |
|---|---|---|
| 缩放 | 视觉模拟，FOV 不变 | `fov = baseFov / mag`，远端目标真实获得 3.5x / 8x 像素 |
| 视差 | 与角色头部位移无关 | `adsCam` 跟随主相机姿态，叠加与倍率成比例的微偏移 |
| 镜片反光 | CSS 线性渐变，静止贴图 | `uHighlight` 斜向高光带，可随时间轻微流动 |
| 色散与畸变 | 基本做不到 | `uChroma` 三通道径向偏移、`uDistort` 径向畸变，按镜种分级 |
| 倍率切换 | 只换 DOM 样式 | 同一管线换 uniform + FOV，1x 到 8x 连续可插值 |
| 回归面 | 无 | 全部集中在「ADS 激活分支」，未激活分支字节级不变 |

代价：多一次全屏世界渲染与一次全屏合成。第 6 节给出分辨率与降级策略。

---

## 2. GLSL Vertex Shader（viewport quad）

全屏 quad 使用 `PlaneGeometry(2, 2)`，顶点坐标已是裁剪空间 `[-1, 1]`，因此直接透传，不依赖相机矩阵（与现有 `_vmQuadCam` 的正交相机兼容）。`uScale` / `uOffset` 预留给未来的内嵌镜窗，常规 ADS 保持 `(1,1)` / `(0,0)`。

```glsl
// ads_viewport.vert -- Three.js ShaderMaterial 默认 GLSL ES 1.00，勿加 #version
precision highp float;

varying vec2 vUv;

// 视口在裁剪空间中的占比与中心偏移；常规 ADS = (1,1) / (0,0)
uniform vec2 uScale;
uniform vec2 uOffset;

void main() {
  // PlaneGeometry(2,2): position.xy in [-1,1], uv in [0,1]
  vUv = uv;
  vec2 clip = position.xy * uScale + uOffset;
  gl_Position = vec4(clip, 0.0, 1.0);
}
```

说明：因为直接写 `gl_Position`，`projectionMatrix` / `modelViewMatrix` 未使用，quad 不受任何相机变换影响。这是标准全屏合成写法，也意味着可以复用 `src/game.js:248` 已有的 `_vmQuadCam` 而不用新建相机。

---

## 3. GLSL Fragment Shader

### 3.1 Uniform 契约

| uniform | 类型 | 含义 | 取值方向 |
|---|---|---|---|
| `uScene` | sampler2D | `_adsRT.texture`，窄 FOV 世界图像 | 由 JS 绑定 |
| `uDistort` | float | 径向畸变强度。**正值偏桶形**（边缘内容向外鼓），负值偏枕形 | 0 至约 0.45 |
| `uVignette` | float | 边缘暗角强度，直接沿用 `OPTICS[].vignette` | 0.10 至 0.55 |
| `uHighlight` | float | 镜面高光带强度 | 0 至 0.35 |
| `uChroma` | float | RGB 三通道径向 UV 偏移幅度（uv 单位） | 0 至约 0.0035 |
| `uAperture` | float | 圆形镜窗半径系数；0 表示无镜窗，1 表示半径触及短边 | 0 / 0.62 / 0.92 |
| `uAspect` | float | 视口宽高比，用于把暗角与镜窗校正为正圆 | `innerWidth / innerHeight` |
| `uTint` | vec3 | 镜片玻璃染色 | 靠近白色的轻微色调 |
| `uTime` | float | 高光带缓慢流动用 | 秒 |

畸变符号约定：实现为 `uv' = 0.5 + (uv - 0.5) * (1 + k * r2)`。本文把 `k > 0` 标为「桶形倾向」。若实机观感与预期相反，把 `uDistort` 取负即可，其余 uniform 不变。这是参数符号问题，不是结构问题。

### 3.2 完整代码

```glsl
// ads_viewport.frag -- Three.js ShaderMaterial 默认 GLSL ES 1.00
precision highp float;

varying vec2 vUv;

uniform sampler2D uScene;   // _adsRT.texture
uniform float uDistort;     // 径向畸变，正=桶形倾向，负=枕形倾向
uniform float uVignette;    // 边缘暗角，取自 OPTICS[].vignette
uniform float uHighlight;   // 镜面高光带
uniform float uChroma;      // RGB 三通道 UV 偏移（uv 单位）
uniform float uAperture;    // 圆形镜窗，0=关闭
uniform float uAspect;      // 宽高比，保证圆形不椭圆
uniform vec3  uTint;        // 玻璃染色
uniform float uTime;        // 秒，高光带缓慢流动

// 径向畸变：k>0 边缘采样外移，形成桶形倾向；k<0 相反。
// 用 uv 空间（非 aspect 校正空间）计算，保证纹理坐标各向对称。
vec2 distortUv(vec2 uv, float k) {
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);
  vec2 d = 0.5 + c * (1.0 + k * r2);
  return clamp(d, 0.0, 1.0); // 防越界采样，配合 RT 的 ClampToEdgeWrapping
}

void main() {
  // --- 1) 畸变后的采样坐标 ---
  vec2 duv = distortUv(vUv, uDistort);

  // --- 2) chromatic aberration：RGB 三通道沿径向反向偏移 ---
  // 方向取 uv 空间径向；边缘偏移按 r 放大，中心几乎无色散。
  vec2 cuv = vUv - 0.5;
  float rUv = length(cuv);
  vec2 dir = cuv / max(rUv, 1e-4);
  vec2 off = dir * uChroma * (0.35 + rUv * 1.35);

  vec3 col;
  col.r = texture2D(uScene, clamp(duv + off, 0.0, 1.0)).r;
  col.g = texture2D(uScene, duv).g;
  col.b = texture2D(uScene, clamp(duv - off, 0.0, 1.0)).b;

  // --- 3) 玻璃染色 ---
  col *= uTint;

  // --- 4) 圆形镜窗 + 边缘暗角（aspect 校正，保证正圆） ---
  vec2 c = vUv - 0.5;
  c.x *= uAspect;
  float r = length(c); // 短边方向边界为 0.5；宽屏水平方向可达 0.5*aspect

  float scopeMask = 1.0;
  if (uAperture > 0.0) {
    float rad = uAperture * 0.5;
    // 约 0.006 的软边（uv 单位），避免锯齿硬切
    scopeMask = 1.0 - smoothstep(rad - 0.006, rad + 0.006, r);
  }

  // 暗角从 r=0.18 起渐入，到 r=0.5 达峰值；强度即 OPTICS[].vignette
  float vig = 1.0 - uVignette * smoothstep(0.18, 0.5, r);

  // --- 5) 镜面高光带：斜向软带，随时间轻微流动，避免静态贴纸感 ---
  float band = vUv.x * 0.75 + vUv.y * 0.35;
  float center = 0.42 + 0.02 * sin(uTime * 0.6);
  float streak = exp(-pow((band - center) / 0.07, 2.0));
  streak *= 1.0 - smoothstep(0.06, 0.5, r); // 只在镜片中部明显
  col += vec3(0.90, 0.95, 1.00) * (uHighlight * streak * 0.22);

  // 镜窗外按标准狙击镜表现压黑。若未来要半透明镜窗，
  // 把 alpha 改为 scopeMask 并开启 material.transparent 即可。
  gl_FragColor = vec4(col * vig * scopeMask, 1.0);
}
```

### 3.3 按 optic 类型分级的参数表

`vignette` 一列严格取自 `src/weapons.js:53-59`，其余参数按「sniper/acog 强、holo/reddot 弱、iron 无镜片」分级。

| optic | mag | uDistort | uVignette（沿用） | uHighlight | uChroma | uAperture | uTint | 表现意图 |
|---|---|---|---|---|---|---|---|---|
| iron | 1 | 0.00 | 0.10 | 0.00 | 0.0000 | 0.00 | 纯白 | 无镜片，仅 FOV 对齐；不施任何光学效果 |
| reddot | 1 | 0.08 | 0.22 | 0.15 | 0.0008 | 0.00 | 微暖 | 1x 弱镜，轻微边缘色散与反光 |
| holo | 1 | 0.10 | 0.26 | 0.20 | 0.0010 | 0.00 | 微暖偏红 | 全息窗口，比红点略强的镜面感 |
| acog | 3.5 | 0.28 | 0.40 | 0.30 | 0.0022 | 0.62 | 微绿 | 3.5x 战术镜，明显畸变与圆形镜窗 |
| sniper | 8 | 0.42 | 0.55 | 0.35 | 0.0035 | 0.92 | 冷白 | 8x 全量：最强畸变、色散、全圆黑圈挖洞 |

说明：iron 的 `uDistort=0` 且 `uHighlight=0` 是刻意的，机瞄不该出现玻璃感；`uVignette=0.10` 只保留一点点视野收束。表中数值是设计起点，实机应结合 24 寸与手机横屏各看一轮再微调。

---

## 4. JS 集成参考（Three.js，不落产品代码）

以下片段按职责拆分，均为参考实现。导入路径与函数名对齐现有模块，便于评审时逐行对照。

### 4.1 ADS 相机初始化

```js
// 参考片段：不落产品代码
import * as THREE from 'three';
import { adsFov, adsEase, OPTICS } from './weapons.js';

// 与 src/game.js:222 的 this.camera 保持一致：baseFov 来自 this.settings.fov || 75
const BASE_FOV = this.settings.fov || 75;

// 关键：adsCam 渲染的是「世界」，必须沿用主相机 near/far = 0.08 / 400。
// 切勿复用 viewCam 的 0.01 / 3 -- 那是枪模专用，用它渲染世界会在近处裁出黑面。
const adsCam = new THREE.PerspectiveCamera(
  adsFov(BASE_FOV, 1),               // 初始 1x，开镜时按 mag 重算
  innerWidth / innerHeight,
  0.08,
  400
);
adsCam.rotation.order = 'YXZ';       // 与主相机一致，sway 叠加才不会翻滚
```

### 4.2 RenderTarget（世界放大器）

```js
// 参考片段：分辨率公式沿用 src/game.js:241-242
function makeAdsTarget() {
  const w = Math.max(2, Math.floor(innerWidth  * this.basePR * this._vmScale));
  const h = Math.max(2, Math.floor(innerHeight * this.basePR * this._vmScale));
  const rt = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  // 防畸变采样越界出现黑边
  rt.texture.wrapS = THREE.ClampToEdgeWrapping;
  rt.texture.wrapT = THREE.ClampToEdgeWrapping;
  // 与 renderer.outputColorSpace 对齐；quad 材质 toneMapped:false 避免 ACES 二次映射
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  return rt;
}

// resize 时：adsRT.setSize(w, h)，uAspect.value = innerWidth / innerHeight
// 与现有 _resizeVmTarget 同一个 resize 监听器里处理，不新增监听器。
```

### 4.3 ShaderMaterial viewport quad

```js
// 参考片段：quad 用 PlaneGeometry(2,2)，正交相机可直接复用 this._vmQuadCam
const adsMaterial = new THREE.ShaderMaterial({
  vertexShader: ADS_VERT,            // 第 2 节字符串
  fragmentShader: ADS_FRAG,          // 第 3.2 节字符串
  uniforms: {
    uScene:     { value: adsRT.texture },
    uDistort:   { value: 0 },
    uVignette:  { value: 0 },
    uHighlight: { value: 0 },
    uChroma:    { value: 0 },
    uAperture:  { value: 0 },
    uAspect:    { value: innerWidth / innerHeight },
    uTint:      { value: new THREE.Color(1, 1, 1) },
    uTime:      { value: 0 },
    uScale:     { value: new THREE.Vector2(1, 1) },
    uOffset:    { value: new THREE.Vector2(0, 0) },
  },
  depthTest: false,
  depthWrite: false,
  transparent: false,
  toneMapped: false,                 // 与现有 _vmQuad 的 MeshBasicMaterial 一致
});

const adsQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), adsMaterial);
const adsQuadScene = new THREE.Scene();
adsQuadScene.add(adsQuad);
// adsQuadCam 可直接用 this._vmQuadCam（OrthographicCamera(-1,1,1,-1,0,1)）。
```

### 4.4 平滑抬枪开镜动画（分段 easing）

复用 `weapons.js` 的 `adsEase`，保证「枪模姿态路径」与「ADS 视口路径」两条开镜手感一致。线性计时器推进 `adsT`，再交给 `adsEase` 产生抬枪、贴腮、镜片就位三段感，末段自带微 overshoot。

```js
// 参考片段：adsT 由 0 线性推进到 1，时长取 OPTICS[id].adsTime
let adsT = 0;

function updateAdsViewport(dt, now, adsActive, opticId) {
  const cfg = OPTICS[opticId] || OPTICS.reddot;

  // 线性计时；关闭时按同样时长回退，保证退出镜不突兀
  const target = adsActive ? 1 : 0;
  adsT += (target - adsT) * Math.min(1, dt / Math.max(0.06, cfg.adsTime));
  if (Math.abs(target - adsT) < 1e-4) adsT = target;

  // 分段 easing：0 至 0.55 easeOutCubic / 0.55 至 0.85 smoothstep / 0.85 至 1 easeOutBack
  const e = adsEase(adsT);           // 末段会短暂超过 1，正是「镜片就位」的过冲手感

  // FOV 随倍率平滑收窄；1x 恒为 baseFov，8x 收到 baseFov/8
  const instantMag = 1 + (cfg.mag - 1) * e;
  adsCam.fov = adsFov(BASE_FOV, instantMag);
  adsCam.updateProjectionMatrix();

  // 镜片效果只在最后一段介入（e > 0.85），抬枪途中不出现贴脸镜片
  const lens = THREE.MathUtils.smoothstep(e, 0.85, 1.0);
  const p = OPTIC_SHADER[opticId] || OPTIC_SHADER.reddot;
  const u = adsMaterial.uniforms;
  u.uDistort.value   = p.distort   * lens;
  u.uVignette.value  = p.vignette  * lens;
  u.uHighlight.value = p.highlight * lens;
  u.uChroma.value    = p.chroma    * lens;
  u.uAperture.value  = p.aperture  * lens;  // 圆形镜窗随贴腮逐步收缩到位
  u.uTime.value      = now;
  return { e, lens };
}
```

注意：`adsEase` 末段过冲会让 `instantMag` 短暂超过目标倍率（约 1.5%），表现为镜片「轻轻扣上」的阻尼感。若不想要过冲，把 `instantMag` 用 `Math.min(instantMag, cfg.mag)` 钳住即可，缓动函数本身不改。

### 4.5 ADS 相机随头部 sway 的视差偏移

完全复用现有 sway 数据源（`src/game.js:1685`），只给 ADS 相机增加与倍率成比例的微角度偏移。幅度必须克制，高倍镜下过大会直接晕到不可玩。

```js
// 参考片段：sway 与 painSway 均来自现有 game.js:1684-1685
const speed = Math.hypot(this.body.vx, this.body.vz);
const painSway = isPainActive(this.health) ? 2 : 1;
const sway = (this.body.grounded && speed > 1)
  ? Math.sin(now / 90) * 0.006 * Math.min(1, speed / 4) * painSway
  : 0;

// 相机姿态先严格跟随主相机，再叠加微偏移
adsCam.position.copy(this.camera.position);
adsCam.quaternion.copy(this.camera.quaternion);

// 视差系数：1x 约 0.15，8x 约 1.0；乘 lens 包络，未贴腮时无偏移
const par = lens * (0.15 + 0.85 * Math.min(1, (cfg.mag - 1) / 7));
adsCam.rotation.y += sway * par;                         // 水平摆动
adsCam.rotation.x += Math.sin(now / 520) * 0.0008 * par; // 呼吸起伏

// 角度上限保护：总偏移控制在 0.5 度以内
const LIMIT = 0.5 * Math.PI / 180;
adsCam.rotation.x = THREE.MathUtils.clamp(adsCam.rotation.x, -LIMIT, LIMIT);
adsCam.rotation.y = THREE.MathUtils.clamp(adsCam.rotation.y, -LIMIT, LIMIT);
adsCam.updateMatrixWorld();
```

说明：`rotation.order = 'YXZ'` 在 4.1 已设；修改 `rotation.x/y` 会同步更新 quaternion，与 `quaternion.copy` 不冲突。这里只动 ADS 相机，主相机、枪模姿态与服务器命中判定完全不受影响。

### 4.6 按 optic 类型设置 uniforms 的映射表

```js
// 参考片段：唯一真值来源表。vignette 与 src/weapons.js:53-59 逐值一致。
const OPTIC_SHADER = {
  iron:   { distort: 0.00, vignette: 0.10, highlight: 0.00, chroma: 0.0000, aperture: 0.00, tint: 0xffffff },
  reddot: { distort: 0.08, vignette: 0.22, highlight: 0.15, chroma: 0.0008, aperture: 0.00, tint: 0xfff4e6 },
  holo:   { distort: 0.10, vignette: 0.26, highlight: 0.20, chroma: 0.0010, aperture: 0.00, tint: 0xffe9dd },
  acog:   { distort: 0.28, vignette: 0.40, highlight: 0.30, chroma: 0.0022, aperture: 0.62, tint: 0xe8ffe6 },
  sniper: { distort: 0.42, vignette: 0.55, highlight: 0.35, chroma: 0.0035, aperture: 0.92, tint: 0xf2f7ff },
};

function refreshOpticUniforms(opticId, lens) {
  const p = OPTIC_SHADER[opticId] || OPTIC_SHADER.reddot;
  const u = adsMaterial.uniforms;
  u.uVignette.value  = p.vignette  * lens;
  u.uHighlight.value = p.highlight * lens;
  u.uChroma.value    = p.chroma    * lens;
  u.uAperture.value  = p.aperture  * lens;
  u.uDistort.value   = p.distort   * lens;
  u.uTint.value.setHex(p.tint);
  adsCam.fov = adsFov(BASE_FOV, OPTICS[opticId] ? OPTICS[opticId].mag : 1);
  adsCam.updateProjectionMatrix();
}
```

`cf:ads` 事件（`src/weapons.js:1057` 发出 `{ on, optic, mag }`）是本表的天然驱动源：事件到达时调 `refreshOpticUniforms(optic, lens)`，无需引入新的状态通道。

### 4.7 与 `setAdsViewportActive()` 的衔接

这是零回归的关键接缝，务必按以下顺序执行：

1. 模块加载时 `isAdsViewportActive()` 为 `false`，3D 分划层、`legacyVig`、`legacyChroma` 全部隐藏。线上与既有测试看到的仍是 v1.3.1 行为。
2. 在 `try/catch` 内初始化 `adsRT`、`adsMaterial`、`adsQuadScene`。任意一步抛错则 `adsRT = null`，**保持 `false`**，回退到现有 DOM overlay 与 `game.js:1506-1508` 的直渲路径。
3. 全部初始化成功后，才调用一次 `setAdsViewportActive(true)`。这是「视口管线已就绪」的显式信号。
4. 该信号可用于：1x 镜允许显示 `parts.reticle` 实体分划；`game.js` 的 ADS 分支据此选择新合成路径。写入要幂等，状态未变不写 DOM、不重建资源。
5. `dispose()` 时先 `setAdsViewportActive(false)`，再 `adsRT.dispose()`、quad geometry/material dispose（对齐 `src/game.js:1836` 的既有做法）。

要点：`setAdsViewportActive(true)` **不代表**把 3D 镜片平面打开。镜片效果始终由 shader 完成；这个开关只控制「是否允许实体分划出现」与「走哪条合成路径」。

### 4.8 镜片三 mesh 拆分构造片段

与 `src/weapons.js:511-599` 的 `buildOpticModel` 契约一致：`frame` / `lens` / `reticle` 各自具名并带 `userData.part`，互不合并。

```js
// 参考片段：三拆分构造 + 按 part 热替换
function tagPart(mesh, part, name) {
  mesh.userData.part = part;
  mesh.name = name || part;
  return mesh;
}

function buildOpticParts(ml, lensMat) {
  const group = new THREE.Group();

  // frame：空 BufferGeometry 作主网格，承载所有机械外壳子件
  const frame = tagPart(
    new THREE.Mesh(new THREE.BufferGeometry(), ml.anodized),
    'frame', 'opticFrame'
  );

  // lens：3D 镜片仅作占位与物理反光，暗角/色散由 shader 完成，故默认隐藏
  const lens = tagPart(
    new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.003, 16), lensMat),
    'lens', 'opticLens'
  );
  lens.rotation.x = Math.PI / 2;
  lens.visible = false;

  // reticle：实体分划，默认隐藏；setAdsViewportActive(true) 后按 optic 决定显示
  const reticle = tagPart(
    new THREE.Mesh(new THREE.SphereGeometry(0.0022, 8, 6), ml.dotRed),
    'reticle', 'opticReticle'
  );
  reticle.visible = false;

  group.add(frame, lens, reticle);
  group.userData = { parts: { frame, lens, reticle } };
  return group;
}

// 热替换：按 part 精确摘除，不误伤分划与其它子件
function swapOpticPart(opticGroup, part, newMesh) {
  const old = opticGroup.userData && opticGroup.userData.parts[part];
  if (!old) return false;
  opticGroup.remove(old);
  if (old.geometry) old.geometry.dispose();
  opticGroup.add(tagPart(newMesh, part));
  opticGroup.userData.parts[part] = newMesh;
  return true;
}
```

### 4.9 渲染循环整合点

参考 `src/game.js:1490-1510`。改动只发生在 `aiming` 为真的分支：

```js
// 参考片段：替换 game.js:1491-1508 中 aiming 分支的示意
this.renderer.render(this.scene, this.camera);   // 主场景仍照常渲染（见下方注意）

if (this.camera.autoClear !== false) {
  this.renderer.autoClear = false;
  const aiming = !!(this.weapons.ads || this.weapons.scoped);
  const useViewport = aiming && this._adsRT && isAdsViewportActive();

  if (useViewport) {
    // 1) 世界 -> _adsRT（窄 FOV 真放大）
    this.renderer.setRenderTarget(this._adsRT);
    this.renderer.setClearAlpha(0);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.scene, adsCam);
    this.renderer.setRenderTarget(null);
    this.renderer.clearDepth();

    // 2) 全屏 shader quad 合成，覆盖主场景输出
    adsMaterial.uniforms.uScene.value = this._adsRT.texture;
    this.renderer.render(adsQuadScene, this._vmQuadCam);
  }

  // 3) 枪模顶层合成：现有 _vmRT 路径原样保留
  if (this._vmRT && aiming) {
    this.renderer.setRenderTarget(this._vmRT);
    this.renderer.setClearAlpha(0);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.viewScene, this.viewCam);
    this.renderer.setRenderTarget(null);
    this.renderer.clearDepth();
    this.renderer.render(this._vmQuadScene, this._vmQuadCam);
  } else {
    this.renderer.clearDepth();
    this.renderer.render(this.viewScene, this.viewCam);
  }
  this.renderer.autoClear = true;
}
```

注意：当前实现在 `game.js:1490` 先无条件渲染主场景。视口方案下，若 ADS 激活，这次主场景渲染会被后续 quad 完全覆盖，属于一次浪费。集成评审时应讨论是否把 `render(this.scene, this.camera)` 移入 `else` 分支。本文仅标记该优化点，**不改动现有顺序**，以免引入回归。

---

## 5. GLB 可选覆盖 + 程序化保底

### 5.1 API 设计（沿用现有签名）

```js
// 已存在于 src/weapons.js:671-703，本文不新增、不改名
window.__CF_LOAD_CC0_GLB__({
  slot: 'reddot',        // 也可传 weapon / optic，三选一
  url: '/glb/eotech_cc0.glb'
}) // -> Promise<boolean>：成功 true，任何失败 false
```

约定：
- `url` 必须同源，禁止外链 CDN（项目约束为零外部网络请求）；
- `slot` 为 `weapon` 时覆盖 `vm.models[slot].group`，为 `optic` 时覆盖 `vm.optics[slot]`；
- 返回 `false` 时程序化模型原样保留，调用方无需任何清理；
- `window.__CF_GLB_LOADED__()` 返回已加载记录，供 QA 核对。

### 5.2 GLTFLoader 动态 import 思路（设计备选）

从架构角度，最省事的做法是动态 import，避免把 loader 打进首屏包：

```js
// 设计思路参考，不落产品代码
async function loadOpticWithGltfLoader(url) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf = await new GLTFLoader().loadAsync(url);
  return gltf.scene; // 之后按 userData.part 拆分 frame/lens/reticle
}
```

但该思路在本项目**不可直接落地**：`build.mjs` 用 esbuild 把 three 全量 inline 成单文件 IIFE（`format: 'iife'`, `target: ['es2018']`），动态 import 的 `three/examples/...` 无法被静态解析，会产出独立 chunk 破坏单文件 `dist/index.html`，或直接从 CDN 取包违反零网络约束。这正是现有源码选择手写解析器的原因。

### 5.3 实际保底方案（与源码一致）

现有 `parseCc0Glb`（`src/weapons.js:633-669`）只读 GLB 2.0 的 JSON/BIN chunk，解析 BufferView / Accessor 的 `POSITION`、`NORMAL`、`indices`，套用基础 PBR（metalness 上限 0.6、roughness 下限 0.35），生成 `THREE.Group`。成功时：

```js
// 现有行为摘要（src/weapons.js:684-695）
const o = vm.optics[slot];
o.traverse((n) => { if (n.isMesh) n.visible = false; }); // 隐藏程序化件
o.add(group);
o.userData.glbRoot = group;
```

失败一律 `return false`，且全程在 `try/catch` 内。零新增 npm 依赖：解析器只用 `fetch`、`DataView`、`TextDecoder` 与 three 已有类。

### 5.4 与三拆分契约的配合

GLB 整体替换会掩盖 `userData.part` 结构。若要求「只换镜片、保留分划」，加载后应按节点名或 extras 回填标记：

```js
// 参考片段：GLB 根节点回填 part 标记后再走 swapOpticPart
group.traverse((n) => {
  if (!n.isMesh) return;
  const p = (n.name || '').toLowerCase();
  if (p.indexOf('lens') >= 0)   n.userData.part = 'lens';
  else if (p.indexOf('reticle') >= 0) n.userData.part = 'reticle';
  else n.userData.part = 'frame';
});
```

若 GLB 未提供可识别的节点名，则退化为整组替换（现有行为），不以猜测结构冒险。

---

## 6. 性能与兼容

### 6.1 RenderTarget 分辨率建议

沿用现有公式 `w = innerWidth * basePR * _vmScale`，`_vmScale` 拟真 0.7 / 流畅 0.5（`src/game.js:113,298`）。补充约束：

- 世界 RT 的像素上限建议 1280 x 720（约 0.92M 像素）。8x 镜会放大锯齿，可把 sniper 单独提到 1.0 倍 `basePR`，但必须同时受总量上限钳制。
- 纹理用 `LinearFilter`，不开 MSAA，不开 stencil；depthBuffer 必需（世界有遮挡）。
- 用现有 fps 看门狗（`src/game.js:1814` 附近的动态 DPR 逻辑）联动：连续低帧时先把 `_vmScale` 从 0.7 降到 0.5，再考虑关闭色散。

### 6.2 移动端降级

- 流畅档（`preset === 'smooth'`）：`_vmScale = 0.5`，`uChroma = 0`，`uAperture = 0`，只保留 `uDistort` + `uVignette`。
- 设备不支持浮点纹理或 RT 初始化失败：`try/catch` 捕获，`setAdsViewportActive(false)`，回退到 v1.3.1 的 DOM overlay 路径，行为与线上完全一致。
- 触屏横屏短视口（844 x 390）：`uAspect` 要在 resize 时同步更新，否则圆形镜窗会拉成椭圆；该项并入现有 resize 监听器，不新增监听。

### 6.3 避免黑圆盘的注意事项（重点）

历史 bug 根因是「0.12m 平面距相机 0.09m，张角约 67 度」，叠加 `opticRig` 脱离枪身。本方案的硬性防线：

1. **绝不在相机前贴大平面**：镜片效果全部在屏幕空间 quad 的 fragment shader 中完成，没有任何 3D 平面参与。
2. **`opticRig` 固定挂枪**：保持 `position(0, 0.10, -0.10)`、scale 1，随 `gunRig` 一起动；不做任何 ADS 期间的 position/scale 动画（对齐 `src/weapons.js:1091-1092`）。
3. **`legacyVig` / `legacyChroma` 恒隐藏**：`visible=false`、`userData.part` 保留兼容引用（`src/weapons.js:589-594`），永不在 ADS 时打开。
4. **near 平面各司其职**：世界用 `adsCam` 的 0.08；枪模用 `viewCam` 的 0.01。禁止拿 0.01 的相机渲染世界。
5. **UV 全程 clamp**：畸变与色散采样都 `clamp(..., 0.0, 1.0)`，RT 设 `ClampToEdgeWrapping`，边缘不会采到黑色。
6. **镜片包络延后**：`uAperture` / `uDistort` 乘 `lens`（e > 0.85 才介入），抬枪途中绝不会出现贴脸黑圈。
7. **狙击镜枪模隐藏沿用现有逻辑**：`vm.root.visible = !ws.scoped`（`src/game.js:1722`），不另造隐藏时机。

### 6.4 零回归验证清单

集成后应逐条验证（本轮未集成，清单供后续实施方使用）：

- [ ] 非 ADS 髋射路径字节级不变：不创建 `_adsRT`，不渲染 quad，帧率与 v1.3.3 基线一致。
- [ ] `isAdsViewportActive()` 默认 `false`；既有测试中「3D 分划层隐藏」的断言仍通过。
- [ ] `cf:ads` 事件 payload `{ on, optic, mag }` 未变化，HUD 与布局联动不受影响。
- [ ] `adsFov` / `adsEase` 只导入不重定义；倍率 1 / 3.5 / 8 的 FOV 与公式一致。
- [ ] 初始化失败注入（模拟 RT 抛错）：自动回退 DOM overlay，无黑屏、无报错日志。
- [ ] 五档 optic 逐一切换：畸变/暗角/高光/色散视觉分级正确，iron 无玻璃感。
- [ ] 8x 镜贴腮到位后无黑圆盘；快速开关镜 20 次无残留黑圈。
- [ ] resize 与横竖屏切换：镜窗保持正圆，无拉伸。
- [ ] GLB 加载失败：程序化模型仍在，控制台无未捕获异常。
- [ ] `dispose()` 后 RT / geometry / material 均释放，无 WebGL 资源泄漏。
- [ ] `npm run build` 通过，产物仍为单文件 `dist/index.html`，无新增 npm 依赖。
- [ ] 全项目零 emoji 检查通过（本文档亦在检查范围内）。

---

## 7. 偏差与知识缺口

1. **GLTFLoader 与源码不一致**：任务要求给出「GLTFLoader 动态 import 思路」，本文已给出设计备选（5.2），但同时明确指出项目实际采用手写 GLB 解析器（5.3）。这是有意的对齐：文档不能描述一条在本构建下跑不通的路径。评审时应以 5.3 为落地口径。
2. **世界 RT 与现有 `_vmRT` 职责不同**：现有 `_vmRT` 合成的是枪模 `viewScene`，本文新增的 `_adsRT` 合成的是主场景 `scene`。两者并存，不可互相覆盖。命名上建议集成时保留区分。
3. **主场景重复渲染**：当前 `game.js:1490` 无条件渲染主场景，ADS 激活时会被 quad 覆盖。本文仅标记优化点，未提出改动顺序，以守住零回归底线。
4. **shader 符号方向需实机确认**：`uDistort` 正负对应的桶形/枕形观感依赖具体显示器与观感描述，本文给出的是实现约定，集成后应由 QA 在真机确认一次。
5. **未做引擎 API 超出验证**：Three.js 0.187.0 的 `ShaderMaterial` 默认 GLSL ES 1.00，`texture2D` / `varying` 可用；`RT.texture.colorSpace` 与 `renderer.outputColorSpace` 的交互因项目启用了 ACES 色调映射，实机若出现亮度偏差，按第 4.2 节备注改用 `LinearSRGBColorSpace` 并在 shader 末尾手动转 sRGB。此处标记为待实机验证项，不臆造结论。
6. **本轮未运行任何测试或构建**：按任务约束，本轮只产出文档，不修改产品代码、不触碰 `dist/`，因此未执行 `npm run build` 与测试套件。零回归清单是给后续集成方的验收依据，不是本轮已通过的结论。

---

文档结束。再次声明：本文为参考方案，未集成、未上线，产品代码与线上行为保持原样。
