# 运输船 Online · Tripo3D 资产生成提示词（v1.3.4 设计资产文档包）

> 文档性质：设计资产文档，不修改任何产品代码、不影响线上 v1.3.3 运行。
> **授权声明（贯穿全文）：Tripo3D 产出遵循 Tripo 服务条款，属于「生成资产」，不是 CC0。** 以下提示词仅为造型 / 结构预研参考；是否用于项目、授权责任由用户自行判断承担。美术线不将这些产出标记为「可自由使用」。
> 合规背景与红线见 `cc0-asset-list-v134.md`。

---

## 0. 通用约束（每条提示词都默认携带）

- 输出格式：GLTF / GLB，单一文件内含材质与贴图引用。
- 拓扑：硬表面（hard-surface），quad 为主，干净布线，无 N-gon 泛滥；manifold / watertight 水密，无破面、无重叠面、无内部浮面。
- 材质：PBR 工作流，导出 Albedo / Metallic / Roughness / Normal 四通道贴图。
- UV：规整、无重叠、无拉伸，供后续重绘磨损层。
- 面数：低三角面预算（视单个资产控制在数千三角面量级），禁止高密度细分。
- 背景：纯白（pure white background），单物体居中，无地台、无文字水印。
- 风格：军事写实但适配游戏内第一人称近距离观看，细节靠贴图与法线，不靠几何堆面。

建议统一 Negative Prompt（下文每条均需附带）：

```
no merged meshes, no welded parts, no twisted or broken geometry,
no non-manifold edges, no extra random parts, no sculpt noise lines,
no high polygon count, no subdivision mesh, no text watermark,
no watermark logo, no ground plane, no multiple objects, no cartoon style
```

中文注解：禁止焊死合并、禁止扭曲破面、禁止多余部件、禁止雕刻杂线、禁止高面数、禁止水印文字、禁止地台、禁止多物体、禁止卡通化。

---

## 1. 主提示词：EOTech 全息镜（重点资产）

### 1.1 主提示词（英文为主）

```
Hard-surface 3D game asset of a holographic weapon sight, holographic sight
housing in the visual language of an EOTech-style reflex optic (generic, no
brand text or logo). PBR, clean quad topology, manifold watertight mesh.
Export as GLTF/GLB with Albedo, Metallic, Roughness and Normal maps, clean
non-overlapping UVs, low triangle count, pure white background, single object
centered, no text watermark.

CRITICAL - build THREE SEPARATE MESHES, DO NOT MERGE THEM INTO ONE:
  (1) frame_housing: matte black anodized aluminum alloy outer shell, with
      edge wear scratches exposing lighter metal, small metal screws and
      mounting bolts, side adjustment caps, a top rail clamp, crisp bevels;
  (2) lens_glass: transparent glass lens with a hollow cut-out window frame,
      slight blue-green tint, optically clear, thin glass with subtle rim;
  (3) reticle_emissive: internal red holographic cross / ring reticle,
      self-emissive red glow, floating inside the window, not touching glass.

Mount base: Picatinny-style clamp foot. Side knobs for windage/elevation.
Compact rugged military optic, suitable for a first-person shooter viewmodel.
```

### 1.2 中文注解（逐条对应）

| 英文片段 | 中文含义 | 落地要点 |
|---|---|---|
| Hard-surface 3D game asset | 硬表面游戏资产 | 区别于雕刻类有机模型 |
| clean quad topology, manifold watertight | 干净四边面、水密流形 | 保证可二次编辑、无破面 |
| GLTF/GLB + Albedo/Metallic/Roughness/Normal | 导出格式与四通道贴图 | 对齐 Three.js MeshStandardMaterial |
| low triangle count | 低三角面 | 第一人称近距离仍要控面数 |
| pure white background | 纯白背景 | 便于抠图与检视 |
| THREE SEPARATE MESHES, DO NOT MERGE | 镜框 / 镜片 / 红点发光层 3 个独立 mesh 不合并 | **核心约束**，见 1.3 |
| matte black anodized aluminum alloy | 黑色哑光阳极氧化铝外壳 | 对应 pbr-config 的 anodized 材质 |
| edge wear scratches exposing lighter metal | 边缘磨损划痕露出浅色金属 | 用 Albedo + Roughness 表现 |
| small metal screws and mounting bolts | 金属螺丝与安装螺栓 | 独立小件，不合并进壳体 |
| transparent glass lens with hollow cut-out window | 透明玻璃镜片 + 镂空窗口 | 透光、无实心底 |
| internal red holographic cross self-emissive | 内部红色全息十字自发光 | 用自发光层，不用真实光源 |
| Picatinny-style clamp foot | 皮卡汀尼导轨夹座 | 与枪身导轨对齐 |
| no brand text or logo | 无品牌文字或商标 | 规避商标风险 |

### 1.3 三网格分离（不可合并）

| 网格名 | 内容 | 材质指向（见 pbr-config-v134.md） | 备注 |
|---|---|---|---|
| `frame_housing` | 外壳、螺丝、旋钮、导轨夹座 | anodized（阳极氧化铝） | 磨损靠贴图，不靠几何 |
| `lens_glass` | 透明镜片、镂空窗口 | lens（玻璃） | 可用 MeshPhysicalMaterial 透光，需评估性能 |
| `reticle_emissive` | 红色全息十字自发光 | reticle（自发光） | 用 MeshBasicMaterial + 加色混合，暗处可见 |

合并三点会导致：镜片无法单独透光、分划无法单独发光与分级隐藏、磨损层无法独立调参。生成后必须校验 mesh 数量等于 3。

### 1.4 配套 Negative Prompt

使用第 0 节通用 Negative Prompt 原文即可，重点命中：no merged meshes / no welded parts / no high polygon count / no extra random parts。

---

## 2. 全武器与瞄具提示词（每条附带第 0 节通用约束与 Negative Prompt）

> 每条同样要求：GLTF/GLB、quad 干净拓扑、manifold 水密、PBR 四通道贴图、UV 规整、低三角面、纯白背景、单物体居中、禁止焊死合并 / 扭曲破面 / 多余部件 / 雕刻杂线 / 高面数。

### 2.1 AK47

```
Hard-surface 3D game asset of an AK-47 style assault rifle, generic military
pattern, no brand text or etched serials. PBR, clean quad topology, manifold
watertight, GLTF/GLB, Albedo/Metallic/Roughness/Normal maps, clean UVs, low
triangle count, pure white background, single object centered. Curved magazine,
gas tube front sight, rear sight leaf, wood furniture with visible grain and
blued steel receiver, charging handle, cleaning rod under barrel, sling loops,
separate mesh parts for magazine / trigger / bolt (do not merge).
```

中文注解：弧形弹匣、导气管与准星、照门、木纹护木与枪托、发蓝钢机匣、拉机柄、通条、背带环；弹匣 / 扳机 / 枪机分离不合并。

### 2.2 M4A1

```
Hard-surface 3D game asset of an M4A1 style carbine, generic military pattern,
no brand text or logos. PBR, clean quad topology, manifold watertight,
GLTF/GLB, Albedo/Metallic/Roughness/Normal maps, clean UVs, low triangle count,
pure white background, single object centered. Flat-top rail with Picatinny
teeth, telescoping stock, vertical foregrip, polymer handguard with texture,
detachable box magazine, forward assist, brass deflector, flash hider,
separate mesh parts for magazine / bolt / charging handle (do not merge).
```

中文注解：平顶导轨齿、伸缩枪托、垂直握把、聚合物护木、可拆卸直弹匣、辅助推机柄、抛壳口、消焰器；弹匣 / 枪机 / 拉机柄分离不合并。

### 2.3 AWM

```
Hard-surface 3D game asset of a bolt-action sniper rifle in the visual language
of an AWM-style precision rifle, generic, no brand text. PBR, clean quad
topology, manifold watertight, GLTF/GLB, Albedo/Metallic/Roughness/Normal maps,
clean UVs, low triangle count, pure white background, single object centered.
Long heavy barrel, muzzle brake, prominent bolt action with lifting handle,
large scoped mounting rail, detachable box magazine, adjustable stock with cheek
rest, blued steel barrel and receiver, polymer stock, separate mesh parts for
bolt / magazine / scope mount (do not merge).
```

中文注解：长重枪管、制退器、带抬柄栓动机构、大瞄准镜导轨、可拆弹匣、可调枪托与贴腮、发蓝钢枪管机匣、聚合物枪托；枪机 / 弹匣 / 镜座分离不合并。

### 2.4 MP5

```
Hard-surface 3D game asset of an MP5 style submachine gun, generic, no brand
text or logos. PBR, clean quad topology, manifold watertight, GLTF/GLB,
Albedo/Metallic/Roughness/Normal maps, clean UVs, low triangle count, pure white
background, single object centered. Compact receiver, curved magazine,
retractable stock, ambidextrous charging handle, top rail with iron sights,
suppressor-ready threaded barrel, polymer foregrip, blued steel finish,
separate mesh parts for magazine / bolt / trigger (do not merge).
```

中文注解：紧凑机匣、弧形弹匣、伸缩枪托、双侧拉机柄、顶部导轨与机瞄、可装消音器的螺纹枪口、聚合物前握把、发蓝钢表面；弹匣 / 枪机 / 扳机分离不合并。

### 2.5 军刀

```
Hard-surface 3D game asset of a tactical combat knife, generic, no brand text.
PBR, clean quad topology, manifold watertight, GLTF/GLB,
Albedo/Metallic/Roughness/Normal maps, clean UVs, low triangle count, pure white
background, single object centered. Straight double-edge blade with a distinct
sharpened edge bevel, full tang, textured polymer handle with finger guard,
lanyard hole, blued steel blade with refined edge, separate mesh parts for blade
/ bladeEdge / handle (do not merge).
```

中文注解：双刃直刀、独立刃口斜面、全龙骨、带防滑纹聚合物刀柄与护手、伞绳孔、发蓝钢刀身；刀身 / 刃口 / 刀柄分离不合并（对应现有 blade / bladeEdge 双材质）。

### 2.6 手雷

```
Hard-surface 3D game asset of a fragmentation hand grenade, generic, no brand
text. PBR, clean quad topology, manifold watertight, GLTF/GLB,
Albedo/Metallic/Roughness/Normal maps, clean UVs, low triangle count, pure white
background, single object centered. Olive-drab textured Body with segmented
grooves, metal lever and safety pin with ring, top fuse cap, matte polymer
surface with scuffs, separate mesh parts for body / lever / pin (do not merge).
```

中文注解：橄榄绿分段沟槽弹体、金属保险片与拉环、顶部引信帽、哑光聚合物擦痕；弹体 / 保险片 / 拉环分离不合并。

### 2.7 机瞄（iron sight）

```
Hard-surface 3D game asset of a set of flip-up iron sights (front post and rear
aperture), generic, no brand text. PBR, clean quad topology, manifold watertight,
GLTF/GLB, Albedo/Metallic/Roughness/Normal maps, clean UVs, low triangle count,
pure white background, single object centered. Matte black anodized aluminum
base, foldable front post and rear aperture ring, Picatinny clamp foot, small
adjustment screw, separate mesh parts for front / rear / base (do not merge).
```

中文注解：翻转式前后机瞄、黑色哑光阳极氧化铝底座、皮卡汀尼夹座、调节螺丝；前 / 后 / 底座分离不合并。

### 2.8 8 倍镜（8x scope）

```
Hard-surface 3D game asset of an 8x rifle scope, generic tactical sniper optic,
no brand text or logos. PBR, clean quad topology, manifold watertight,
GLTF/GLB, Albedo/Metallic/Roughness/Normal maps, clean UVs, low triangle count,
pure white background, single object centered. Matte black anodized aluminum
tube with a large objective bell and eyepiece, knurled elevation and windage
turrets with click marks, side parallax knob, raised mounting rings, transparent
glass lens at both ends with faint blue-green tint, internal milestone reticle
as a separate emissive layer, separate mesh parts for tube / lens_front /
lens_rear / reticle_emissive / rings (do not merge).
```

中文注解：黑色哑光阳极氧化铝镜筒、大物镜与目镜、带刻度旋钮、视差调节、抬高镜环、两端玻璃镜片、内部分划自发光层；镜筒 / 前后镜片 / 分划 / 镜环分离不合并。

---

## 3. 生成后校验清单

| 检查项 | 通过标准 |
|---|---|
| 授权标注 | 已在资产登记中写明「Tripo 生成资产，非 CC0」 |
| 格式 | GLB / GLTF 可被 Three.js GLTFLoader 解析 |
| mesh 分离 | EOTech 镜 = 3（frame_housing / lens_glass / reticle_emissive）；枪械按提示词要求分离 |
| 拓扑 | manifold 水密，无破面、无重叠面 |
| 面数 | 处于低三角面预算，无高密度细分 |
| 贴图 | Albedo / Metallic / Roughness / Normal 四通道齐全 |
| UV | 无重叠、无拉伸 |
| 背景 | 纯白、单物体、无水印文字 |
| 风格对齐 | 与 pbr-config-v134.md 材质数值一致，偏差已标注 |

---

## 4. 已知偏差与风险

- Tripo 产出非 CC0，是本文件最重要的风险项，已在标题、开头、每条用途与校验清单四处标注。
- AI 生成常把多个部件焊成一个 mesh，与「3 个独立 mesh 不合并」要求冲突，生成后必须人工拆分并校验。
- EOTech 为注册商标；提示词已注明 generic、no brand text or logo，但仍需人工确认无商标复刻。
- 本文件仅产出提示词文本，不触发任何代码或线上资产变更。
