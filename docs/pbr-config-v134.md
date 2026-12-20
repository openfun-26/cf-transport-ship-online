# 运输船 Online · PBR 材质配置参考（v1.3.4 设计资产文档包）

> 文档性质：设计资产文档，不修改任何产品代码、不影响线上 v1.3.3 运行。
> 用途：为「导入资产」与「程序化资产」提供统一的 PBR 数值基线，可直接落地到 Three.js `MeshStandardMaterial`。
> 数值来源：与 `src/weapons.js` 中 `stdMat()` / `markHighMetal()` 现有材质约定对齐，并补充导入资产的理想物理值区间。金属度 / 粗糙度上限沿用项目约束（见第 3 节）。

---

## 0. Three.js MeshStandardMaterial 落地模板

```js
// 普通材质（大面件，遵循 metalness<=0.6 且 roughness>=0.35）
function stdMat(map, color, metalness, roughness, envInt = 0.5) {
  return new THREE.MeshStandardMaterial({
    color, metalness, roughness,
    map: map || undefined,
    envMap: env, envMapIntensity: envInt,
  });
}

// 高金属小件（刀刃 / 镜片等，豁免上限）
const mat = new THREE.MeshStandardMaterial({
  color, metalness, roughness,
  envMap: env, envMapIntensity: envInt,
});
```

贴图通道语义（PBR metal-rough 工作流）：

| 通道 | Three.js 字段 | 说明 |
|---|---|---|
| Albedo / Base Color | `map` | 基础色，含磨损 / 划痕 / 污渍，不含高光信息 |
| Metallic | glTF 打包图的 B 通道（见下方说明） | 金属度遮罩，0=非金属，1=金属 |
| Roughness | glTF 打包图的 G 通道 / 独立 `roughnessMap` | 粗糙度，越白越粗糙 |
| Normal | `normalMap` | 切线空间法线，表现微观起伏（划痕 / 纹理） |
| 环境反射 | `envMap` + `envMapIntensity` | 金属观感的关键；项目使用程序化环境贴图 `T.env`，mapping 为 EquirectangularReflectionMapping |

> glTF / GLB 规范把 Metallic 打包在 B 通道、Roughness 打包在 G 通道、AO 打包在 R 通道，合为一张 `metalnessRoughnessMap`（`MeshStandardMaterial` 用 `metalnessMap` / `roughnessMap` 指向同一张图的不同通道）。`src/weapons.js` 的 GLB 解析即遵循此约定；导入前须确认通道顺序，避免金属度与粗糙度对调。

---

## 1. 主材质数值表（与现有 weapons.js 对齐）

以下为当前项目实际使用的数值，作为落地基线。所有色值为 0xRGB。

| 材质名 | 用途 | Color | Metalness | Roughness | envMapIntensity | 贴图通道 | 备注 |
|---|---|---|---|---|---|---|---|
| `anodized` | 铝合金阳极氧化（瞄具外壳 / 机匣小件） | 0x2b3038 | 0.45 | 0.50 | 0.60 | metal + normal | 大面件，遵守上限 |
| `blued` | 发蓝钢（枪管 / 机匣） | 0x3e434b | 0.55 | 0.45 | 0.70 | metal + normal | 大面件上限内 |
| `steel` | 普通钢件 | 0x5c626b | 0.52 | 0.50 | 0.60 | metal + normal | — |
| `steelMag` | 弹匣钢件 | 0x474c54 | 0.50 | 0.55 | 0.55 | metal + normal | — |
| `gunmetal` | 深灰枪械金属 | 0x30343a | 0.52 | 0.55 | 0.55 | metal + normal | — |
| `phosphated` | 磷化处理件 | 0x35383d | 0.40 | 0.62 | 0.50 | metal + normal | — |
| `etch` | 铭文刻字（浅色） | 0x9aa2ac | 0.30 | 0.50 | 0.50 | metal | 浅色描边 |
| `polymer` | 聚合物（护木 / 握把） | 0x2c2e31 | 0.12 | 0.72 | 0.40 | poly + normal | — |
| `polymerDark` | 深色聚合物 | 0x202225 | 0.15 | 0.68 | 0.40 | poly + normal | — |
| `olive` | 橄榄绿聚合物（军规色） | 0x4a5238 | 0.10 | 0.78 | 0.40 | poly + normal | 手雷 / 弹药袋 |
| `wood` | 木纹（AK 护木 / 枪托） | 0x9a6830 | 0.00 | 0.62 | 0.45 | wood + normal | 非金属 |
| `gripWrap` | 防滑缠绕层 | 0x1c1c20 | 0.05 | 0.90 | 0.30 | poly + normal | — |
| `rubber` | 橡胶（托底板 / 贴腮） | 0x141518 | 0.05 | 0.92 | 0.30 | poly + normal | — |
| `dark` | 近黑装饰件 | 0x17181b | 0.35 | 0.72 | 0.35 | poly + normal | — |
| `oil` | 油污 / 指纹层 | 0x0d0f12 | 0.20 | 0.85 | 0.30 | poly | — |
| `nade` | 手雷弹体 | 0x3d5230 | 0.25 | 0.60 | 0.45 | poly + normal | — |
| `nadeDark` | 手雷暗部 | 0x27331e | 0.30 | 0.62 | 0.40 | poly + normal | — |
| `arm` | 作战服袖 | 0x6b7280 | 0.05 | 0.82 | 0.40 | poly | — |
| `cuff` | 护腕 | 0x4b525c | 0.05 | 0.85 | 0.35 | poly | — |
| `glove` | 手套 | 0x3a4048 | 0.05 | 0.85 | 0.35 | poly | — |
| `knuckle` | 指节护片 | 0x565e68 | 0.05 | 0.80 | 0.40 | poly | — |
| `stitch` | 缝线 | 0x8b939d | 0.05 | 0.80 | 0.40 | poly | — |

---

## 2. 高金属 / 特殊材质小件（豁免上限）

以下为 `markHighMetal()` 标记的小件，允许 metalness 高于 0.6、roughness 低于 0.35。要注意弱光下全黑风险，须配合 `viewScene.environment` 与补光。

| 材质名 | 用途 | Color | Metalness | Roughness | envMapIntensity | 贴图通道 | 备注 |
|---|---|---|---|---|---|---|---|
| `blade` | 军刀刀身 | 0xdfe6ee | 1.00 | 0.16 | 1.10 | metal + normal | 高反射，需环境光 |
| `bladeEdge` | 刀刃刃口 | 0xf2f7fb | 1.00 | 0.08 | 1.30 | metal + normal | 最亮的镜面刃口 |
| `lens` | 瞄具玻璃镜片 | 0x2a3c55 | 0.70 | 0.08 | 1.40 | normal | 蓝绿冷色玻璃观感 |

---

## 3. 项目硬约束（务必遵守）

来自 `src/weapons.js` 顶部与材质工厂的注释约定：

1. **非豁免材质**：`metalness <= 0.6` 且 `roughness >= 0.35`，保证最差光照下不全黑（现有 art-smoke 断言）。
2. **豁免小件**：`blade` / `bladeEdge` / `lens` 允许 `metalness >= 2` 的标注语义（实际值见第 2 节，为 0.70~1.00），且需保证 environment 接线。
3. **枪口焰**：自动挂当前武器 `muzzle`，材质为加色混合 `MeshBasicMaterial`，`depthWrite:false`。
4. **环境贴图**：`viewScene.environment` 必须接线；弱光兜底补光（rimLight / fillLight）已存在，导入资产不得移除。

**导入资产判定**：若外部 GLB 的 PBR 值违反第 1 条，须在导入时钳制：
- `metalness = Math.min(0.6, metallicFactor)`
- `roughness = Math.max(0.35, roughnessFactor)`
（与 `src/weapons.js` 中 GLB 材质的钳制逻辑一致。）

---

## 4. 自发光材质（reticle 分划）

分划不是标准 PBR 表面，用 `MeshBasicMaterial` 加色混合实现，保证暗处与禁用环境贴图时可见。

| 分划类型 | 颜色 | 透明度 | 混合模式 | 几何 | 说明 |
|---|---|---|---|---|---|
| 红点（reddot） | 0xff2a20 | 1.0 | AdditiveBlending | 小球 / 点 | 1x 红点 |
| 全息圈点（holo / EOTech 风） | 0xff5a3a | 1.0 | AdditiveBlending | 环 + 点 | 对应本文件包的 EOTech 提示词 |
| 琥珀机瞄点 | 0xffb020 | 0.9 | AdditiveBlending | 平面 | 机瞄 / 3.5x 十字 |
| 琥珀三角（ACOG 风） | 0xffcc44 | 1.0 | AdditiveBlending | 三角面 | 3.5x 战术镜 |
| 狙击镜分划（AWM 8x） | 0xffb020 / 0xffcc44 | 0.9~1.0 | AdditiveBlending | 面片组合 | 全量密位分划 |
| 色散环（chroma） | 0x3a6cff | 0.0 | AdditiveBlending | 环面 | 旧 3D 层特效，v1.3.1 起在屏幕空间 overlay 分级显示 |

> 注意：v1.3.1 起，镜内视觉统一由屏幕空间 DOM overlay 呈现并按瞄具分级；3D 层不再显示镜片暗角 / 色散 / 分划（避免视角糊屏）。导入的 EOTech 三层网格中，`reticle_emissive` 仅作造型参考，实际显示逻辑保持现有 overlay 方案不变。

---

## 5. 导入资产贴图规格建议

| 项目 | 建议值 | 理由 |
|---|---|---|
| 单张贴图分辨率 | 1024x1024（近距离武器）/ 512x512（环境道具） | 平衡显存与清晰度 |
| 文件格式 | PNG（Albedo / Normal）/ WebP 或多通道打包（Metallic+Roughness+AO） | 减少请求与体积 |
| 颜色空间 | Albedo = sRGB；Metallic / Roughness / Normal = Linear | Three.js 默认值语义 |
| Normal 约定 | OpenGL（Y+ 向上） | 与 Three.js 一致 |
| mipmap | 开启 | 远处避免闪烁 |
| 各向异性 | 视设备设置为 4~8 | 斜视地面 / 甲板更清晰 |
| LOD | 近景全贴图，远景降一档 | 配合地图分块流式加载 |

---

## 6. 已知偏差与风险

- 本表数值来自当前 `src/weapons.js`，是**项目落地值**而非物理精确值；金属度上限是为了弱光下可见性做的妥协，物理上纯金属应为 1.0。
- `markHighMetal` 注释中出现「>=2」的表述是历史注释瑕疵，实际传入值为 0.70~1.00，以本表第 2 节为准。
- 导入资产若带自有 PBR 贴图，必须走第 3 节钳制逻辑，否则可能在最差光照下全黑。
- 本文件不改变任何材质代码，仅为未来资产导入提供数值基线；线上 v1.3.3 表现保持不变。
