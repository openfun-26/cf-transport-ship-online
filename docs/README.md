# 运输船 Online · 设计资产与技术参考包（v1.3.4 配套文档）

本目录是游戏本体的**配套设计资产与技术方案文档**，与线上游戏代码解耦：阅读与参考这些文档**不会改变游戏行为**，线上版本仍为 v1.3.3。

这些文档对应此前需求中明确要求、但一直未交付的六项输出，现补齐归档：

| 文档 | 内容 | 对应需求 |
|---|---|---|
| [cc0-asset-list-v134.md](cc0-asset-list-v134.md) | Sketchfab / Poly Haven / OpenGameArt / Kenney 的 CC0 检索入口与检索式，逐武器与瞄具的许可标注、合规决策树 | CC0 资源检索清单 |
| [tripo-prompts-v134.md](tripo-prompts-v134.md) | EOTech 全息镜（三 mesh 分离）+ 六把武器 + 机瞄/8 倍镜的 Tripo3D 提示词、负面提示词、生成校验清单 | Tripo3D 提示词 |
| [ads-shader-v134.md](ads-shader-v134.md) | 真 ADS 子相机 Viewport 的 GLSL（畸变/暗角/色散/高光）+ JS 集成代码方案、GLB 覆盖与程序化保底、避黑圆盘要点 | WebGL GLSL + JS 开镜代码 |
| [pbr-config-v134.md](pbr-config-v134.md) | 发蓝钢/阳极氧化铝/聚合物/木纹/玻璃/刀刃等材质的 PBR 数值表与贴图通道 | PBR 材质配置 |
| [weapon-stats-v134.md](weapon-stats-v134.md) | 六把武器完整属性表、爆头伤害/TTK/DPS 派生计算、瞄具兼容表、拟真建议 | 武器属性表 |
| [map-pipeline-v134.md](map-pipeline-v134.md) | Arma APL 红线说明、Enfusion→Blender→分块 GLB→Three.js 通用管线、CC0/程序化替代方案、流式加载要点 | Arma 地图管线方案 |

## 三条合规前提（务必先读）

1. **CC0 枪模无法直接下载**：Poly Haven 全站 CC0 但无现代枪械/瞄具；Sketchfab 有 CC0 筛选但枪模多为 CC BY 且需登录下载；Open3DModel 已关站。本清单只提供**可核验的检索入口与检索式**，不提供、也不虚构任何下载直链。
2. **Tripo3D 产出不是 CC0**：AI 生成遵循 Tripo 服务条款，属「生成资产」，非 CC0 公共领域。提示词照此文档使用，用途由使用者自行判断。
3. **Arma Merak Island 是 APL 协议**：官方明文 Noncommercial + Arma Only，**禁止跨引擎、禁止商用**，不得将其资产导出进网页游戏。地图文档仅保留合规工具链与 CC0/程序化替代方案。

## 状态说明

- 本包为**参考文档**，不是已集成代码。游戏本体的开镜系统仍为线上稳定版本（v1.3.3）。
- `ads-shader-v134.md` 中的 GLSL/JS 代码片段供后续集成评估，落地前需经过完整回归与实机验证。
- 全目录零 emoji、零外部素材依赖。
