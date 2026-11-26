/* 游戏主控：渲染循环 / 本地玩家 / 输入 / 网络事件 / 手雷模拟 / 自适应画质
 * v1.3.0 · B1 OBB 调试 / B3 氛围权威 / B5 分段灵敏度 / B6 弹道 / B7 温雷 / B8 治疗 /
 *          B9 连杀 / B10 结算 / B11 手感 / B12 雷达 / B14 性能 / B16 零 emoji
 */
import * as THREE from 'three';
import { PhysicsWorld, stepPlayer, MOVE } from './physics.js';
import { buildMap, applyTime } from './map.js';
import { RemotePlayers } from './remote.js';
import { Effects } from './effects.js';
import { AudioFX } from './audio.js';
import { WeaponSystem, WEAPONS, buildViewModel } from './weapons.js';
import { HUD } from './ui.js';
import { TouchControls } from './touch.js';
import { HudLayout, DEFAULT_KEYS, actionCode, canonicalCode } from './layout.js';
import { safeStorage as LS } from './net.js';
import { icon } from './icons.js';
import { BALLISTICS, dropDirY, distanceFalloff, damageAfterPenetration, penetrationFactor, grenadeDamage,
  MATERIAL, FIXED_DT, stepFixed, timeOfFlight,
  createRecoilState, tickRecoilState, nextRecoilIndex, recoilStep } from './ballistics.js';
import { MEDIC_ITEMS, createHealthState, tickHealth, tickHeal, startHeal, applyHeal, recommend, markCombat, movementMultiplier,
  inflictPain, isPainActive, BODY_PARTS, pickBodyPart, createBodyState, applyBodyDamage, healBody, bodyEffects } from './medics.js';
import { STREAKS, progress, tierFor, createStreakState } from './streaks.js';

const KILL_TARGET = 50;
const ATMO_LABEL = { day: '白天', dusk: '黄昏', night: '夜晚' };

/* ---------- v1.3.3 阶段 A：可独立验证的纯逻辑（无 DOM / three 依赖） ---------- */
/* P0-2 §2.2：nid 每客户端自增、从 1 起、每局重置（每局 new Game 即重置）。 */
export function nextNadeId(seq) { return (seq | 0) + 1; }
/* P0-2：爆炸键按 (owner,nid) 去重，避免本地 fuse 到点与服务端广播各播一次造成双爆炸。 */
export function boomKey(owner, nid) { return String(owner) + ':' + String(nid); }
/* P1-6：服务端权威 HP 同步。旧实现只接受 hp 下调（拒绝任何上调），导致服务端脱战回血
 * （上限 70）与流血结算后的血量上调完全不可见，HUD 与实际血量长期不符。
 * 改为接受上调，但保留 250ms 本地预测窗口：刚收到 dmg 时 15Hz 快照可能仍是旧值，
 * 暂不接受上调以免血量瞬间回弹。死亡时一律以服务端为准。 */
export function reconcileHp(localHp, srvHp, dead, nowMs, predictUntilMs) {
  if (!isFinite(srvHp)) return localHp;
  if (dead || srvHp <= localHp) return srvHp;
  if (predictUntilMs && nowMs < predictUntilMs) return localHp;
  return srvHp;
}
/* P1-5：结算期冻结输入。T3 把 #matchEnd/#scoreboard 提到 #touchUI(z55) 之上但 id 不变，
 * 这里只读显示态（class hidden / inline display），不改模板、不改 ui.js。 */
export function isMatchUIVisible(matchEnd, scoreboard) {
  const shown = (el) => {
    if (!el) return false;
    try { if (el.classList && el.classList.contains('hidden')) return false; } catch (e) {}
    return !(el.style && el.style.display === 'none');
  };
  return shown(matchEnd) || shown(scoreboard);
}
/* P1-13：遍历 scene 释放 geometry / material / texture（Set 去重，共享资源只 dispose 一次）。
 * 返回值仅供 dispose 自测统计，不参与热路径。 */
export function disposeScene(scene) {
  if (!scene || typeof scene.traverse !== 'function') return 0;
  const geos = new Set(), mats = new Set(), texs = new Set();
  scene.traverse((o) => {
    if (o && o.geometry && typeof o.geometry.dispose === 'function') geos.add(o.geometry);
    const m = o && o.material;
    if (Array.isArray(m)) for (const x of m) if (x) mats.add(x);
    else if (m) mats.add(m);
  });
  for (const m of mats) {
    for (const k in m) { const v = m[k]; if (v && v.isTexture && typeof v.dispose === 'function') texs.add(v); }
    try { if (typeof m.dispose === 'function') m.dispose(); } catch (e) {}
  }
  for (const t of texs) try { t.dispose(); } catch (e) {}
  for (const g of geos) try { g.dispose(); } catch (e) {}
  return geos.size + mats.size + texs.size;
}

export class Game {
  constructor(net, settings, isMobile) {
    // P1-13：本局所有 document/window/DOM 监听统一挂到这个 AbortController 上，
    // dispose() 一次 abort 全部解绑，避免连续进出对局时监听器按局累积。
    this._abort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    this.net = net;
    this.settings = settings;
    this.isMobile = isMobile;
    this.paused = false;
    this.dead = false;
    this.respawnAt = 0;
    this.running = true;
    this.myId = null;
    this.roomName = settings.room || 'default';
    this.matchBaseline = { BL: 0, GR: 0 };
    this.matchEnded = false;
    this.lastStatePlayers = [];
    this.shake = 0;

    // ---- v1.3.0 状态 ----
    try { this.dbgOBB = new URLSearchParams(location.search).get('dbg') === 'obb'; } catch (e) { this.dbgOBB = false; }
    this._atmo = (settings.atmo === 'dusk' || settings.atmo === 'night') ? settings.atmo : 'day'; // B3 服务器权威
    this._isOwner = !!settings.isOwner;
    this._shotSeq = 0;
    this.cook = null;                     // B7 温雷会话
    this._nadeSeq = 0;                    // P0-2：nid 自增（从 1 起，每局 new Game 即重置）
    this._boomSeen = new Set();           // P0-2：已播放的 (owner,nid) 爆炸，防双爆炸
    this._hpPredictUntil = 0;             // P1-6：dmg 后的本地 HP 预测窗口截止时刻
    this._lowThrow = false;
    this.health = createHealthState(100); // B8 生命/治疗
    this.bodyState = createBodyState();   // v1.3.2 六部位状态（权威 damage 消息驱动）
    this.medicSession = null;
    // B8 8 种治疗物品携带量（与 medics.js 的 carry 上限一致）
    this.medicInventory = { bandage: 4, field_bandage: 3, tourniquet: 2, firstaid: 3, medkit: 2, surgical: 1, splint: 2, painkiller: 2 };
    this.streakState = createStreakState(); // B9 连杀
    this.uavUntil = 0;
    this.matchEndedSrv = false;          // B10 服务端权威结算
    this._nadePool = [];                 // B14 手雷 mesh 对象池
    this._crouchL = 0;
    this._mantle = 0;
    this.preset = (settings.sensProfiles && settings.sensProfiles.preset) || 'realistic';
    this._vmScale = this.preset === 'smooth' ? 0.5 : 0.7; // D10 拟真/流畅：开镜第二相机渲染分辨率倍率
    try { this._opticMag = LS.get('cf_optic', '') === 'acog' ? 3.5 : 1; } catch (e) { this._opticMag = 1; }

    this._initRenderer();
    this._initWorld();
    this._initInput();
    this._initExitBtn();
    this._bindNet();

    this.clock = new THREE.Clock();
    this.posTimer = 0;
    this.stepTimer = 0;
    this._fpsFrames = 0;
    this._fpsTime = 0;
    this._qualityStep = 0;
    this.nades = [];

    // ---- 批次 3（D2/D4/D5/D7/D10）：构造期一次性分配，主循环零每帧分配 ----
    this._dirV = new THREE.Vector3();
    this._endV = new THREE.Vector3();
    this._muzzleV = new THREE.Vector3();
    this._tmpV = new THREE.Vector3();
    this._targets = [];                        // _raycastShot 复用检测列表（不再 concat）
    this._nadePreviewOpts = { gravity: 16 };  // _updateCook 复用，不每帧 new 对象
    this._recoilState = createRecoilState();
    this._recoilOut = { v: 0, h: 0, recoverIn: 0.3, controllable: true };
    this._healthOut = { hp: 0, changed: false, pain: false, fracture: false, bleeding: false, healing: false };
    this._healOut = { progress: 0, done: false, interrupted: false, reason: undefined, item: undefined };
    this._cond = { pain: 0, fracture: false, bleeding: false, healing: false };
    this._condSig = -1;
    // v1.3.2 部位状态：setBodyStatus 复用对象 + 签名去重；bodyEffects 复用 out
    this._bodyOut = createBodyState();
    this._bodySig = -1;
    this._bodyFx = { moveMul: 1, spreadMul: 1, recoilMul: 1, headPain: 0 };
    this._mantleDetail = { t: 0.55 };          // D5 同一对象引用，不每帧 new
    this._mantleAt = -1e9;
    this._medicOnDetail = { on: true, p: 0, item: '' };
    this._medicOffDetail = { on: false, p: 0, item: '' };
    this._netDetail = { loss: 0, level: 'good', ping: 0 };
    this._lossTag = null;
    this._ballAcc = 0;                         // 60Hz 固定步长累加器
    this._flights = [];                        // 曳光飞行队列（预分配对象池）
    for (let i = 0; i < 12; i++) {
      this._flights.push({
        active: false, from: new THREE.Vector3(), to: new THREE.Vector3(),
        muzzle: new THREE.Vector3(), dist: 0, v0: 0, t: 0, tof: 0, leadX: 0, leadZ: 0,
      });
    }
    this._ballisticStep = this._ballisticStep.bind(this);
    // D3 对局时钟 / 目标分（welcome 由服务端权威下发，main.js 传入）
    this.roundEndsAt = settings.roundEndsAt || (Date.now() + 600000);
    this.matchTarget = settings.target || 50;
    this._clockTimer = 0;
    this._lastBL = 0; this._lastGR = 0;
    this.onMatchAction = null;                 // D3 结算按钮回调（main.js 注入）
    this._lowThrowTouch = false;               // D6 触屏上滑低抛标记
    this._matchBound = false;                  // D3 结算面板事件委托只绑一次

    this.lastStateAt = performance.now();
    this._connLostFired = false;
    this.onConnLost = null; // 断线看门狗回调（由 main 注入重连逻辑）
    this.onSync = null;     // 收到服务器全量同步时回调（用于取消重连弹窗）

    // 后台返回恢复：后台标签页的定时器被浏览器节流，可能导致心跳停发/状态断流。
    // 回到前台时立即向服务器请求全量同步，服务器会把被误踢的玩家自动重新入房。
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.net.connected && !this.paused) {
        this.net.send({ t: 'resync' });
        this.net.send({ t: 'ping', v: Math.round(this.net.ping) });
        this.lastStateAt = performance.now() - 3000; // 缩短看门狗判定窗口，尽快自愈
      }
    }, this._sig());

    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  /* P1-13：给 addEventListener 统一附上本局 signal；extra 可带 passive / capture。 */
  _sig(extra) {
    const o = {};
    if (extra) for (const k in extra) o[k] = extra[k];
    if (this._abort) o.signal = this._abort.signal;
    return o;
  }

  // ---------- 初始化 ----------
  _initRenderer() {
    const renderer = new THREE.WebGLRenderer({
      antialias: this.settings.quality !== 'low' && !this.isMobile,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // 电影级色调映射（ACES），提升整体质感
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    // 阴影：桌面端默认开启，移动端仅高画质开启，低画质关闭
    this.useShadows = this.settings.quality === 'high' || (this.settings.quality !== 'low' && !this.isMobile);
    renderer.shadowMap.enabled = this.useShadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.maxPR = this.isMobile ? 1.4 : 2;
    let pr = this.isMobile ? Math.min(devicePixelRatio, 1.1) : Math.min(devicePixelRatio, 1.75);
    if (this.settings.quality === 'low') pr = Math.min(pr, 0.85);
    if (this.settings.quality === 'high') pr = this.maxPR;
    renderer.setPixelRatio(pr);
    this.basePR = pr;
    renderer.setSize(innerWidth, innerHeight);
    document.getElementById('gameCanvasWrap').appendChild(renderer.domElement);
    this.renderer = renderer;

    this.camera = new THREE.PerspectiveCamera(this.settings.fov || 75, innerWidth / innerHeight, 0.08, 400);
    this.camera.rotation.order = 'YXZ';
    this.viewCam = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.01, 3);

    addEventListener('resize', () => {
      this.camera.aspect = viewAspect();
      this.camera.updateProjectionMatrix();
      this.viewCam.aspect = viewAspect();
      this.viewCam.updateProjectionMatrix();
      renderer.setSize(innerWidth, innerHeight);
      this._resizeVmTarget();
      function viewAspect() { return innerWidth / innerHeight; }
    }, this._sig());
    this._initVmTarget();
  }

  // B14 开镜第二相机：仅开镜(ads/scoped)时启用的 0.7x 分辨率离屏渲染目标
  _initVmTarget() {
    try {
      const w = Math.max(2, Math.floor(innerWidth * this.basePR * this._vmScale));
      const h = Math.max(2, Math.floor(innerHeight * this.basePR * this._vmScale));
      this._vmRT = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false,
      });
      this._vmQuadScene = new THREE.Scene();
      this._vmQuadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this._vmQuad = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({ map: this._vmRT.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
      );
      this._vmQuadScene.add(this._vmQuad);
    } catch (e) { this._vmRT = null; }
  }
  _resizeVmTarget() {
    if (!this._vmRT) return;
    const w = Math.max(2, Math.floor(innerWidth * this.basePR * this._vmScale));
    const h = Math.max(2, Math.floor(innerHeight * this.basePR * this._vmScale));
    this._vmRT.setSize(w, h);
  }

  // ---------- D10 第 30 章：拟真/流畅预设真正生效 ----------
  // 流畅档：关阴影、降 DPR、关闭弹孔贴花、粒子/烟雾抽稀、简化瞄具镜片（第二相机 0.5x）。
  // 通过保存/还原 effects 实例方法的运行时包装实现，不改 effects.js（美术只读文件）；
  // 开镜第二相机 try/catch 回退（_vmRT=null）保持不变。
  _applyPreset() {
    const smooth = this.preset === 'smooth';
    const fx = this.effects;
    if (fx && !this._fxOrig) {
      this._fxOrig = { decal: fx.decal, part: fx._spawnPart, smoke: fx._spawnSmoke };
      this._fxPartTick = 0; this._fxSmokeTick = 0;
    }
    if (fx && this._fxOrig) {
      const self = this;
      if (smooth) {
        fx.decal = () => { }; // 关闭弹孔贴花
        const origPart = this._fxOrig.part, origSmoke = this._fxOrig.smoke;
        fx._spawnPart = function (pos, color, size, speed, spread, life, grav, drag, grow) {
          self._fxPartTick ^= 1;
          if (self._fxPartTick) origPart.call(fx, pos, color, size, speed, spread, life, grav, drag, grow);
        };
        fx._spawnSmoke = function (pos, color, size, life, vy, grow) {
          self._fxSmokeTick ^= 1;
          if (self._fxSmokeTick) origSmoke.call(fx, pos, color, size, life, vy, grow);
        };
      } else {
        fx.decal = this._fxOrig.decal;
        fx._spawnPart = this._fxOrig.part;
        fx._spawnSmoke = this._fxOrig.smoke;
      }
    }
    if (this.renderer) {
      this.renderer.shadowMap.enabled = smooth ? false : this.useShadows;
      this.renderer.setPixelRatio(smooth ? Math.min(this.basePR, 1) : this.basePR);
      this.renderer.setSize(innerWidth, innerHeight);
    }
    this._vmScale = smooth ? 0.5 : 0.7;
    this._resizeVmTarget();
  }
  applyPreset(preset) {
    this.preset = preset === 'smooth' ? 'smooth' : 'realistic';
    this._applyPreset();
  }

  _initWorld() {
    const scene = new THREE.Scene();
    this.scene = scene;
    const q = this.settings.quality === 'auto' ? (this.isMobile ? 'low' : 'med') : this.settings.quality;
    this.quality = q;
    const { colliders, solidMeshes, sea, sun, hemi, ambient, lampMat } = buildMap(scene, q, this.useShadows);
    // B3 氛围由 welcome.atmo 决定（对局内锁定）；lights 全量传入供 applyTime 三套调色
    applyTime(scene, this._atmo, { sun, hemi, sea, ambient, lampMat });
    this._lights = { sun, hemi, sea, ambient, lampMat };
    this.physics = new PhysicsWorld(colliders);
    this.solidMeshes = solidMeshes;
    this.sea = sea;
    this.effects = new Effects(scene);
    // B7 抛物线预览障碍判定（OBB 世界→局部 R(-yaw)，与 physics.js 一致）
    this.effects.setNadeObstacles((x, y, z) => {
      if (y <= 0.12) return true;
      for (const c of this.physics.colliders) {
        if (y < c.y0 || y > c.y1) continue;
        const dx = x - c.x, dz = z - c.z;
        if (Math.abs(dx * c.cos - dz * c.sin) < c.hw && Math.abs(dx * c.sin + dz * c.cos) < c.hd) return true;
      }
      return false;
    });
    // B1 调试：可视化所有 OBB 线框与朝向箭头（?dbg=obb 或 F3 切换）
    if (this.dbgOBB) this._buildOBBDebug(colliders);
    // B14 / D10 第 30 章：拟真/流畅预设集中应用（阴影 / DPR / 弹孔贴花 / 粒子 / 镜片分辨率）
    this._applyPreset();
    // 枪口动态点光源（开火瞬间照亮周围）
    this.muzzleLight = new THREE.PointLight(0xffc888, 0, 12, 2);
    scene.add(this.muzzleLight);
    this.audio = new AudioFX();
    this.audio.setVolume(this.settings.volume ?? 0.8);
    this.remote = new RemotePlayers(scene, this.physics);
    this.remote.myId = this.myId;
    // 远端玩家开火时在其枪口位置闪光
    this.remote.onMuzzle = (p) => this.effects.muzzle(p);
    this.weapons = new WeaponSystem();
    this.viewmodel = buildViewModel();
    this.viewScene = new THREE.Scene();
    this.viewScene.add(new THREE.HemisphereLight(0xdfe8f0, 0x444444, 1.1));
    const vl = new THREE.DirectionalLight(0xffffff, 0.8);
    vl.position.set(1, 2, 1);
    this.viewScene.add(vl);
    this.viewScene.add(this.viewmodel.root);
    const vm = this.viewmodel; if (vm.env) this.viewScene.environment = vm.env;

    // 本地玩家
    this.body = {
      x: 0, y: 1, z: 36, vx: 0, vz: 0, vy: 0,
      crouch: false, grounded: true, height: 1.7, radius: 0.42,
      world: this.physics,
    };
    this.yaw = 0; this.pitch = 0;
    this.hp = 100; this.armor = 100;
    this.walking = false;

    this.hud = new HUD({ isMobile: this.isMobile });
    this.hud.show(true);
    this.hud.setCrosshairSpread(8);
    this._scopeHudOn = null;     // v1.3.1 T2：开镜 HUD 幂等状态（null/on/off/dead/pause）
    this._medicWheelOpen = false; // v1.3.1 T3：治疗轮盘开合标志（toggle 用）
    if (this.isMobile) {
      this.touch = new TouchControls({ onAction: (a) => this.onTouchAction(a) });
      this.touch.setEnabled(true);
    }

    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = 300;
    this.raycaster.camera = this.camera; // Sprite 安全网：即使误入 Sprite 也不会抛异常
    this._v1 = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._v3 = new THREE.Vector3();
    this._ray = new THREE.Ray();
    this._m4 = new THREE.Matrix4();
    // 手雷共享几何/材质（对象复用，避免每次投掷 new）
    this._nadeGeo = new THREE.SphereGeometry(0.09, 8, 7);
    this._nadeMat = new THREE.MeshLambertMaterial({ color: 0x3a5a34 });
    // 手雷碰撞探测复用体（避免每帧 new 对象）
    this._nadeBody = { x: 0, z: 0, y: 0, height: 0.12, radius: 0.12 };
    this._initTouchLowThrow(); // D6 触屏上滑低抛（touch.js 创建的按钮此刻已存在）
  }

  _initInput() {
    this.keys = {};
    this.mouseDown = false;
    this.rightDown = false;
    this._lockAt = 0; // 指针锁定时间：用于过滤锁定瞬间的合成位移事件（防甩头）
    document.addEventListener('keydown', (e) => {
      if (this.hud.chatOpen) {
        if (e.key === 'Enter') { this._sendChat(); e.preventDefault(); }
        if (e.key === 'Escape') { this.hud.closeChat(); this._lockPointer(); e.preventDefault(); }
        return;
      }
      // P1-3：按 action 反查当前绑定 code，归一化到默认 code 后交给既有 _handleKey switch；
      // this.keys 仍以真实 e.code 为键，输入层（_updateLocal）按 action 反查读取 → 改 W→↑ 生效。
      const code = this._canonicalCode(e.code);
      if (['Tab', 'Space'].includes(code)) e.preventDefault();
      this.keys[e.code] = true;
      this._handleKey(code);
    }, this._sig());
    document.addEventListener('keyup', (e) => {
      this.keys[e.code] = false;
      const code = this._canonicalCode(e.code); // P1-3：温雷/低抛松手跟随重绑定
      if (code === 'KeyG') this._releaseCook();      // B7 松手抛出（温雷）
      if (code === 'KeyV') this._lowThrow = false;   // B7 低抛滚地标记
    }, this._sig());

    const cvs = this.renderer.domElement;
    cvs.addEventListener('mousedown', (e) => {
      if (this.isMobile) return;
      if (!this._locked()) { this._lockPointer(); return; }
      if (e.button === 0) this.mouseDown = true;
      if (e.button === 2) {
        this.rightDown = true;
        // D6 定夺：手雷在手（含温雷）时右键 = 低抛；其它武器右键 = 开镜 / 狙击镜 / 刀重击
        if (this.cook || this.weapons.wid === 'grenade') {
          this._lowThrow = true;
          if (this.cook) this.cook.low = true;
          else this._throwGrenade({ low: true });
        } else {
          const w = this.weapons.weapon;
          if (w.melee) { this._melee(true); }
          else if (w.scope) this._scopeToggle();
          else this.weapons.setAds(true); // 机瞄开镜（AK/M4/MP5）
        }
      }
    }, this._sig());
    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      if (e.button === 2) { this.rightDown = false; this._lowThrow = false; this.weapons.setAds(false); }
    }, this._sig());
    document.addEventListener('contextmenu', (e) => e.preventDefault(), this._sig());
    document.addEventListener('mousemove', (e) => {
      if (!this._locked() || this.paused) return;
      // 过滤指针锁定瞬间的合成位移：锁定后 200ms 内的事件，或单帧超大位移，均忽略
      if (performance.now() - this._lockAt < 200) return;
      if (Math.abs(e.movementX) > 300 || Math.abs(e.movementY) > 300) return;
      this._applyLook(e.movementX, e.movementY);
    }, this._sig());
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) this._lockAt = performance.now();
    }, this._sig());
    document.addEventListener('wheel', (e) => {
      if (!this._locked()) return;
      this.weapons.next();
      this.audio.ui();
    }, this._sig({ passive: true }));
    document.addEventListener('pointerlockchange', () => {
      if (!this._locked() && !this.isMobile && !this.hud.chatOpen && !this.paused && this.running) {
        this.onPause && this.onPause();
      }
    }, this._sig());
  }

  _locked() { return this.isMobile || document.pointerLockElement === this.renderer.domElement; }
  _lockPointer() {
    if (!this.isMobile && this.running && !this.paused) {
      this.renderer.domElement.requestPointerLock && this.renderer.domElement.requestPointerLock();
    }
  }

  // 对局内"退出对局"HUD 按钮（键鼠 + 触屏共用，点击回大厅）
  _initExitBtn() {
    const btn = document.createElement('button');
    btn.id = 'exitMatchBtn';
    btn.textContent = '退出对局';
    btn.addEventListener('click', (e) => { e.stopPropagation(); this.onExitMatch && this.onExitMatch(); }, this._sig());
    document.body.appendChild(btn);
    this._exitBtn = btn;
  }

  /* ---------- P1-3 键位重绑定 / P1-5 结算期冻结（只读契约内状态） ---------- */
  _keys() { return (HudLayout && HudLayout._raw && HudLayout._raw.keys) || DEFAULT_KEYS; }
  /* 按 action 反查「当前绑定 code」读 this.keys；存档结构不变，缺项回退默认键。 */
  _key(action) { return actionCode(action, this._keys()); }
  /* 把任意按下的 code 归一化到该 action 的默认 code，使既有 _handleKey switch 不改结构即可响应重绑定。 */
  _canonicalCode(code) { return canonicalCode(code, this._keys()); }
  /* 结算期冻结：T3 提升 #matchEnd/#scoreboard 层级但保持 id 不变，这里只读显示态。 */
  _matchUIVisible() {
    return isMatchUIVisible(document.getElementById('matchEnd'), document.getElementById('scoreboard'));
  }

  _handleKey(code) {
    if (this.dead || this.paused) {
      if (code === 'Tab') this._toggleScoreboard();
      return;
    }
    // P1-5：结算面板/计分板显示期间冻结战斗动作，仅保留计分板/聊天/调试键
    if (this._matchUIVisible() && !['Tab', 'Enter', 'Escape', 'F3'].includes(code)) return;
    switch (code) {
      case 'Digit1': this.weapons.switchSlot(1) && this.audio.ui(); break;
      case 'Digit2': this.weapons.switchSlot(2) && this.audio.ui(); break;
      case 'Digit3': this.weapons.switchSlot(3) && this.audio.ui(); break;
      case 'Digit4': if (this.weapons.switchSlot(4)) this.audio.ui(); else this.hud.center('手雷已用完', 1); break;
      case 'KeyQ': this.weapons.next() && this.audio.ui(); break;
      case 'KeyR': if (!this._medicWheelOpen && this.weapons.startReload()) this.audio.reload(); break; // v1.3.1 T3：轮盘打开冻结换弹
      case 'KeyF': {
        // AWM：高倍开镜；其他枪：机瞄开镜切换
        if (this.weapons.weapon.scope) this._scopeToggle();
        else this.weapons.setAds(!this.weapons.ads);
        break;
      }
      case 'KeyG': this._startCook(); break;               // B7 长按温雷 / 轻点标准抛投
      case 'KeyV': this._lowThrow = true; break;           // B7 副键低抛滚地
      case 'Digit5': this._openMedicWheel(); break;         // D4 数字键 5 -> 治疗轮盘
      case 'Digit6': this._openMedicWheel(); break;         // D4 数字键 6 -> 治疗轮盘
      case 'KeyM': this._activateStreak(); break;          // B9 连杀奖励激活
      case 'F3': this.dbgOBB = !this.dbgOBB; this._toggleOBBDebug(); break; // B1 OBB 调试
      case 'Enter': this.hud.openChat(); break;
      case 'Tab': this._toggleScoreboard(); break;
      case 'Space': this._jumpQueued = performance.now(); break;
    }
  }

  _toggleScoreboard() {
    const sb = this.hud.el.scoreboard;
    if (sb.classList.contains('hidden')) { this._updateScoreboard(); sb.classList.remove('hidden'); }
    else sb.classList.add('hidden');
  }

  onTouchAction(a) {
    // P1-5：结算期冻结战斗动作；计分板 / 暂停 / 布局入口仍可操作
    if (this._matchUIVisible() && !['scoreToggle', 'pause', 'layout'].includes(a)) return;
    switch (a) {
      case 'jump': this._jumpQueued = performance.now(); break;
      case 'crouchToggle': this.body.crouch = !this.body.crouch; this.body.crouchHold = this.body.crouch; break;
      case 'reload': if (!this._medicWheelOpen && this.weapons.startReload()) this.audio.reload(); break; // v1.3.1 T3：轮盘打开冻结换弹
      case 'grenade': this._throwGrenade({ low: this._lowThrowTouch }); this._lowThrowTouch = false; break; // D6 触屏上滑低抛
      case 'nextWeapon': this.weapons.next() && this.audio.ui(); break;
      case 'scope': {
        // AWM：高倍开镜；其他枪：机瞄开镜切换（移动端按钮）
        if (this.weapons.weapon.scope) this._scopeToggle();
        else this.weapons.setAds(!this.weapons.ads);
        break;
      }
      case 'scoreToggle': this._toggleScoreboard(); break;
      case 'pause': this.onPause && this.onPause(); break;
      // ---- v1.3.0 新增触屏动作（美术 touch.js 已定义；不接线的也不报错） ----
      case 'fireStart': case 'fireEnd': break;            // touch.js 已维护 input.fire
      case 'cookNade': this._startCook(); break;          // B7 温雷开始
      case 'cookRelease': {                               // D6 上滑低抛 + 温雷松手投出
        if (this._lowThrowTouch && this.cook) this.cook.low = true;
        this._lowThrowTouch = false;
        this._releaseCook();
        break;
      }
      case 'melee': this._melee(false); break;
      case 'medic': this._openMedicWheel(); break;        // D4 触屏 medic -> 治疗轮盘
      case 'prone': this.body.prone = !this.body.prone; break;
      case 'sprint': this.sprint = !this.sprint; break;   // B11 冲刺
      case 'streak': this._activateStreak(); break;       // B9 连杀奖励
      case 'quickCmd': this.hud.center('需要支援', 1.2); break;
      case 'layout': break;                              // 由 touch.js / HudLayout 本地自处理
      default: break;
    }
  }

  _jump() {
    // v1.3.2 腿部骨折禁跳（并入部位效果；无部位骨折时维持原逻辑）
    if (this.bodyState.lLeg === 'fracture' || this.bodyState.rLeg === 'fracture') return;
    const boosted = this.body.crouch;
    this.body.vy = boosted ? MOVE.jumpVLow : MOVE.jumpV;
    this.body.grounded = false;
    this._lastGroundMs = 0; // 消耗土狼时间
    this.audio.jump();
  }

  _applyLook(dx, dy, scale) {
    const ws = this.weapons;
    const sp = this.settings.sensProfiles || {};
    const adv = sp.adv || {};
    // B5 分段独立：狙击倍率 / 3.5× 开镜 / 1× 开镜 / 腰射 / 触屏视角
    let base;
    if (ws.scoped) base = sp.sniper || 6;
    else if (ws.ads) base = this._opticMag >= 3 ? (sp.ads35 || 5) : (sp.ads1x || 6);
    else base = (scale && scale > 1) ? (sp.touch || 6) : (sp.hip || this.settings.sensitivity || 6);
    const h = adv.on ? (adv.h || base) : base;
    const v = adv.on ? (adv.v || base) : base;
    // 归一化：默认 6.00 手感 ≈ 旧 1.00（旧系数 0.0022），最低 3.00 由滑杆保证
    const K = 0.0022 / 6;
    let sx = dx * h * K * (scale || 1);
    let sy = dy * v * K * (scale || 1);
    if (adv.curve === 'exp') { sx *= 1 + Math.abs(dx) * 0.002; sy *= 1 + Math.abs(dy) * 0.002; }
    if (adv.invertY) sy = -sy;
    const adsMul = ws.scoped ? 0.45 : (ws.ads ? 0.72 : 1);
    this.yaw -= sx * adsMul;
    this.pitch -= sy * adsMul;
    this.pitch = Math.max(-1.53, Math.min(1.53, this.pitch));
  }

  _scopeToggle() {
    const on = this.weapons.toggleScope();
    this.hud.setScope(on);
    this.hud.hideCrosshair(on);
  }

  // v1.3.1 T2：开镜 HUD 统一接线（每帧幂等调用，状态变化才写 DOM）。
  // 收敛 ads / scoped 两路（AWM scoped 与 AK/M4/MP5 机瞄 ads 均覆盖）；
  // 死亡/暂停时复位镜内 overlay 并藏准星，复活由 _doSpawn hideCrosshair(false) + 回 'off' 双保险。
  // optic 配置（cf_optic）由 ui.js 处理，此处不读。
  _syncScopeHud() {
    const ws = this.weapons;
    let state;
    if (this.dead) state = 'dead';
    else if (this.paused) state = 'pause';
    else state = (ws.ads || ws.scoped) ? 'on' : 'off';
    if (state === this._scopeHudOn) return;
    this._scopeHudOn = state;
    this.hud.setScope(state === 'on');
    this.hud.hideCrosshair(state !== 'off');
  }

  // ---------- 网络事件 ----------
  _bindNet() {
    const n = this.net;
    n.on('state', (m) => {
      this.lastStateAt = performance.now();
      this.remote.pushSnapshot(m);
      const me = m.ps.find(a => a[0] === this.myId);
      if (me) {
        // P1-6：服务端权威 HP 全量接受（含脱战回血上调），只在 dmg 后的 250ms 预测窗口内
        // 暂缓上调，避免 15Hz 旧快照把刚扣的血回弹；死亡一律以服务端为准。
        this.hp = reconcileHp(this.hp, me[6], this.dead, performance.now(), this._hpPredictUntil);
        if (me[7] && !this.dead) {
          // 服务器判定死亡（兜底）
          this.dead = true;
          this.deathTimer = 3.0;
          this.hud.hideCrosshair(true);
          this.hud.setScope(false);
          this.weapons.scoped = false;
          this.weapons.ads = false;   // v1.3.1 T2：死亡清 ads，防止复活后残留机瞄状态
          this._closeMedicWheel();    // v1.3.1 T3：死亡收起治疗轮盘
          this._resetBodyState();     // v1.3.2 死亡重置部位状态
          this.mouseDown = false;
          this.hud.respawn('<div class="respTitle">你被击杀了</div><div class="respSub">即将重生…</div>');
        }
        if (this.armor > 100 || (this.hp > this.armor && me[6] >= 100)) this.armor = 100;
      }
    });
    n.on('pong', (m) => {
      this.net.reportPong(m);              // D7：pong 带序号 s，统计丢包率
      this.hud.setPing(Math.round(this.net.ping));
      this._applyNetHud();                // D7：丢包率黄/红警示（ui.js 之外 DOM 注入）
    });
    n.on('shot', (m) => {
      // 远端开火动画（后坐/挥刀）——即时播放，不等快照
      this.remote.playFire(m.id, m.w === 'knife');
      const o = this._v1.set(m.o[0], m.o[1], m.o[2]);
      const d = this._v2.set(m.d[0], m.d[1], m.d[2]).normalize();
      const w = WEAPONS[m.w];
      const end = this._v3.copy(o).addScaledVector(d, w && w.range ? Math.min(w.range, 60) : 60);
      this.effects.tracer(o, end);
      this.effects.muzzle(o);
      const dist = o.distanceTo(this.camera.position);
      if (w) this.audio.shot(w.sound, dist);
      if (this.muzzleLight) { this.muzzleLight.position.copy(o); this.muzzleLight.intensity = 2.5; }
    });
    n.on('grenade', (m) => {
      this._spawnNade(
        this._v1.set(m.o[0], m.o[1], m.o[2]),
        this._v2.set(m.v[0], m.v[1], m.v[2]),
        (m.fuse || 2800) / 1000, m.id, false, m.nid
      );
    });
    n.on('boom', (m) => {
      // P0-2 §2.2：按 (owner,nid) 把本地已登记实体对齐到服务端权威坐标后移除，
      // 避免「本地炸 A 点、服务端 R1 钳制后炸 B 点」的视觉/伤害错位。
      for (let i = this.nades.length - 1; i >= 0; i--) {
        const q = this.nades[i];
        if ((m.nid === undefined || q.nid === m.nid) &&
            (m.id === undefined || String(q.from) === String(m.id))) {
          q.p.set(m.x, m.y, m.z);
          q.mesh.position.copy(q.p);
          q.mesh.visible = false;
          this._nadePool.push(q.mesh);
          this.nades.splice(i, 1);
        }
      }
      // 服务端广播已 exclude 上报者自己；_boomSeen 兜住「本地 fuse 先到 / 广播后到」的双爆炸。
      const key = boomKey(m.id, m.nid);
      if (String(m.id) === String(this.myId) || this._boomSeen.has(key)) return;
      this._boomSeen.add(key);
      if (this._boomSeen.size > 256) this._boomSeen.clear(); // 一局内上限，防异常增长
      const p = this._v1.set(m.x, m.y, m.z);
      this.effects.explode(p);
      const dist = p.distanceTo(this.camera.position);
      this.audio.explode(dist);
      if (dist < 10) this.shake = Math.max(this.shake, 0.5 * (1 - dist / 10));
      this.hud.explosionFlash(Math.max(0.25, 1 - dist / 12)); // D6 爆炸白噪/色差
    });
    n.on('dmg', (m) => {
      this.hp = m.hp; this.armor = Math.max(0, this.armor - Math.round(m.amt * 0.5));
      this._hpPredictUntil = performance.now() + 250; // P1-6：短暂屏蔽旧快照的血量上调回弹
      this.hud.setHealth(this.hp, this.armor);
      this.audio.hurt();
      // B8 同步服务端权威状态：流血 / 骨折 / 疼痛，打断治疗与回血
      this.health.hp = this.hp;
      if (m.bleed) this.health.bleeding = true;
      if (m.frac) this.health.fracture = true;
      // v1.3.2 部位伤害（权威下发 part；旧服务器无 part 时本地加权随机兜底）
      applyBodyDamage(this.bodyState, m.part || pickBodyPart(false), m.amt, false);
      this._syncBodyStatus();
      // v1.3.2 受伤产生疼痛（伤害 ≥10；止痛药压制期内无效）
      inflictPain(this.health, this.health.now, m.amt);
      markCombat(this.health, this.health.now);
      if (this.medicSession) this._cancelMedic('受击中断');
      this.hud.damageNumber(m.amt, false);
      const dx = m.x - this.body.x, dz = m.z - this.body.z;
      const worldAngle = Math.atan2(dx, -dz);
      const rel = worldAngle - this.yaw;
      this.hud.damageFrom(-rel);
      this.shake = Math.max(this.shake, 0.12);
      this._updateCondition(); // D4：受击疼痛 + 四态即时更新
    });
    n.on('hitev', (m) => { if (m.v !== this.myId) this.remote.flashHit(m.v); });
    n.on('kill', (m) => {
      // 即时死亡标记：不等 15Hz 快照，立刻播放倒地动画
      if (m.v !== this.myId) this.remote.markDead(m.v);
      const p = this.lastStatePlayers;
      const kn = m.kname, vn = m.vname;
      const kf = p.find(x => x.id === m.k), vf = p.find(x => x.id === m.v);
      this.hud.killMsg(kn, m.w, vn, m.hs, kf && kf.team, vf && vf.team);
      if (m.v === this.myId) {
        this.dead = true;
        this.deathTimer = 3.0;
        this.audio.death();
        this.hud.respawn(`<div class="respTitle">你被 <b>${kn}</b> 击杀了</div><div class="respSub">3 秒后重生…</div>`);
        this.hud.hideCrosshair(true);
        this.hud.setScope(false);
        this.weapons.scoped = false;
        this.weapons.ads = false;   // v1.3.1 T2：死亡清 ads，防止复活后残留机瞄状态
        this._closeMedicWheel();    // v1.3.1 T3：死亡收起治疗轮盘
        this._resetBodyState();     // v1.3.2 死亡重置部位状态
        this.mouseDown = false;
      } else if (m.k === this.myId) {
        this.audio.killConfirm();
        // B16 零 emoji：纯文字提示，爆头 SVG 由 ui.js killMsg(icon('headshot')) 呈现
        this.hud.center(m.hs ? '爆头击杀' : '击杀 +1', 1.4);
        this.hud.setKillConfirm();
        this.hud.damageNumber(100, !!m.hs);
      }
    });
    n.on('spawn', (m) => this._doSpawn(m.x, m.y, m.z));
    n.on('respawn', (m) => this.remote.handleRespawn(m.id));
    n.on('join', (m) => { this.remote.handleJoin(m.p); this.hud.chat('系统', `${m.p.name} 加入了战场`); });
    n.on('leave', (m) => this.remote.handleLeave(m.id));
    n.on('sync', (m) => {
      // 全量同步（后台返回/重连后）：按服务器最新列表重建远端玩家，无需刷新页面
      this.lastStateAt = performance.now();
      if (m.id !== this.myId) this.myId = m.id;
      this.remote.myId = this.myId;
      this.remote.buffer.length = 0;
      const ids = new Set(m.players.map(p => p.id));
      for (const id of [...this.remote.players.keys()]) if (!ids.has(id)) this.remote.handleLeave(id);
      for (const p of m.players) if (!this.remote.players.has(p.id)) this.remote.handleJoin(p);
      this.onSync && this.onSync();
    });
    n.on('chat', (m) => this.hud.chat(m.from, m.text));
    n.on('welcome', (m) => { /* 已在 main 处理 */ });
    n.on('dissolve', (m) => { this.onDissolve && this.onDissolve(m); });
    // ---- v1.3.0 新增服务端消息 ----
    n.on('atmo', (m) => this._reapplyAtmo(m.atmo));                                   // B3 房主切换全服重刷
    n.on('matchEnd', (m) => this._onMatchEnd(m));                                     // B10 服务端权威结算
    n.on('newRound', (m) => {
      this.matchEndedSrv = false; this.matchEnded = false;
      if (m && m.roundEndsAt) this.roundEndsAt = m.roundEndsAt;
      if (m && m.target) this.matchTarget = m.target;
      const ps = this.lastStatePlayers;
      this.matchBaseline = {
        BL: ps.filter(p => p.team === 'BL').reduce((s, p) => s + p.kills, 0),
        GR: ps.filter(p => p.team === 'GR').reduce((s, p) => s + p.kills, 0),
      };
      this.hud.matchEndHide(); this.hud.setUAV(false); this.hud.center('新一局开始', 2);
      this.effects.clearAirstrikeMarks();
    });
    n.on('streakState', (m) => {                                                       // B9/D1
      if (m.id !== this.myId) return;
      this.streakState.streak = m.streak;
      const def = STREAKS[tierFor(m.streak)];
      this.hud.setStreak(m.streak, m.next || 3, def ? def.icon : null);
    });
    n.on('streakUnlock', (m) => {                                                      // D1 HUD 横幅
      if (m.id !== this.myId) return;
      const def = STREAKS[m.tier] || {};
      this.hud.showStreakBanner({ tier: m.tier, name: def.name, icon: def.icon });
      this.hud.center('连杀奖励解锁 · ' + (def.name || ''), 2);
    });
    n.on('uav', (m) => {                                                               // D1 setUAV 接线
      const on = !!m.on;
      this.uavUntil = on ? (m.until || Date.now() + 12000) : 0;
      this.hud.setUAV(on);
    });
    n.on('streakFire', (m) => { this.hud.center((m.by || '') + ' 呼叫 ' + ((STREAKS[m.tier] || {}).name || '支援'), 2); });
    // ---- D1 连杀实体表现（服务器权威广播，客户端仅表现） ----
    n.on('streakEntity', (m) => {
      if (m.kind === 'bomber') this.effects.showBomber(m.x, m.z);
      else if (m.kind === 'airdrop') this.effects.showAirdrop(m.x, m.z);
      else if (m.kind === 'heli') this.effects.showHelicopter(m.x, m.z);
    });
    n.on('streakMark', (m) => { if (m.valid !== false) this.effects.showAirstrikeMark(m.x, m.z, m.r); });
    n.on('streakMarkClear', () => this.effects.clearAirstrikeMarks());
    n.on('streakClear', () => this.effects.clearAirstrikeMarks());
    n.on('streakBoom', (m) => {
      const p = this._v1.set(m.x, m.y !== undefined ? m.y : 0.2, m.z);
      this.effects.explode(p);
      const dist = Math.hypot(m.x - this.camera.position.x, m.z - this.camera.position.z);
      this.audio.explode(dist);
      this.hud.explosionFlash(0.7);
      this.shake = Math.max(this.shake, 0.35);
    });
    n.on('streakHeliFire', (m) => { this.effects.impact(this._v1.set(m.x, 0.6, m.z)); });
    n.on('streakPickup', (m) => { if (m.by === this.myId) this.hud.center('空投补给已送达', 1.2); });
    n.on('streakSupply', (m) => {                                                       // D1 补给同步
      if (m.loot === 'medkit') this.medicInventory.medkit = (this.medicInventory.medkit || 0) + 1;
      else if (m.loot === 'grenade') this.weapons.ammo.grenade.count += 1;
      else if (m.loot === 'armor') this.armor = m.armor || Math.min(150, this.armor + 50);
      this.hud.center('获得空投补给', 1.5);
      this.hud.setHealth(this.hp, this.armor);
    });
    n.on('healOk', (m) => { this.hp = m.hp; this.health.hp = m.hp; this.hud.setHealth(this.hp, this.armor); this._updateCondition(); });
    n.on('healed', (m) => { if (m.id !== this.myId) this.hud.center('队友完成治疗', 1); });
  }

  _sendChat() {
    const input = document.getElementById('chatInput');
    if (!input) return;
    const text = input.value.trim();
    this.hud.closeChat();
    this._lockPointer();
    if (text) this.net.send({ t: 'chat', text });
  }

  _doSpawn(x, y, z) {
    this.body.x = x; this.body.y = y; this.body.z = z;
    this.body.vx = this.body.vz = this.body.vy = 0;
    this.yaw = Math.atan2(x, z);
    this.pitch = 0;
    this.hp = 100; this.armor = 100;
    this.dead = false;
    this.hud.respawn('');
    this.hud.setHealth(100, 100);
    this.hud.hideCrosshair(false);
    this.weapons.reset(this.weapons.primary);
    // B8/B9/B7 重生重置
    this.health = createHealthState(100);
    this._resetBodyState(); // v1.3.2 部位状态全部复位 'ok'
    this.streakState = createStreakState();
    this.hud.setStreak(0, 3, null);
    this.cook = null; this.medicSession = null;
    this.hud.setCookProgress(0, false);
    this.hud.setReloadProgress({ on: false, p: 0 });
    this.effects.hideNadePreview();
    this._lockPointer();
  }

  // ---------- 射击 ----------
  _currentSpread() {
    const w = this.weapons.weapon;
    const moving = Math.hypot(this.body.vx, this.body.vz) > 1.5;
    let s = this.weapons.spread(w, moving, this.body.crouch, this.weapons.scoped, this.weapons.ads);
    if (!this.body.grounded) s *= 1.6; // B6/B11 静止<移动<跳跃，跳跃惩罚可感知但克制
    s *= bodyEffects(this.bodyState, this._bodyFx).spreadMul; // v1.3.2 手臂骨折散布 ×1.5
    return s;
  }

  _raycastShot(dirV) {
    // D10：复用检测列表，不再每帧 concat 新数组
    const remoteGroups = this.remote.hitMeshes();
    const t = this._targets;
    t.length = 0;
    for (let i = 0; i < this.solidMeshes.length; i++) t.push(this.solidMeshes[i]);
    if (remoteGroups) for (let i = 0; i < remoteGroups.length; i++) t.push(remoteGroups[i]);
    this.raycaster.set(this.camera.position, dirV);
    const hits = this.raycaster.intersectObjects(t, true);
    return hits.length ? hits[0] : null;
  }

  _muzzleWorld() {
    const forward = this._v1.set(0, 0, -1).applyEuler(this.camera.rotation);
    const right = this._v2.set(1, 0, 0).applyEuler(this.camera.rotation);
    const m = this._muzzleV.copy(this.camera.position).addScaledVector(forward, 0.5)
      .addScaledVector(right, 0.16);
    m.y -= 0.12;
    return m; // 复用向量，调用方不得长期持有
  }

  // D2：命中可穿透材质（木板/薄铁皮/甲板）后，沿射线对后方敌方玩家造成 40% 衰减伤害
  _penetrationHit(origin, dir, mat, w, maxDist) {
    const pf = penetrationFactor(mat);
    if (!(pf > 0 && pf < 1)) return;
    let best = null, bestT = Infinity;
    for (const p of this.lastStatePlayers) {
      if (p.dead || (this.myTeam && p.team === this.myTeam)) continue;
      const px = p.x - origin.x, py = (p.y + 0.9) - origin.y, pz = p.z - origin.z;
      const t = px * dir.x + py * dir.y + pz * dir.z; // 射线投影距离
      if (t <= 0.1 || t > maxDist || t >= bestT) continue;
      const cx = origin.x + dir.x * t, cy = origin.y + dir.y * t, cz = origin.z + dir.z * t;
      if (Math.hypot(p.x - cx, (p.y + 0.9) - cy, p.z - cz) < 0.55) { best = p; bestT = t; }
    }
    if (!best) return;
    const dmg = damageAfterPenetration(Math.round(w.dmg * distanceFalloff(bestT, w)), mat);
    this.hud.hitmarker(false); this.audio.hitmark();
    this.net.send({ t: 'hit', tg: best.id, dmg, hs: false, w: w.id, pen: mat, seq: ++this._shotSeq });
  }

  _fireWeapon(dt) {
    const ws = this.weapons;
    const w = ws.weapon;
    // v1.3.1 T3：轮盘打开期间冻结开火（含手雷投掷）；移动与视角不受影响
    // P1-5：结算面板/计分板显示期间同样冻结开火
    if (this.dead || this._medicWheelOpen || this._matchUIVisible() || ws.state !== 'idle') return;
    const firing = this.mouseDown || this.touchInputFire();
    // B7 温雷握持中 / 手雷槽：统一走投掷逻辑，避免 tryFire 与 _throwGrenade 重复扣弹、重复改状态
    if (this.cook) return;
    if (ws.wid === 'grenade') {
      if (firing && ws.ammo.grenade.count > 0) this._throwGrenade({ low: this._lowThrowTouch });
      return;
    }

    const res = ws.tryFire(dt, firing, this.rightDown);
    if (res.dry) { this.audio.dryFire(); if (!this.isMobile) this.weapons.startReload(); return; }
    if (res.melee) { this._melee(res.melee.heavy); return; }
    if (!res.fired) return;

    // D2 弹道：复用向量，零每帧分配
    const spread = this._currentSpread();
    const dir = this._dirV.set(0, 0, -1).applyEuler(this.camera.rotation);
    const v0 = BALLISTICS.MUZZLE_VEL[w.id] || 800;
    if (v0 > 0) { const look = Math.min(w.range || 120, 120); dir.y += dropDirY(look, v0); dir.normalize(); }
    if (spread > 0) {
      dir.x += (Math.random() - 0.5) * 2 * spread;
      dir.y += (Math.random() - 0.5) * 2 * spread;
      dir.z += (Math.random() - 0.5) * 2 * spread;
      dir.normalize();
    }
    const hit = this._raycastShot(dir);
    const muzzle = this._muzzleWorld();
    const maxDist = w.range || 200;
    const end = this._endV;
    if (hit) end.copy(hit.point);
    else end.copy(this.camera.position).addScaledVector(dir, maxDist);
    const shotDist = hit ? hit.distance : maxDist;
    const tof = timeOfFlight(shotDist, v0); // 飞行时间（远距移动目标需提前量）

    // 远距提前量：按典型横移速度与飞行时间预测曳光终点偏移（视觉提示）
    let leadX = 0, leadZ = 0;
    if (shotDist > 45) {
      const rv = this._tmpV.set(1, 0, 0).applyEuler(this.camera.rotation);
      leadX = rv.x * 2.5 * tof; leadZ = rv.z * 2.5 * tof;
    }
    this._queueTracer(muzzle, end, muzzle, shotDist, v0, leadX, leadZ); // 枪口焰立即 / 曳光按 tof 延迟
    if (this.muzzleLight) {
      this.muzzleLight.position.copy(muzzle);
      this.muzzleLight.intensity = 3;
    }
    this.audio.shot(w.sound, 0);
    // v1.3.2 手臂骨折后坐 ×1.3（仅视觉/手感层；权威数值 recoilStep 不变，服务端校验不受影响）
    const preRP = ws.recoilPitch, preRY = ws.recoilYaw;
    ws.addRecoil(w, ws.scoped, ws.ads); // 美术层视觉后坐（权威数值另由 ballistics 提供）
    const recoilMul = bodyEffects(this.bodyState, this._bodyFx).recoilMul;
    if (recoilMul !== 1) {
      ws.recoilPitch = preRP + (ws.recoilPitch - preRP) * recoilMul;
      ws.recoilYaw = preRY + (ws.recoilYaw - preRY) * recoilMul;
    }
    this.shake = Math.max(this.shake, w.id === 'awm' ? 0.25 : 0.05);
    this.hud.setCrosshairSpread(8 + spread * 900 * (ws.ads ? 0.55 : 1));

    // D2：后坐权威数值（四枪独立 / 连发累积 / 蹲趴开镜修正）随 shot 上报，服务端可校验
    const ri = nextRecoilIndex(this._recoilState);
    const rc = recoilStep(w.id, ri, { crouch: this.body.crouch, prone: this.body.prone, ads: ws.ads || ws.scoped }, this._recoilOut);
    this.net.send({
      t: 'shot', o: [muzzle.x, muzzle.y, muzzle.z], d: [dir.x, dir.y, dir.z], w: w.id,
      rc: { v: rc.v, h: rc.h }, tof: Math.round(tof * 1000),
    });

    if (hit) {
      const ud = hit.object.userData;
      if (ud && ud.remoteId) {
        const target = this.remote.players.get(ud.remoteId);
        if (target && this.myTeam && target.team === this.myTeam) {
          return; // 队友阻挡子弹，无伤害反馈
        }
        const part = ud.part;
        const dist = hit.distance;
        const fall = distanceFalloff(dist, w);
        let dmg = Math.round(w.dmg * fall);
        const hs = part === 'head';
        if (hs) dmg = Math.round(dmg * w.headMul);
        this.effects.blood(hit.point);
        this.hud.hitmarker(hs);
        hs ? this.audio.headshot() : this.audio.hitmark();
        this.net.send({ t: 'hit', tg: ud.remoteId, dmg, hs, w: w.id, seq: ++this._shotSeq });
      } else {
        this.effects.impact(hit.point, hit.face && hit.face.normal);
        // D2：按命中材质判定穿透（木板/薄铁皮 x0.6，集装箱/混凝土 x0 停止）
        const mat = this.physics.materialAt(hit.point.x, hit.point.y, hit.point.z);
        if (mat !== MATERIAL.AIR) this._penetrationHit(this.camera.position, dir, mat, w, maxDist);
      }
    }
  }

  _melee(heavy) {
    const w = WEAPONS.knife;
    this.audio.shot('knife', 0);
    const ws = this.weapons;
    ws.kickZ = w.kick;
    const dir = this._dirV.set(0, 0, -1).applyEuler(this.camera.rotation);
    const hit = this._raycastShot(dir);
    if (hit && hit.distance <= w.range) {
      const ud = hit.object.userData;
      if (ud && ud.remoteId) {
        this.effects.blood(hit.point);
        this.hud.hitmarker(false);
        this.audio.hitmark();
        this.net.send({ t: 'knife', tg: ud.remoteId, dmg: heavy ? w.heavyDmg : w.dmg });
      }
    }
    this.net.send({ t: 'shot', o: [this.camera.position.x, this.camera.position.y, this.camera.position.z], d: [dir.x, dir.y, dir.z], w: 'knife' });
  }

  // B7 opts: {fuse(秒), power(力度), low(副键低抛滚地)}；轻点走标准抛投，长按温雷握持越久空中剩余越短
  _throwGrenade(opts = {}) {
    const ws = this.weapons;
    if (ws.ammo.grenade.count <= 0) { this.hud.center('手雷已用完', 1); return; }
    ws.ammo.grenade.count--;
    if (ws.state === 'idle') { ws.state = 'throwing'; ws.timer = 0.45; }
    const dir = this._dirV.set(0, 0, -1).applyEuler(this.camera.rotation);
    const o = this._tmpV.copy(this.camera.position).addScaledVector(dir, 0.4);
    const power = opts.power || 15;
    const low = !!opts.low || !!this._lowThrow; // D6 低抛（V / 右键 / 触屏上滑）
    const v = this._endV.copy(dir).multiplyScalar(power);
    v.y += low ? 1.0 : 4.5;
    // P0-2 §2.2：nid 本地自增、从 1 起，grenade 与随后的 boom 必须用同一个 nid。
    const nid = nextNadeId(this._nadeSeq);
    this._nadeSeq = nid;
    if (opts.inHand) {
      // §2.2 / §6 R2：手中温雷必须先登记 grenade 实体（fuse≈0，同一 nid）再发 boom，
      // 走与正常投掷完全相同的校验链；否则会被服务端「实体不存在」防线丢弃。
      // 服务端对 rawFuse<500 做 at 回拨补偿，温雷自爆保持即时；v=[0,0,0] 使落点半径校验通过。
      this.net.send({ t: 'grenade', o: [o.x, o.y, o.z], v: [0, 0, 0], fuse: 0, nid });
      this.net.send({ t: 'boom', x: o.x, y: o.y, z: o.z, nid });
      this._boomSeen.add(boomKey(this.myId, nid)); // 服务端 exclude 自己，仍作防御性去重
      this.effects.explode(o); this.audio.explode(0); this.shake = 0.6;
      this.hud.explosionFlash(1); this.effects.hideNadePreview(); // D6 白闪 + 预览清理
      return;
    }
    const fuse = opts.fuse || 2.6;
    this._spawnNade(o, v, fuse, this.myId, true, nid);
    this.net.send({ t: 'grenade', o: [o.x, o.y, o.z], v: [v.x, v.y, v.z], fuse: Math.round(fuse * 1000), nid });
  }

  // B14 手雷 mesh 对象池：复用，不每次投掷 new Mesh
  _spawnNade(pos, vel, fuse, from, mine, nid) {
    let mesh = this._nadePool.pop();
    if (!mesh) { mesh = new THREE.Mesh(this._nadeGeo, this._nadeMat); this.scene.add(mesh); }
    mesh.visible = true;
    mesh.position.copy(pos);
    mesh.rotation.set(0, 0, 0);
    this.nades.push({ mesh, p: pos.clone(), v: vel.clone(), fuse, from, mine, nid });
  }

  _updateNades(dt) {
    for (let i = this.nades.length - 1; i >= 0; i--) {
      const n = this.nades[i];
      n.fuse -= dt;
      n.v.y -= 16 * dt;
      n.p.addScaledVector(n.v, dt);
      // 地面反弹
      const g = this.physics.groundAt(n.p.x, n.p.z, n.p.y + 0.2, 0.1);
      if (n.p.y < g) {
        n.p.y = g;
        if (Math.abs(n.v.y) > 1.5) this.audio.grenadeBounce();
        n.v.y = -n.v.y * 0.42;
        n.v.x *= 0.72; n.v.z *= 0.72;
      }
      // 墙体反弹（复用探测体，避免每帧 new）
      // v1.3.2 修复（手雷扔在原地）：推墙判定基准必须取「积分后、resolveXZ 前」的位置。
      // 旧代码误用积分前位置做基准，正常水平位移(~0.25m) ≫ 1e-4 → 每帧误判撞墙、
      // 速度反复反转衰减，10 帧内水平速度归零 → 手雷直上直下落在原地。
      const body = this._nadeBody;
      body.x = n.p.x; body.z = n.p.z; body.y = n.p.y;
      const preX = body.x, preZ = body.z;
      this.physics.resolveXZ(body, 0.12);
      if (Math.abs(body.x - preX) > 1e-9 || Math.abs(body.z - preZ) > 1e-9) {
        n.p.x = body.x; n.p.z = body.z;
        n.v.x = -n.v.x * 0.45; n.v.z = -n.v.z * 0.45;
      }
      n.mesh.position.copy(n.p);
      n.mesh.rotation.x += dt * 8; n.mesh.rotation.y += dt * 5;
      if (n.fuse <= 0) {
        n.mesh.visible = false;
        this._nadePool.push(n.mesh); // B14 回收复用，不 remove
        this.nades.splice(i, 1);
        // P0-2：记录 (owner,nid)，与随后到达的服务端 boom 广播去重，避免双爆炸表现。
        this._boomSeen.add(boomKey(n.from, n.nid));
        if (n.mine) {
          // §2.2：boom 必须带与 grenade 相同的 nid，服务端按 (owner,nid) 查实体并校验时间窗。
          this.net.send({ t: 'boom', x: n.p.x, y: n.p.y, z: n.p.z, nid: n.nid });
        }
        this.effects.explode(n.p);
        const dist = n.p.distanceTo(this.camera.position);
        this.audio.explode(dist);
        if (dist < 10) this.shake = Math.max(this.shake, 0.5 * (1 - dist / 10));
        this.hud.explosionFlash(Math.max(0.3, 1 - dist / 12)); // D6 爆炸白噪/色差
      }
    }
  }

  // ---------- B1 OBB 调试（?dbg=obb / F3） ----------
  // 线框 + 局部 +X 朝向箭头；box.rotation.y = yaw 与 map.js 的 R(+yaw) 完全一致
  _buildOBBDebug(colliders) {
    if (this._obbDebugGroup) return;
    const group = new THREE.Group();
    group.name = 'obbDebug';
    const boxMat = new THREE.LineBasicMaterial({ color: 0x35ff9e, transparent: true, opacity: 0.8, depthTest: false });
    for (const c of colliders) {
      const w = c.hw * 2, h = Math.max(0.05, c.y1 - c.y0), d = c.hd * 2;
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)), boxMat);
      box.position.set(c.x, (c.y0 + c.y1) / 2, c.z);
      box.rotation.y = c.yaw || 0;
      box.renderOrder = 999;
      group.add(box);
      // 局部 +X 经 R(+yaw) 映射到世界方向 (cos, 0, -sin)
      const dir = new THREE.Vector3(c.cos, 0, -c.sin);
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(c.x, c.y1 + 0.12, c.z), Math.max(0.8, c.hw), 0xffd24a, 0.28, 0.16);
      arrow.renderOrder = 999;
      group.add(arrow);
    }
    group.visible = !!this.dbgOBB;
    this.scene.add(group);
    this._obbDebugGroup = group;
  }
  _toggleOBBDebug() {
    if (!this._obbDebugGroup) this._buildOBBDebug(this.physics.colliders);
    else this._obbDebugGroup.visible = !!this.dbgOBB;
  }

  // ---------- B7 温雷（长按 5s 引信 / 抛物线预览 / 空爆） ----------
  _startCook() {
    if (this.dead || this.paused || this.cook || this.medicSession) return;
    if (this.weapons.ammo.grenade.count <= 0) { this.hud.center('手雷已用完', 1); return; }
    this.cook = { elapsed: 0, fuse: BALLISTICS.NADE_FUSE, power: 15, low: !!this._lowThrow };
    this.hud.setCookProgress(0, false);
    try { document.dispatchEvent(new CustomEvent('cf:cook', { detail: { on: true, p: 0 } })); } catch (e) { }
  }
  _updateCook(dt) {
    const c = this.cook;
    if (!c) return;
    c.elapsed += dt;
    const p = Math.min(1, c.elapsed / BALLISTICS.NADE_FUSE);
    this.hud.setCookProgress(p, p > 0.7);
    c.power = 15 * (1 + 0.3 * Math.min(1, c.elapsed / 2)); // 蓄力：握持越久力度越大
    // 抛物线预览：effects.js 已用 R(-yaw) 设置障碍回调，复用临时向量避免每帧分配
    const dir = this._v1.set(0, 0, -1).applyEuler(this.camera.rotation);
    const origin = this._v2.copy(this.camera.position).addScaledVector(dir, 0.4);
    const vel = this._v3.copy(dir).multiplyScalar(c.power);
    vel.y += c.low ? 1.0 : 4.5;
    this.effects.nadePreview(origin, vel, this._nadePreviewOpts); // 复用 opts，零每帧分配
    this.effects.fuseSpark(origin, p);                            // D6 温雷引信火花（随 cook 递增）
    if (c.elapsed >= BALLISTICS.NADE_FUSE) {
      this.hud.center('手雷在手中爆炸', 1.5);
      this._releaseCook(true);
    }
  }
  _releaseCook(inHand) {
    const c = this.cook;
    if (!c) return;
    this.cook = null;
    this.effects.hideNadePreview();
    this.hud.setCookProgress(0, false);
    try { document.dispatchEvent(new CustomEvent('cf:cook', { detail: { on: false, p: 0 } })); } catch (e) { }
    if (this.weapons.ammo.grenade.count <= 0) return;
    // 握持越久空中剩余越短（下限 0.15s，可空爆）；inHand 为引信耗尽原地结算
    const remain = inHand ? 0.02 : Math.max(0.15, BALLISTICS.NADE_FUSE - c.elapsed);
    this._throwGrenade({ fuse: remain, power: c.power, low: c.low, inHand: !!inHand });
  }

  // ---------- B8 治疗（自动推荐 / 读条 / 低头动作事件 / 权威结算） ----------
  _useMedic(itemId) {
    if (this.dead || this.paused || this.medicSession || this.cook) return;
    this._closeMedicWheel(); // D4 轮盘点选后收起（v1.3.1 T3：同步清 _medicWheelOpen 标志）
    const pick = itemId || recommend(this.health, this.medicInventory);
    if (!pick || !MEDIC_ITEMS[pick]) { this.hud.center('没有可用的医疗物品', 1); return; }
    if (this.medicInventory[pick] !== undefined && this.medicInventory[pick] <= 0) { this.hud.center('该物品已用完', 1); return; }
    this.medicSession = startHeal(pick);
    this.hud.center('正在使用 ' + MEDIC_ITEMS[pick].name, 1.2);
    this.hud.setMedicProgress(0, true);          // D4 直接方法驱动进度环
    this._medicOnDetail.item = pick;
    // D4 低头动作：cf:medic 事件单独派一次（开始），detail 复用，与轮盘/进度不冲突
    try { document.dispatchEvent(new CustomEvent('cf:medic', { detail: this._medicOnDetail })); } catch (e) { }
    this._updateCondition();
  }
  _cancelMedic(reason) {
    if (!this.medicSession) return;
    this.medicSession = null;
    this.hud.setMedicProgress(0, false);
    try { document.dispatchEvent(new CustomEvent('cf:medic', { detail: this._medicOffDetail })); } catch (e) { }
    if (reason) this.hud.center('治疗' + reason, 1);
    this._updateCondition();
  }
  _updateMedic(dt) {
    const s = this.medicSession;
    if (!s) return;
    const speed = Math.hypot(this.body.vx, this.body.vz);
    const r = tickHeal(s, dt, { moved: speed > 0.9 }, this._healOut); // D10 复用 out
    this.hud.setMedicProgress(r.progress, true);  // D4 进度直接方法（不每帧派事件）
    if (!r.done) return;
    if (r.interrupted) { this._cancelMedic(r.reason === 'hit' ? '受击中断' : '移动中断'); return; }
    applyHeal(this.health, s.item);
    // v1.3.2 部位修复（治疗映射，与权威侧一致）；止痛药不修部位只压疼痛
    if (healBody(this.bodyState, s.item)) this._syncBodyStatus();
    this.hp = Math.round(this.health.hp);
    this.hud.setHealth(this.hp, this.armor);
    if (this.medicInventory[s.item] !== undefined) this.medicInventory[s.item] = Math.max(0, this.medicInventory[s.item] - 1);
    this.net.send({ t: 'heal', item: s.item, dt: s.elapsed }); // D4 轮盘点选最终发 heal 消息
    this.medicSession = null;
    this.hud.setMedicProgress(0, false);
    this.hud.center(MEDIC_ITEMS[s.item].name + ' 使用完成', 1.2);
    try { document.dispatchEvent(new CustomEvent('cf:medic', { detail: this._medicOffDetail })); } catch (e) { }
    this._updateCondition();
  }
  _updateHealth(dt) {
    if (this.dead) return;
    // hp 数值由服务端权威（state / dmg / healOk / spawn）驱动；本地只推进疼痛/骨折状态机用于表现
    this.health.hp = this.hp;
    const r = tickHealth(this.health, dt, { moved: Math.hypot(this.body.vx, this.body.vz) > 2.2 }, this._healthOut); // D10 复用 out
    if (r.pain !== this._lastPain) {
      this._lastPain = r.pain;
      try { document.dispatchEvent(new CustomEvent('cf:pain', { detail: { on: r.pain } })); } catch (e) { }
    }
    this._updateCondition(); // D4 四态：受击/治疗/回血时更新，脱战后清除
  }

  // ---------- B9 连杀奖励激活 ----------
  _activateStreak() {
    if (this.dead || this.paused) return;
    const tier = tierFor(this.streakState.streak || 0);
    if (!tier) { this.hud.center('尚无可用连杀奖励', 1); return; }
    this.net.send({ t: 'streakActivate', tier });
    this.hud.center('已呼叫 ' + ((STREAKS[tier] || {}).name || '支援'), 1.5);
  }

  // ---------- B12 雷达数据（地图轮廓由 ui.js 提供，这里喂玩家点位） ----------
  _updateRadar() {
    const uavOn = this.uavUntil > Date.now();
    const R = 46; // 地图半长，用于把世界坐标归一化到 0..1
    const blips = [];
    for (const p of this.lastStatePlayers) {
      if (p.id === this.myId || p.dead) continue;
      const enemy = p.team !== this.myTeam;
      if (!uavOn && enemy) continue; // 无 UAV 时仅显示队友
      blips.push({
        x: Math.max(0, Math.min(1, 0.5 + (p.x - this.body.x) / (R * 2))),
        y: Math.max(0, Math.min(1, 0.5 + (p.z - this.body.z) / (R * 2))),
        enemy,
      });
    }
    this.hud.setRadar(blips);
  }

  // ---------- B3 房主切换氛围：全服重刷 applyTime ----------
  _reapplyAtmo(atmo) {
    const a = (atmo === 'dusk' || atmo === 'night') ? atmo : 'day';
    if (a === this._atmo) return;
    this._atmo = a;
    try { applyTime(this.scene, a, this._lights); } catch (e) { }
    this.hud.center('房主已切换氛围 · ' + ATMO_LABEL[a], 1.6);
  }

  // ---------- B10 服务端权威结算 ----------
  _onMatchEnd(m) {
    if (this.matchEndedSrv) return;
    this.matchEndedSrv = true;
    const myTeam = this.myTeam || 'BL';
    this.hud.matchEnd(m.winTeam, myTeam);
    // D3：服务端累计 stats 下发，组装结算字段（字段缺失优雅降级由 ui.js 处理）
    const stats = m.stats || null;
    let mine = null;
    if (stats && Array.isArray(stats.players)) mine = stats.players.find(p => p.id === this.myId) || null;
    const s = mine || {};
    const nz = (v, d) => (v === undefined || v === null ? d : v);
    this.hud.setMatchStats({
      kills: nz(s.kills, 0), deaths: nz(s.deaths, 0),
      headshots: nz(s.headshotRate, 0),   // ui.js rate() 接受 0..1 比率（爆头率）
      damage: nz(s.damage, 0),
      accuracy: nz(s.accuracy, 0),
      mvp: stats && stats.mvp ? stats.mvp.name : null,
      myTeam, winTeam: m.winTeam,
      duration: stats ? nz(stats.duration, 0) : nz(m.duration, 0),
    });
    const mvp = stats && stats.mvp;
    if (mvp) this.hud.setMVP(mvp.name, { kills: mvp.kills, deaths: mvp.deaths });
    else {
      const ps = this.lastStatePlayers;
      if (ps && ps.length) {
        const local = ps.reduce((a, b) => (b.kills > a.kills ? b : a), ps[0]);
        this.hud.setMVP(local.name, { kills: local.kills, deaths: local.deaths });
      }
    }
    this._bindMatchButtons(); // D3：再来一局 / 换服务器 / 回大厅回调
    (m.winTeam === myTeam) ? this.audio.win() : this.audio.lose();
  }

  // ---------- D2：60Hz 固定步长主循环（客户端预测，零每帧分配） ----------
  _ballisticStep(dt) {
    tickRecoilState(this._recoilState, dt); // 停火 0.3s 后坐回复
    for (const f of this._flights) {
      if (!f.active) continue;
      f.t += dt;
      if (f.t >= f.tof) {
        f.active = false;
        if (f.leadX || f.leadZ) { f.to.x += f.leadX; f.to.z += f.leadZ; } // 远距移动目标提前量
        this.effects.tracer(f.from, f.to);
      }
    }
  }
  // 枪口焰立即、曳光按飞行时间延迟显示（体现子弹飞行时间）
  _queueTracer(from, to, muzzle, dist, v0, leadX, leadZ) {
    this.effects.muzzle(muzzle);
    const tof = timeOfFlight(dist, v0);
    if (tof < 0.02) { this.effects.tracer(from, to); return; }
    let f = null;
    for (const x of this._flights) if (!x.active) { f = x; break; }
    if (!f) { this.effects.tracer(from, to); return; }
    f.active = true; f.t = 0; f.tof = tof; f.dist = dist; f.v0 = v0;
    f.from.copy(from); f.to.copy(to); f.muzzle.copy(muzzle);
    f.leadX = leadX || 0; f.leadZ = leadZ || 0;
  }

  // ---------- D5：翻越事件（同一 detail 引用 + 80ms 去重，weapons.js 已监听） ----------
  _dispatchMantle() {
    const t = performance.now();
    if (t - this._mantleAt < 80) return;
    this._mantleAt = t;
    try { document.dispatchEvent(new CustomEvent('cf:mantle', { detail: this._mantleDetail })); } catch (e) { }
  }

  // ---------- D7：丢包 HUD（ui.js setPing 单参，在 ui.js 之外注入 DOM + 派 cf:net） ----------
  _applyNetHud() {
    const box = this.hud.el.pingBox;
    if (!box) return;
    const loss = this.net.loss || 0;
    const level = this.net.lossLevel || 'good';
    box.title = `延迟 ${Math.round(this.net.ping)}ms · 丢包率 ${(loss * 100).toFixed(0)}%`;
    if (!this._lossTag) {
      const tag = document.createElement('span');
      tag.id = 'lossTag';
      tag.style.cssText = 'margin-left:6px;font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace;';
      box.appendChild(tag);
      this._lossTag = tag;
    }
    this._lossTag.textContent = `丢包 ${(loss * 100).toFixed(0)}%`;
    this._lossTag.style.color = level === 'bad' ? '#ff5a4e' : (level === 'warn' ? '#ffc531' : '#8fb0c8');
    this._netDetail.loss = loss; this._netDetail.level = level; this._netDetail.ping = Math.round(this.net.ping);
    try { document.dispatchEvent(new CustomEvent('cf:net', { detail: this._netDetail })); } catch (e) { }
  }

  // ---------- D4：状态四态（受击/治疗/回血时更新，脱战后清除；复用 _cond 零分配） ----------
  _updateCondition() {
    const c = this._cond;
    // v1.3.2：疼痛 = 疼痛体系生效（止痛药压制期不显示 fxPain）；头部骨折 → 视野疼痛常驻
    c.pain = isPainActive(this.health) ? 0.6 : 0;
    if (this.bodyState.head === 'fracture') c.pain = 1;
    c.fracture = !!this.health.fracture;
    c.bleeding = !!this.health.bleeding;
    c.healing = !!this.medicSession || !!(this._healthOut && this._healthOut.healing);
    const sig = (c.pain > 0 ? 1 : 0) | (c.fracture ? 2 : 0) | (c.bleeding ? 4 : 0) | (c.healing ? 8 : 0);
    if (sig !== this._condSig) { this._condSig = sig; this.hud.setCondition(c); }
  }

  // ---------- v1.3.2 部位状态同步（六键全给；对象复用 + 签名去重，零每帧分配） ----------
  _syncBodyStatus() {
    const o = this._bodyOut, s = this.bodyState;
    let sig = 0;
    for (let i = 0; i < BODY_PARTS.length; i++) {
      const id = BODY_PARTS[i];
      o[id] = s[id] || 'ok';
      sig = sig * 3 + (o[id] === 'ok' ? 0 : (o[id] === 'injured' ? 1 : 2));
    }
    if (sig === this._bodySig) return;
    this._bodySig = sig;
    if (typeof this.hud.setBodyStatus === 'function') this.hud.setBodyStatus(o);
  }
  // 死亡/重生重置全部部位 'ok'
  _resetBodyState() {
    this.bodyState = createBodyState();
    this._bodySig = -1;
    this._syncBodyStatus();
  }

  // ---------- D4：治疗轮盘（数字键 5/6 与触屏 medic action 共用） ----------
  // v1.3.1 T3：toggle——已打开则收起再返回，杜绝触屏连按/误按导致的轮盘闪烁重建。
  // 输入冻结定夺：轮盘打开期间只冻结开火与换弹（_fireWeapon / KeyR / 触屏 reload），
  // 移动与视角保留（lookZone 之上美术已保证轮盘按钮 z 序）；_closeMedicWheel 即恢复。
  _medicIcon(id) {
    const map = { bandage: 'bandage', field_bandage: 'bandage', tourniquet: 'drop', firstaid: 'medic',
      medkit: 'medic', surgical: 'pulse', splint: 'bone', painkiller: 'drop' };
    return map[id] || 'medic';
  }
  _openMedicWheel() {
    if (this.dead || this.paused || this.medicSession || this.cook) return;
    if (this._medicWheelOpen || this.hud._medicWheel) { this._closeMedicWheel(); return; }
    const items = [];
    for (const id of Object.keys(MEDIC_ITEMS)) {
      const n = this.medicInventory[id];
      if (n === undefined || n > 0) {
        const it = MEDIC_ITEMS[id];
        items.push({ id, name: it.name, time: it.time, count: n === undefined ? '-' : n, icon: this._medicIcon(id) });
      }
    }
    if (!items.length) { this.hud.center('没有可用的医疗物品', 1); return; }
    this.hud.showMedicWheel(items, (id) => this._useMedic(id));
    this._medicWheelOpen = true;
  }
  _closeMedicWheel() {
    this._medicWheelOpen = false;
    this.hud.hideMedicWheel();
  }

  // ---------- D3：结算按钮回调（ui.js 生成 data-me；change/lobby 复用 #exitMatchBtn 链路） ----------
  _bindMatchButtons() {
    const panel = this.hud.el.matchEnd;
    if (!panel || this._matchBound) return;
    this._matchBound = true;
    panel.addEventListener('click', (e) => {
      const b = e.target && e.target.closest && e.target.closest('[data-me]');
      if (!b) return;
      const a = b.dataset.me;
      if (a === 'rematch') { this.net.send({ t: 'rematch' }); this.hud.center('新一局准备中…', 2); }
      // change / lobby 由 ui.js 点击 #exitMatchBtn -> onExitMatch(returnToLobby) 处理，此处只通知不重复导航
      this.onMatchAction && this.onMatchAction(a);
    }, this._sig());
  }

  // ---------- D6：触屏长按手雷按钮上滑 = 低抛（只读 touch.js，不改美术文件） ----------
  _initTouchLowThrow() {
    if (!this.touch) return;
    const el = document.getElementById('btnNade');
    if (!el || !el.addEventListener) return;
    let sy = 0;
    // 上滑在 pointermove 时立即置位，确保 touch.js 的 cookRelease（先于本元素 pointerup 注册）能读到
    el.addEventListener('pointerdown', (e) => { sy = e.clientY || 0; this._lowThrowTouch = false; }, this._sig());
    el.addEventListener('pointermove', (e) => { if (sy && (e.clientY || 0) < sy - 44) this._lowThrowTouch = true; }, this._sig());
    el.addEventListener('pointerup', () => { sy = 0; }, this._sig());
    el.addEventListener('pointercancel', () => { this._lowThrowTouch = false; sy = 0; }, this._sig());
  }

  touchInputFire() { return this.touch && this.touch.input.fire; }

  // ---------- 主循环 ----------
  loop() {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    const now = performance.now();

    if (!this.paused) {
      // D2 第 24/30 章：60Hz 固定步长推进后坐状态回复与曳光飞行（零每帧分配）
      this._ballAcc = stepFixed(this._ballAcc, dt, this._ballisticStep, FIXED_DT);
      this._updateLocal(dt);
      this._updateCook(dt);       // B7 温雷倒计时 / 抛物线预览
      this._updateMedic(dt);      // B8 治疗读条 / 低头动作
      this._updateHealth(dt);     // B8 脱战回血 / 流血 / 疼痛 / 四态
      this._updateNades(dt);
      this.remote.update(dt, now);
      this.remote.setCamPos(this.camera.position);
      this.weapons.consumeRecoil(dt);
      this._updateViewmodel(dt);
      this.effects.update(dt);
      this.effects.setCameraQuat(this.camera.quaternion);
      this._updateSea(dt);
      this._sendState(dt);
      this._updateScore(dt);
      // D3：顶部比分条剩余时间每秒更新（服务端权威 roundEndsAt）
      this._clockTimer -= dt;
      if (this._clockTimer <= 0) {
        this._clockTimer = 1;
        const sec = Math.max(0, (this.roundEndsAt - Date.now()) / 1000);
        this.hud.setMatchClock(sec, this._lastBL, this._lastGR, this.matchTarget);
      }
      this._adaptiveQuality(dt);
      if (this.dead) this._updateDeath(dt);
    } else if (this._medicWheelOpen) {
      this._closeMedicWheel(); // v1.3.1 T3：暂停时收起治疗轮盘
    }
    this._syncScopeHud();      // v1.3.1 T2：开镜 HUD 幂等接线（含 death/pause 复位）
    this.renderer.render(this.scene, this.camera);
    // 第一人称武器叠加渲染（B14：开镜时启用 0.7x 分辨率离屏第二相机）
    if (this.camera.autoClear !== false) {
      this.renderer.autoClear = false;
      const aiming = !!(this.weapons.ads || this.weapons.scoped);
      if (this._vmRT && aiming) {
        const prevAlpha = this.renderer.getClearAlpha();
        this.renderer.setRenderTarget(this._vmRT);
        this.renderer.setClearAlpha(0);
        this.renderer.clear(true, true, true);
        this.renderer.render(this.viewScene, this.viewCam);
        this.renderer.setRenderTarget(null);
        this.renderer.setClearAlpha(prevAlpha);
        this.renderer.clearDepth();
        this.renderer.render(this._vmQuadScene, this._vmQuadCam);
      } else {
        this.renderer.clearDepth();
        this.renderer.render(this.viewScene, this.viewCam);
      }
      this.renderer.autoClear = true;
    }
    this._fpsFrames++; this._fpsTime += dt;

    // 连接看门狗：>5 秒收不到服务器快照 → 触发自动重连（无需刷新页面）
    if (this.myId && performance.now() - this.lastStateAt > 5000) {
      if (!this._connLostFired) {
        this._connLostFired = true;
        this.onConnLost && this.onConnLost();
      }
    } else if (this._connLostFired && performance.now() - this.lastStateAt < 1000) {
      this._connLostFired = false;
    }
  }

  _updateLocal(dt) {
    const b = this.body;
    if (this.dead) {
      // 死亡观战：相机落地
      return;
    }
    // 输入方向：P1-3 按 action 反查当前绑定 code 读 this.keys（改 W→↑ 立即生效），
    // 默认键由 layout.js DEFAULT_KEYS 兜底；P1-5 结算期 frozen 时全部输入归零。
    const frozen = this._matchUIVisible();
    const down = (action) => !frozen && !!this.keys[this._key(action)];
    let ix = 0, iz = 0;
    if (down('forward')) iz -= 1;
    if (down('back')) iz += 1;
    if (down('left')) ix -= 1;
    if (down('right')) ix += 1;
    this.walking = down('sprint') || (!frozen && !!this.keys['ShiftRight']);
    if (down('crouch')) b.crouch = true; else if (!this.isMobile) b.crouch = false;

    if (this.touch && !frozen) {
      const t = this.touch.input;
      ix += t.moveX; iz += -t.moveZ;
      const [ldx, ldy] = this.touch.consumeLook();
      if (ldx || ldy) this._applyLook(ldx, ldy, 1.4); // 触屏像素位移较小，灵敏度补偿
    } else if (this.touch) {
      this.touch.consumeLook(); // 结算期丢弃累积视角，避免复活/回大厅瞬间甩头
    }
    // 旋转到世界方向（forward=(−sinYaw,−cosYaw), right=(cosYaw,−sinYaw)）
    const wx = (ix * Math.cos(this.yaw) + iz * Math.sin(this.yaw));
    const wz = (-ix * Math.sin(this.yaw) + iz * Math.cos(this.yaw));

    // B11 翻越 mantle：面向 1.2~1.6m 障碍 + 按住前进/跳跃 → 手撑翻越（替代纯物理跳上）
    this._mantle = Math.max(0, (this._mantle || 0) - dt);
    if (!frozen && !this.dead && b.grounded && this._mantle <= 0 &&
        (this._jumpQueued || down('forward') || (this.touch && this.touch.input.moveZ > 0.3))) {
      const wl = Math.hypot(wx, wz);
      if (wl > 0.01) {
        const h = this.physics.probeFront(b.x, b.z, wx / wl, wz / wl, b.y, b.radius, 0.95);
        if (h >= 1.2 && h <= 1.65) {
          b.y = h + 0.02; b.vy = 0; b.grounded = true;
          b.x += (wx / wl) * 0.32; b.z += (wz / wl) * 0.32;
          this._jumpQueued = 0; this._mantle = 0.45;
          this.audio.jump(); this.hud.center('翻越', 0.6);
          this._dispatchMantle(); // D5 翻越时派发一次 cf:mantle（同一引用 + 80ms 去重）
        }
      }
    }
    stepPlayer(b, wx, wz, dt, {
      walk: this.walking,
      speedMul: this._moveMul(), // v1.3.2 移速聚合：全局骨折/部位骨折/疼痛取较强者
      onLand: (v) => {
        this.audio.land(v);
        // 落地缓冲：相机/武器短暂下压回弹（挤压感）
        this.landDip = Math.min(0.15, 0.035 + v * 0.11);
      },
    });

    // 跳跃缓冲(140ms) + 土狼时间(110ms)：起跳手感更宽容
    const nowMs = performance.now();
    if (b.grounded) this._lastGroundMs = nowMs;
    if (frozen) this._jumpQueued = 0; // P1-5：结算期不缓存跳跃
    if (this._jumpQueued) {
      if (nowMs - this._jumpQueued > 140) this._jumpQueued = 0;
      else if (!this.dead && (b.grounded || nowMs - (this._lastGroundMs || 0) < 110)) {
        this._jumpQueued = 0;
        this._jump();
      }
    }
    this.landDip = (this.landDip || 0) * Math.exp(-dt * 7);

    // 与其他玩家的软碰撞（圆柱推挤，避免穿人）
    if (!this.dead) {
      for (const r of this.remote.players.values()) {
        if (r.dead || !r.group.visible) continue;
        const ddx = b.x - r.tx, ddz = b.z - r.tz;
        const d2 = ddx * ddx + ddz * ddz;
        const min = 0.78;
        if (d2 < min * min && d2 > 1e-6 && Math.abs(b.y - r.ty) < 1.6) {
          const d = Math.sqrt(d2);
          const push = (min - d) * 0.65;
          b.x += (ddx / d) * push;
          b.z += (ddz / d) * push;
        }
      }
    }

    // 脚步声
    const speed = Math.hypot(b.vx, b.vz);
    if (b.grounded && speed > 2.2 && !this.walking && !b.crouch) {
      this.stepTimer -= dt;
      if (this.stepTimer <= 0) { this.audio.step(); this.stepTimer = 0.38 - Math.min(0.12, speed * 0.012); }
    }

    // 相机 + B11 蹲起 0.15s 过渡、落地挤压
    this._crouchL = (this._crouchL || 0) + ((b.crouch ? 1 : 0) - (this._crouchL || 0)) * Math.min(1, dt * (1 / 0.15));
    b.height = 1.7 - this._crouchL * 0.45;
    const eye = 1.62 - this._crouchL * 0.57;
    const bob = (b.grounded && speed > 1) ? Math.sin(performance.now() / 1000 * speed * 1.6) * 0.018 : 0;
    this.camera.position.set(b.x, b.y + eye + bob - (this.landDip || 0), b.z);
    this.camera.rotation.set(this.pitch + this.weapons.recoilPitch, this.yaw + this.weapons.recoilYaw, 0);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt * 1.6);
      this.camera.rotation.x += (Math.random() - 0.5) * this.shake * 0.3;
      this.camera.rotation.y += (Math.random() - 0.5) * this.shake * 0.3;
      this.camera.rotation.z += (Math.random() - 0.5) * this.shake * 0.2;
    }

    // FOV / 开镜（AWM 高倍镜 30°；机瞄 0.8 倍视野）+ B11 跑动 +3° / 冲刺 +8°
    const baseFov = this.settings.fov || 75;
    const scoped = this.weapons.scoped, ads = this.weapons.ads;
    const moveFov = (scoped || ads) ? 0 : ((speed > 4.6 || this.sprint) ? 8 : (speed > 2.5 ? 3 : 0));
    const targetFov = scoped ? 30 : (ads ? baseFov * 0.8 : baseFov + moveFov);
    if (Math.abs(this.camera.fov - targetFov) > 0.5) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 12);
      this.camera.updateProjectionMatrix();
    }

    // 武器状态机与开火
    this.weapons.update(dt, speed > 1);
    if (!this.dead && !frozen) this._fireWeapon(dt);

    // HUD
    this.hud.setHealth(this.hp, this.armor);
    const w = this.weapons.weapon;
    const a = this.weapons.ammo[this.weapons.wid];
    if (this.weapons.wid === 'grenade') this.hud.setAmmo(-1, 0, w.name);
    else this.hud.setAmmo(a ? a.mag : 0, a ? a.reserve : 0, w.name);
    this.hud.setGrenades(this.weapons.ammo.grenade.count);
    // D10：移除每帧 getComputedStyle 的死代码（强制同步重排 + 字符串分配，且结果未被使用）
  }

  // v1.3.2 移速聚合：全局骨折(movementMultiplier) / 部位骨折(bodyEffects) / 疼痛 ×0.92 —— 取较强者
  _moveMul() {
    let m = movementMultiplier(this.health);
    const bfx = bodyEffects(this.bodyState, this._bodyFx);
    if (bfx.moveMul < m) m = bfx.moveMul;
    if (isPainActive(this.health) && m > 0.92) m = 0.92;
    return m;
  }

  _updateDeath(dt) {
    this.deathTimer -= dt;
    const remain = Math.max(0, this.deathTimer).toFixed(1);
    this.hud.respawn(`<div class="respTitle">你被击杀了</div><div class="respSub">${remain} 秒后重生…</div>`);
    // 相机倒地后仍可自由环顾（跟随 yaw/pitch）
    this.camera.position.y = Math.max(0.45, this.camera.position.y - dt * 2.5);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  _updateViewmodel(dt) {
    const vm = this.viewmodel;
    const ws = this.weapons;
    const wid = ws.wid;
    vm.gun.visible = !(wid === 'knife' || wid === 'grenade');
    vm.scope.visible = wid === 'awm';
    vm.knife.visible = wid === 'knife';
    vm.nade.visible = wid === 'grenade';
    vm.armR.visible = vm.gun.visible || vm.knife.visible || vm.nade.visible;

    // 武器摆动与后坐（v1.3.2：疼痛生效时开镜/持枪晃动 ×2）
    const speed = Math.hypot(this.body.vx, this.body.vz);
    const painSway = isPainActive(this.health) ? 2 : 1;
    const sway = (this.body.grounded && speed > 1) ? Math.sin(performance.now() / 90) * 0.006 * Math.min(1, speed / 4) * painSway : 0;
    const kick = ws.kickZ;
    let reloadDip = 0, switchDip = 0;
    if (ws.state === 'reload') reloadDip = Math.sin(Math.min(1, (ws.weapon.reload - ws.timer) / ws.weapon.reload) * Math.PI) * 0.22;
    if (ws.state === 'switch') switchDip = ws.timer / 0.35 * 0.3;
    const scopeHide = ws.scoped ? 1 : 0;
    // 机瞄过渡（枪移动到屏幕中心，模拟贴腮瞄准）
    const adsTarget = ws.ads ? 1 : 0;
    this._adsL = (this._adsL || 0) + (adsTarget - (this._adsL || 0)) * Math.min(1, dt * 11);
    const adsL = this._adsL;

    const gx = 0.22 - scopeHide * 0.1 - adsL * 0.22;
    const gy = -0.2 + sway - reloadDip - switchDip + adsL * 0.052 - (this.landDip || 0) * 0.5;
    const gz = -0.45 + kick + adsL * 0.1;
    vm.gun.position.set(gx, gy, gz);
    vm.gun.rotation.x = kick * 1.6 + reloadDip * 1.2;
    vm.scope.position.set(gx, gy + 0.01, gz);
    vm.knife.position.set(0.24 - adsL * 0.22, -0.22 + sway - switchDip, -0.4 + kick);
    vm.knife.rotation.z = ws.state !== 'idle' ? -0.8 : (this.mouseDown || this.touchInputFire() ? -0.6 : 0);
    vm.nade.position.set(0.24, -0.24 + sway - switchDip - (ws.state === 'throwing' ? 0.1 : 0), -0.4);
    vm.armR.position.set(0.2 - adsL * 0.17, -0.23 + sway - reloadDip - switchDip + adsL * 0.05, -0.28 + kick * 0.6);
    vm.armL.position.set(-0.02 + adsL * 0.09, -0.25 + sway - reloadDip - switchDip + adsL * 0.05, -0.5 + adsL * 0.1);
    // 枪口焰
    if (vm.flash.material.opacity > 0) {
      vm.flash.material.opacity -= dt * 18;
      vm.flash.rotation.z += dt * 30;
    }
    // 枪口动态光衰减
    if (this.muzzleLight && this.muzzleLight.intensity > 0) {
      this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 26);
    }
    if (ws.state === 'idle' && ws.lastShot !== ws.shotIndex && ws.shotIndex > 0) {
      ws.lastShot = ws.shotIndex;
      vm.flash.material.opacity = 0.9;
      vm.flash.rotation.z = Math.random() * 3;
    }
    // 狙击开镜时隐藏模型（贴脸）
    vm.root.visible = !ws.scoped;
  }

  _updateSea(dt) {
    if (this.sea && this.sea.material.map) {
      this.sea.material.map.offset.x += dt * 0.008;
      this.sea.material.map.offset.y += dt * 0.004;
    }
  }

  _sendState(dt) {
    this.posTimer -= dt;
    if (this.posTimer <= 0) {
      this.posTimer = 1 / 15;
      const b = this.body;
      const moving = Math.hypot(b.vx, b.vz) > 0.8 ? 1 : 0;
      const flags = moving | (b.crouch ? 2 : 0) | (b.grounded ? 0 : 4);
      this.net.send({
        t: 'pos', x: b.x, y: b.y, z: b.z,
        yaw: this.yaw, pitch: this.pitch, f: flags,
        w: this.weapons.wid, dead: this.dead,
      });
    }
  }

  _updateScore(dt) {
    // B9/B12 雷达：UAV 激活期间显示敌人，否则仅显示队友（4Hz，零每帧分配目标）
    this._radarTimer = (this._radarTimer || 0) - dt;
    if (this._radarTimer <= 0) { this._radarTimer = 0.25; this._updateRadar(); }
    this._scoreTimer = (this._scoreTimer || 0) - dt;
    if (this._scoreTimer > 0) return;
    this._scoreTimer = 0.5;
    // 服务器快照由 state 消息驱动 remote；此处读取 remote buffer 最新一份
    const buf = this.remote.buffer;
    if (!buf.length) return;
    const ps = buf[buf.length - 1].ps.map(a => ({
      id: a[0], x: a[1], y: a[2], z: a[3], yaw: a[4], pitch: a[5],
      hp: a[6], dead: !!a[7], weapon: a[8], flags: a[9], kills: a[10], deaths: a[11], ping: a[12], name: a[13], team: a[14],
    }));
    this.lastStatePlayers = ps;
    const me = ps.find(p => p.id === this.myId);
    if (me) this.myTeam = me.team;
    // 战绩本地持久化（增量累计；刷新/重连后由服务器还原本局 K/D）
    if (me && (me.kills !== this._lk || me.deaths !== this._ld)) {
      const dk = me.kills - (this._lk ?? me.kills);
      const dd = me.deaths - (this._ld ?? me.deaths);
      if (dk > 0 || dd > 0) {
        try {
          const st = JSON.parse(LS.get('cf_stats', '{"k":0,"d":0}') || '{"k":0,"d":0}');
          st.k += dk; st.d += dd;
          LS.set('cf_stats', JSON.stringify(st));
        } catch (e) { }
      }
      this._lk = me.kills; this._ld = me.deaths;
    }
    const bl = ps.filter(p => p.team === 'BL').reduce((s, p) => s + p.kills, 0) - this.matchBaseline.BL;
    const gr = ps.filter(p => p.team === 'GR').reduce((s, p) => s + p.kills, 0) - this.matchBaseline.GR;
    this._lastBL = bl; this._lastGR = gr; // D3 供 setMatchClock 复用（零每帧分配）
    this.hud.setScores(bl, gr);
    const sb = this.hud.el.scoreboard;
    if (!sb.classList.contains('hidden')) this._updateScoreboard();

    if (!this.matchEnded && !this.matchEndedSrv && (bl >= KILL_TARGET || gr >= KILL_TARGET)) {
      this.matchEnded = true;
      const winTeam = bl >= KILL_TARGET ? 'BL' : 'GR';
      const me = ps.find(p => p.id === this.myId);
      this.hud.matchEnd(winTeam, me ? me.team : 'BL');
      (me && me.team === winTeam) ? this.audio.win() : this.audio.lose();
      setTimeout(() => {
        this.matchBaseline = { BL: bl + this.matchBaseline.BL, GR: gr + this.matchBaseline.GR };
        this.matchEnded = false;
        this.hud.matchEndHide();
        this.hud.center('新一局开始！', 2);
      }, 10000);
    }
  }

  _updateScoreboard() {
    this.hud.scoreboard(this.lastStatePlayers, this.myId, this.roomName);
  }

  _adaptiveQuality(dt) {
    if (this.settings.quality !== 'auto' || this.isMobile) {
      // 移动端也做降级保护
      if (!this.isMobile) return;
    }
    if (this._fpsTime >= 2) {
      const fps = this._fpsFrames / this._fpsTime;
      this._fpsFrames = 0; this._fpsTime = 0;
      const pr = this.renderer.getPixelRatio();
      if (fps < 26 && pr > 0.6) {
        this.renderer.setPixelRatio(Math.max(0.6, pr - 0.15));
      } else if (fps > 55 && pr < this.basePR) {
        this.renderer.setPixelRatio(Math.min(this.basePR, pr + 0.1));
      }
    }
  }

  setPaused(v) {
    this.paused = v;
    if (!v) this._lockPointer();
  }

  dispose() {
    this.running = false;
    // P1-13：AbortController 一次性解绑本局所有 document / window / DOM 监听
    try { if (this._abort) this._abort.abort(); } catch (e) {}
    this.touch && this.touch.setEnabled(false);
    this._exitBtn && this._exitBtn.remove();
    // 触屏 DOM 由 touch.js 每局创建，移除节点后其上监听随之可回收
    try { const tu = document.getElementById('touchUI'); if (tu && tu.remove) tu.remove(); } catch (e) {}
    // 音频上下文：不关闭会在连续进出约 6 局后耗尽浏览器 AudioContext 上限
    try { if (this.audio && typeof this.audio.dispose === 'function') this.audio.dispose(); } catch (e) {}
    // 渲染目标 + 三个场景的 geometry / material / texture（Set 去重，共享资源只释放一次）
    try { if (this._vmRT && typeof this._vmRT.dispose === 'function') this._vmRT.dispose(); } catch (e) {}
    // 先遍历 scene：此时远端 group 仍挂在场景中，名牌 SpriteMaterial/CanvasTexture 才能被释放
    disposeScene(this.scene);
    disposeScene(this.viewScene);
    disposeScene(this._vmQuadScene);
    try { if (this.remote && typeof this.remote.dispose === 'function') this.remote.dispose(); } catch (e) {}
    // T3 实现 Hud.dispose()，此处必须可选调用（未实现时静默跳过，不整页抛错）
    try { if (this.hud && typeof this.hud.dispose === 'function') this.hud.dispose(); } catch (e) {}
    try { this.renderer.dispose(); } catch (e) {}
  }
}
