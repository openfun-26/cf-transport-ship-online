# 运输船 Online · CC0 与合规资产检索清单（v1.3.4 设计资产文档包）

> 文档性质：设计资产文档，不修改任何产品代码、不影响线上 v1.3.3 运行。
> 版本目标：v1.3.4 资产预研。当前游戏内全部武器与场景均为程序化几何 + 程序化贴图，本清单用于未来可选替换的合规评估。
> 核验日期：2026-12-20。检索入口均已联网核验可达；**不提供任何具体下载直链**，只给可核验入口、精确检索式与逐条许可标注。

---

## 0. 三条硬事实（先读，不可违背）

| 编号 | 硬事实 | 对本项目的影响 |
|---|---|---|
| F1 | CC0 枪模不可直接批量下载。Poly Haven 全站 CC0，但以摄影测量道具（石头 / 植物 / 家具 / 工具 / 载具）为主，没有可覆盖 AK47 / M4A1 / AWM / MP5 的现代军用枪械与瞄具成套资产。Sketchfab 有 CC0 筛选，但枪械多为 CC BY，下载需登录。Open3DModel 已关站。 | 资源清单只给检索入口 + 精确检索式 + 逐条许可标注，绝不编造下载直链。 |
| F2 | Tripo3D 产出遵循 Tripo 服务条款，属「生成资产」，不是 CC0。 | 提示词照写，但全文标注非 CC0，由用户自主决定是否使用。 |
| F3 | Arma Merak Island 为 APL（Arma Public License）协议，官方明文 Noncommercial + Arma Only（禁止跨引擎、禁止商用）。 | 严禁将该地图资产导出进网页游戏。地图线只做合规管线脚手架 + CC0 / 程序化替代方案。 |

F3 官方依据（真实可核验，非虚构链接）：
- Bohemia Interactive 许可总览：<https://bohemia.net/licenses>（APL 条目原文：Attribution / Noncommercial / Arma Only - You may not convert or adapt this material to be used in other games than Arma）
- APL-SA 全文摘要：<https://bohemia.net/en/licenses/arma-public-license-share-alike>
- 官方 FAQ（明确 non-commercial、Arma-only 约束）：<https://bohemia.net/en/licenses/faq>

用户资料中「Arma 资产允许商用」的说法与官方明文冲突，**以官方为准**。

---

## 1. 三平台检索入口与精确检索式

检索式中的 `<词>` 表示追加到入口 URL 的关键词；平台筛选参数须在结果页确认仍然生效（尤其 Sketchfab 的 CC0 与 Downloadable 两个筛选）。

### 1.1 Sketchfab（CC0 + Downloadable 筛选）

- 入口（已核验）：<https://sketchfab.com/search?features=downloadable&licenses=cc0>
- 检索式：`入口 URL + &q=<关键词>`，例如 `<https://sketchfab.com/search?features=downloadable&licenses=cc0&q=AK-47>`
- 许可机制：平台支持 CC0 / CC BY / CC BY-ND 等逐模型标注；CC0 筛选只保证「模型作者声明为 CC0」，**不保证贴图、品牌商标、第三方零件一并 CC0**。
- 登录要求：**下载需登录**（页面存在 `Download 3D model` 入口，但获取文件需账号）。
- 真实情况：CC0 结果以场景、角色、道具、车辆为主；现代枪械与瞄具稀少，多数枪械落在 CC BY，需逐条看详情页 License 字段。

### 1.2 Poly Haven Models（全站 CC0）

- 入口（已核验）：<https://polyhaven.com/models>
- 检索式：站内按名称浏览 / 排序（页面提供 Name、Hot、Top、Downloads、Latest、Random），无独立关键词参数时以站内搜索框输入 `<关键词>`。
- 许可机制：**全站 CC0**（官方 License 页声明），无需逐条授权。
- 登录要求：**无需登录**即可下载。
- 真实情况：约 522 个结果，以摄影测量道具为主（家具、植被、工具、灯具、载具、少数历史单发步枪 / 手枪道具）。**没有成套现代军用枪械与战术瞄具**，适合作为岩石 / 植被 / 木箱 / 金属道具等环境补充，不作为枪械来源。

### 1.3 OpenGameArt 与 Kenney（CC0 用户上传 / 公共包）

- OpenGameArt 入口（已核验）：<https://opengameart.org/art-search-advanced>
- OpenGameArt 检索式：在 `keys` 字段输入 `<关键词>`，License 筛选勾选 `CC0`；3D 类型用 `field_art_type_tid` 过滤。
- Kenney 入口（已核验）：<https://kenney.nl/assets>
- Kenney 检索式：进入 <https://kenney.nl/assets/category:3D> 按套件浏览（如 City Kit Industrial、Road Block Kit），无独立 gun 套件。
- 许可机制：OpenGameArt 为**逐条标注**（CC0 / CC BY / GPL 混杂，必须看每条 License）；Kenney **全站 CC0**。
- 登录要求：两者均**无需登录**下载。
- 真实情况：Kenney 提供大量低多边形 3D 套件与 Crosshair Pack（2D），**无现代枪械**；OpenGameArt 偶有单件枪械，许可各异，须逐条核验。

### 1.4 已失效来源（明确排除）

| 来源 | 状态 | 处置 |
|---|---|---|
| Open3DModel | 已关站 | 不列入可用入口，禁止引用其旧链接 |

---

## 2. 逐武器候选检索与许可标注

说明：「是否真 CC0」以该资源详情页 License 字段为准；下表给出的是**平台层面的可得性判断**，不是对某一具体模型的授权承诺。任何条目在入库前必须二次核验并留存截图 / 链接 / 授权声明。

### 2.1 主武器与近战

| 武器 | 候选检索词（英文优先） | 推荐首选平台 | 许可标注（典型） | 是否需登录 | 是否真 CC0 | 备注 |
|---|---|---|---|---|---|---|
| AK47 | `AK-47` / `AK47 rifle` / `Kalashnikov` | Sketchfab CC0 筛选 | CC0 稀少，多为 CC BY | 是（Sketchfab） | 需逐条核验，默认「否」 | 当前游戏为程序化建模；无可靠成套 CC0 来源 |
| M4A1 | `M4A1` / `M4 carbine` / `M4 rifle` | Sketchfab CC0 筛选 | CC0 稀少，多为 CC BY | 是（Sketchfab） | 需逐条核验，默认「否」 | 注意品牌 / 实物商标风险 |
| AWM | `AWM sniper rifle` / `Arctic Warfare Magnum` / `bolt action sniper` | Sketchfab CC0 筛选 | 多为 CC BY 或授权不明 | 是（Sketchfab） | 需逐条核验，默认「否」 | AWM 为商标名，检索可用泛词 `bolt action sniper` |
| MP5 | `MP5` / `Heckler Koch MP5` / `submachine gun` | Sketchfab CC0 筛选 | 多为 CC BY，CC0 极少 | 是（Sketchfab） | 需逐条核验，默认「否」 | 同上，商标风险 |
| 军刀 | `combat knife` / `tactical knife` / `bayonet` | Sketchfab CC0 / Poly Haven | 道具类偶见 CC0；Poly Haven 全站 CC0 | 视平台（Sketchfab 是 / Poly Haven 否） | 部分可核实为 CC0 | 可用 Poly Haven 通用刀具道具替代，但风格需统一 |
| 手雷 | `hand grenade` / `M67 grenade` / `fragmentation grenade` | Sketchfab CC0 筛选 | 多为 CC BY 或授权不明 | 是（Sketchfab） | 需逐条核验，默认「否」 | 程序化球体 + 引信更简单且合规 |

### 2.2 瞄具（机瞄 / 全息 / 8 倍镜 / EOTech）

| 瞄具 | 候选检索词（英文优先） | 推荐首选平台 | 许可标注（典型） | 是否需登录 | 是否真 CC0 | 备注 |
|---|---|---|---|---|---|---|
| 机瞄（iron sight） | `iron sight` / `front rear sight` / `flip up sight` | Sketchfab CC0 筛选 | 多为 CC BY | 是（Sketchfab） | 需逐条核验，默认「否」 | 机瞄可与枪身一体程序化生成，优先自研 |
| 全息（holographic） | `holographic sight` / `holo sight` / `reflex sight` | Sketchfab CC0 筛选 | 多为 CC BY | 是（Sketchfab） | 需逐条核验，默认「否」 | 独立镜框 / 镜片 / 分划三层，见 tripo-prompts-v134.md |
| 8 倍镜（8x scope） | `8x scope` / `sniper scope` / `rifle scope` | Sketchfab CC0 筛选 | 多为 CC BY | 是（Sketchfab） | 需逐条核验，默认「否」 | 注意镜片玻璃与分划授权分离 |
| EOTech | `EOTech` / `EOTech holographic sight` | Sketchfab CC0 筛选 | 品牌名，CC0 几乎不可得 | 是（Sketchfab） | 默认「否」 | EOTech 为注册商标；即使模型 CC0，品牌复刻仍有商标风险 |

---

## 3. 非 CC0 红线声明

### 3.1 Tripo3D 生成资产（F2）

- Tripo3D 产出遵循 Tripo 服务条款，归类为「生成资产」，**不是 CC0**。
- 本清单配套的 `tripo-prompts-v134.md` 提供 EOTech 全息镜与全枪械提示词，仅作为造型预研参考。
- 使用与否、是否合规用于线上项目，由用户自行判断并承担授权责任；美术线不将其标记为「可自由使用」。

### 3.2 Arma Merak Island / 任何 APL 资产（F3）

- APL 官方明文：Attribution + **Noncommercial** + **Arma Only**（不得转换或适配到 Arma 以外的游戏）。
- 运输船 Online 是网页 FPS（Three.js，跨引擎），且以开源 / 可分发的形态发布，与 APL 的非商用 + 仅限 Arma 条款直接冲突。
- 结论：**禁止**将 Merak Island 或任何 APL / APL-SA / APL-ND 资产导出、转换、打包进本项目。
- 通用替代方案见 `map-pipeline-v134.md`（CC0 地形材质 + 自建 POI + 程序化几何）。

---

## 4. 合规决策树

```
起点：拿到一个候选资产
 |
 Q1 来源是否为 APL / APL-SA / APL-ND（Arma 系列官方或衍生）？
    | 是 -> 停止。禁止用于本项目（跨引擎 + 商用冲突）。
    | 否 -> Q2
 |
 Q2 是否为 Tripo3D / 其他 AI 生成资产？
    | 是 -> 非 CC0。仅造型参考；上线使用需用户自行确认服务条款与授权。
    | 否 -> Q3
 |
 Q3 详情页 License 字段是否为 CC0（或 Kenney / Poly Haven 全站 CC0）？
    | 否（CC BY / CC BY-SA / 授权不明 / Freeware）-> 不按 CC0 入库；
    |        如需使用须单独走 attribution 或授权审批，不进本清单白名单。
    | 是 -> Q4
 |
 Q4 是否含第三方贴图、品牌商标、实物商标复刻？
    | 是 -> 拆分为可核验子资产后重走 Q3；商标部分一律排除。
    | 否 -> Q5
 |
 Q5 风格 / 面数 / 贴图通道是否与现有程序化资产一致（见 pbr-config-v134.md）？
    | 否 -> 标注偏差，进入改造评估，不直接替换。
    | 是 -> 入库。保留来源链接 + License 截图 + 核验日期 + 责任人。
```

### 可直接使用（白名单）
- Poly Haven 全站 CC0 道具（岩石 / 植被 / 家具 / 工具 / 通用道具），无需登录。
- Kenney 全站 CC0 3D 套件与 2D Crosshair Pack，无需登录。
- OpenGameArt 中逐条核实为 CC0 的单件资产。
- Sketchfab 中逐条核实为 CC0 + Downloadable 的模型（下载需登录，许可需二次核验）。
- 项目自研程序化几何与程序化贴图（当前线上全部资产，零授权风险）。

### 不可使用（黑名单）
- 任何 APL / APL-SA / APL-ND 资产（含 Merak Island）导出进网页游戏。
- Tripo3D / AI 生成资产当作 CC0 使用。
- CC BY / CC BY-SA / 授权不明 / Freeware 资产当作 CC0 使用。
- Open3DModel 旧链接（已关站）。
- 带品牌商标的实物枪械 / 瞄具复刻（EOTech、AWM、Heckler & Koch 等）。

---

## 5. 入库登记模板

每个拟入库资产必须登记以下字段，缺项不入库：

| 字段 | 说明 |
|---|---|
| asset_id | 项目内唯一编号，如 `env_rock_01` |
| source_url | 可核验来源详情页链接（非下载直链） |
| license | 详情页实测 License 原文，如 `CC0 1.0` |
| license_proof | 授权截图 / 页面存证路径 |
| login_required | 是 / 否 |
| verified_date | 核验日期 |
| verified_by | 核验责任人 |
| style_deviation | 与现有程序化资产风格的偏差说明 |

---

## 6. 已知偏差与风险

- 本清单**不提供下载直链**，这是硬约束，也是可核验性的保证；任何后续补充都必须保留「入口 + 检索式 + 逐条核验」三步。
- Sketchfab CC0 筛选结果中品牌 / 商标复刻难以自动排除，必须人工逐条看详情页。
- Poly Haven 存在个别历史单发步枪 / 手枪道具（CC0），但它们不是现代军用枪械，也不能替代游戏内的 AK47 / M4A1 / AWM / MP5。
- 当前游戏内武器与场景全部程序化生成，本清单不触发任何代码变更，线上 v1.3.3 行为保持不变。
