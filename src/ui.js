/* HUD（v1.3.0 · 第 5/7/11/12 章精修 + 批次 2 第 12/26/27/25 章表现层补齐）
 * 对 game.js 的接口完全兼容：HUD 全部现有方法签名、hud.el.* 字段不变；
 * 批次 1 方法：setVolume / damageNumber / setReloadProgress / setCookProgress / setStreak /
 *          setKillConfirm / setRadar / setMVP / setColorBlind。
 * 批次 2 新增（工程主程接线用）：
 *   setMatchStats(stats) / setMatchClock(sec,bl,gr,target) —— 结算完整表格 + 剩余时间；
 *   showMedicWheel(items,onPick) / hideMedicWheel() —— SVG 图标治疗轮盘；
 *   setCondition(cond) —— 疼痛/骨折/流血/回血四态（CSS 类切换，低开销，可一键清除）；
 *   setMedicProgress({p,on}) / setUAV(on) / showStreakBanner(info) / explosionFlash(intensity)。
 *   cf:medic / cf:uav / cf:streakUnlock / cf:concussion 事件兜底（工程可只派事件）。
 * v1.3.2 新增：setBodyStatus(parts) —— 暗区突围式人体状态图（六部位三态，ok/injured/fracture，
 *   纯内联 SVG 剪影 + CSS 类切态 + 受击一次性闪烁；部位键名契约见 BODY_PARTS）。
 * 全项目零 emoji：手雷/武器/爆头/血量/护甲/方向指示全部内联 SVG（src/icons.js）。
 * 治疗读条进度环复用换弹环（reloadRing）样式，与温雷环互斥让位。
 * matchEnd(winTeam,myTeam) 签名不变，setMatchStats 可在其前/后单独调用，字段缺失优雅降级。
 * v1.3.3「阶段 A 止血」T3（本次改动，全部方法签名/显示机制不变）：
 *   P1-5  #scoreboard / #matchEnd 构造时挂 document.body（脱出 #hud 的 z-50 上下文），
 *         id 与 class="hidden" / inline display:none 显示机制保持，T2 冻结输入零改动；
 *   P1-8  setGrenades 脏检查 + 缓存数字/图标节点（零每帧 innerHTML 重建），
 *         雷达 / 血条 / 弹药 / 比分 / ping / 死亡提示同法加脏检查；
 *   P1-13 Hud.dispose()：解绑监听、清定时器与 rAF、释放动态节点，幂等可重复调用。
 */
import { icon } from './icons.js';

const IE = (name, size) => icon(name, size); // 内联 SVG 图标（零 emoji / 零外部请求）

/* v1.3.2 暗区突围式人体状态图：部位键名与顺序为跨成员契约（工程主程按此传参，六键全给）
 * 三态：'ok'=白 / 'injured'=红 / 'fracture'=黑（需手术）；setBodyStatus 幂等，未变化不碰 DOM */
const BODY_PARTS = ['head', 'chest', 'lArm', 'rArm', 'lLeg', 'rLeg'];
const BODY_STATES = ['p-ok', 'p-injured', 'p-fracture'];

export class HUD {
  constructor(opts = {}) {
    this.opts = opts;
    this.isMobile = !!opts.isMobile;
    this.root = document.getElementById('hud');
    if (this.isMobile) this.root.classList.add('mobile');
    /* v1.3.3 T3 · P1-8 / P1-13：脏检查缓存 + 监听/定时器/rAF 登记（实例级，跨局不共享） */
    this._lastGrenades = -1;      // -1 保证首次 setGrenades 必建立静态骨架
    this._grenadeBuilt = false;
    this._last = Object.create(null);
    this._timers = new Set();
    this._rafIds = new Set();
    this._docEvents = [];         // document.addEventListener 的 {type,fn}，供 dispose 解绑
    this._bodyEvents = [];        // 人体图 animationend 的 {el,type,fn}
    this._overlayNodes = [];      // 挂到 body 的 #scoreboard / #matchEnd
    this._disposed = false;
    this.root.innerHTML = `
      <div id="topCenter">
        <span class="scoreSide bl">${IE('shield', 16)}<span id="scoreBL">0</span></span>
        <span id="timerLabel">团队竞技 · <b id="matchTarget">50</b></span>
        <span id="matchClock">${IE('clock', 13)}<b id="matchClockText">--:--</b></span>
        <span class="scoreSide gr"><span id="scoreGR">0</span>${IE('shield', 16)}</span>
      </div>
      <div id="pingBox">${IE('ping', 14)}<span id="pingText">--ms</span></div>
      <div id="killFeed"></div>
      <div id="streakBar" data-ctrl="hudStreak"><span class="stLabel">连杀</span><div class="stTrack"><div class="stFill"></div></div><span class="stUnlock"></span></div>
      <div id="radar" data-ctrl="hudRadar"><svg viewBox="0 0 100 100" class="radarSvg" aria-hidden="true">
        <rect x="6" y="6" width="88" height="88" rx="3" class="rdFrame"/>
        <path d="M6 50h88M50 6v88M18 22h64M18 78h64" class="rdGrid"/>
        <path d="M50 50 L50 14 A36 36 0 0 1 79 27 Z" class="rdCone"/>
        <circle cx="50" cy="50" r="3" class="rdSelf"/>
        <g id="radarBlips"></g></svg></div>
      <div id="crosshair" data-ctrl="hudCrosshair">
        <div id="chT"></div><div id="chB"></div><div id="chL"></div><div id="chR"></div><div id="chDot"></div>
        <svg id="reloadRing" viewBox="0 0 44 44" aria-hidden="true"><circle class="rrBg" cx="22" cy="22" r="18"/><circle class="rrFg" cx="22" cy="22" r="18"/></svg>
        <div id="reloadLabel">${IE('reload', 13)}<span>RELOADING</span></div>
        <svg id="cookRing" viewBox="0 0 44 44" aria-hidden="true"><circle class="crBg" cx="22" cy="22" r="18"/><circle class="crFg" cx="22" cy="22" r="18"/></svg>
        <div id="cookLabel">${IE('cook', 13)}</div>
        <div id="healLabel">${IE('medic', 13)}<span>治疗中</span></div>
      </div>
      <div id="hitmarker"></div>
      <div id="dmgNumbers"></div>
      <div id="damageVignette"></div>
      <div id="dmgIndicators"></div>
      <div id="scopeOverlay"><div class="scopeCircle"></div><svg class="scopeReticle" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="46" class="srEdge"/><path d="M50 4v92M4 50h92" class="srCross"/>
        <circle cx="50" cy="50" r="1.4" class="srDot"/>
        <g class="srMils"><path d="M50 8v6M50 86v6M8 50h6M86 50h6M50 16v4M50 80v4M16 50h4M80 50h4"/></g>
        <g class="srRedDot"><circle cx="50" cy="50" r="2.4"/></g>
        <g class="srHolo"><circle cx="50" cy="50" r="7"/><circle cx="50" cy="50" r="1"/></g>
      </svg><div class="scopeVignette"></div></div>
      <div id="bottomLeft" data-ctrl="hudHealth">
        <div class="statRow">${IE('health', 15)}<span class="statIcon">生命</span><span id="hpTextSmall">100</span></div>
        <div id="healthWrap"><div id="healthBar"></div></div>
        <div class="statRow">${IE('armor', 14)}<span class="statIcon small">护甲</span></div>
        <div id="armorWrap"><div id="armorBar"></div></div>
        <div id="hpText">100</div>
      </div>
      <div id="bodyStatus" class="all-ok">
        <svg id="bodySvg" viewBox="0 0 44 88" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <circle data-part="head" class="bp p-ok" cx="22" cy="9" r="6.5"/>
          <rect data-part="lArm" class="bp p-ok" x="5.5" y="18.5" width="6.5" height="23" rx="3"/>
          <rect data-part="rArm" class="bp p-ok" x="32" y="18.5" width="6.5" height="23" rx="3"/>
          <rect data-part="chest" class="bp p-ok" x="13.5" y="18" width="17" height="25" rx="4"/>
          <rect data-part="lLeg" class="bp p-ok" x="14.5" y="45" width="7" height="36" rx="3"/>
          <rect data-part="rLeg" class="bp p-ok" x="22.5" y="45" width="7" height="36" rx="3"/>
        </svg>
        <div id="bodySurgery">${IE('medic', 10)}<span>需手术</span></div>
      </div>
      <div id="bottomRight" data-ctrl="hudAmmo">
        <div id="weaponName">${IE('ammo', 14)}<span>AK-47</span></div>
        <div class="ammoLine"><span id="ammoMag">30</span><span id="ammoRes">/ 90</span></div>
      </div>
      <div id="grenadeCount"></div>
      <div id="centerMsg"></div>
      <div id="respawnMsg"></div>
      <div id="chatBox"><div id="chatLog"></div></div>
      <div id="scoreboard" class="hidden"></div>
      <div id="conditionFx"><i class="fxPain"></i><i class="fxBleed"></i><i class="fxHeal"></i></div>
      <div id="concussionFx"></div>
      <div id="streakBanner"></div>
      <div id="matchEnd" class="hidden"></div>`;
    this._els();
    this._mountMatchOverlays();   // v1.3.3 P1-5：把结算/计分层挂到 body（幂等）
    this.chatOpen = false;
    this._bindEvents();
    this._applyOpticScope();
    this._initBody();
  }

  /* v1.3.3 T3 · P1-5：#hud 是 z-50 的 stacking context，其内部 z-index 再高也压不过
   * body 级 #touchUI(z-55) 的 lookZone / joyZone（v1.3.1 治疗轮盘即因此改挂 body）。
   * 这里只搬节点：不改 id、不改 class="hidden" 显示机制、不改 this.el.* 引用
   * （T2 的 document.getElementById 与 hud.el.* 仍指向同一对象，冻结输入判定一致）。
   * 模板 CSS 已把两者改为 position:fixed + z-index 70/72 + pointer-events:auto。
   * 幂等：重复调用不重复挂载；并清理上一局残留在 body 上的同名节点。 */
  _mountMatchOverlays() {
    const d = (typeof document !== 'undefined') ? document : null;
    const host = (d && d.body) ? d.body : null;
    if (!host || !host.appendChild) return;
    // 先一次性取出本实例的两个目标节点，再清理残留，最后统一挂载：
    // 若边遍历边挂，第二个 id 的清理会把第一个刚挂好的节点误判为「上一局残留」。
    const nodes = ['scoreboard', 'matchEnd'].map((id) => (d.getElementById ? d.getElementById(id) : null));
    // 清掉上一局残留在 body 上的同名节点（连续重建 HUD 时不累积、不产生重复 id）
    const kids = host.children ? Array.prototype.slice.call(host.children) : [];
    for (const s of kids) {
      if (s && (s.id === 'scoreboard' || s.id === 'matchEnd') && nodes.indexOf(s) < 0 && host.removeChild) {
        try { host.removeChild(s); } catch (e) {}
      }
    }
    for (const node of nodes) {
      if (!node) continue;
      if (node.classList && !node.classList.contains('hidden')) node.classList.add('hidden');
      if (this._overlayNodes.indexOf(node) < 0) this._overlayNodes.push(node);
      if (node.parentNode !== host) host.appendChild(node);  // 真实 DOM 会自动脱离 #hud
    }
  }

  /* v1.3.3 T3 · P1-13：统一登记 setTimeout / rAF，dispose() 一次性清空，
   * 避免连续多局的延时回调在 HUD 销毁后仍持有 DOM 引用。 */
  _later(fn, ms) {
    if (this._disposed) return 0;
    const self = this;
    const id = setTimeout(() => {
      self._timers.delete(id);
      try { fn(); } catch (e) {}
    }, ms);
    this._timers.add(id);
    return id;
  }
  _clear(id) {
    if (!id) return;
    try { clearTimeout(id); } catch (e) {}
    this._timers.delete(id);
  }
  _frame(fn) {
    if (typeof requestAnimationFrame !== 'function') { try { fn(); } catch (e) {} return 0; }
    const self = this;
    const id = requestAnimationFrame(() => {
      self._rafIds.delete(id);
      try { fn(); } catch (e) {}
    });
    this._rafIds.add(id);
    return id;
  }

  /* v1.3.2 人体状态图初始化：解析六部位元素（data-part）并挂一次性动画归位监听 */
  _initBody() {
    this._bodyState = { head: 'ok', chest: 'ok', lArm: 'ok', rArm: 'ok', lLeg: 'ok', rLeg: 'ok' };
    this._bodyParts = {};
    const svg = this.el.bodySvg;
    if (!svg || !svg.querySelectorAll) return;
    const els = svg.querySelectorAll('[data-part]');
    for (const e of els) {
      const key = e.dataset && e.dataset.part;
      if (!key) continue;
      this._bodyParts[key] = e;
      const h = () => e.classList.remove('hit-fx');
      e.addEventListener('animationend', h);
      this._bodyEvents.push({ el: e, type: 'animationend', fn: h });
    }
  }

  _els() {
    const q = (id) => document.getElementById(id);
    this.el = {
      scoreBL: q('scoreBL'), scoreGR: q('scoreGR'), killFeed: q('killFeed'),
      crosshair: q('crosshair'), hitmarker: q('hitmarker'), vignette: q('damageVignette'),
      dmgInd: q('dmgIndicators'), healthBar: q('healthBar'), armorBar: q('armorBar'),
      hpText: q('hpText'), ammoMag: q('ammoMag'), ammoRes: q('ammoRes'), weaponName: q('weaponName'),
      grenadeCount: q('grenadeCount'), centerMsg: q('centerMsg'), respawnMsg: q('respawnMsg'),
      chatLog: q('chatLog'), chatBox: q('chatBox'), scoreboard: q('scoreboard'),
      matchEnd: q('matchEnd'), pingBox: q('pingBox'), scopeOverlay: q('scopeOverlay'),
      // 新增
      topCenter: q('topCenter'), pingText: q('pingText'), dmgNumbers: q('dmgNumbers'),
      reloadRing: q('reloadRing'), reloadLabel: q('reloadLabel'),
      cookRing: q('cookRing'), cookLabel: q('cookLabel'),
      streakBar: q('streakBar'), radar: q('radar'), radarBlips: q('radarBlips'),
      hpTextSmall: q('hpTextSmall'),
      // 批次 2 新增容器
      matchClock: q('matchClock'), matchClockText: q('matchClockText'), matchTarget: q('matchTarget'),
      healLabel: q('healLabel'), conditionFx: q('conditionFx'),
      concussionFx: q('concussionFx'), streakBanner: q('streakBanner'),
      // v1.3.2 人体状态图
      bodyStatus: q('bodyStatus'), bodySvg: q('bodySvg'), bodySurgery: q('bodySurgery'),
    };
  }

  /* 事件联动：换弹进度环 / ADS 准星与瞄具分划 / 开火准星确认 / 瞄具配置变化
   * v1.3.3 T3 · P1-13：统一登记到 this._docEvents，dispose() 可精确解绑；
   * 事件名、detail 字段与回调行为完全不变（T2 事件契约不动）。 */
  _bindEvents() {
    if (typeof document === 'undefined' || !document.addEventListener) return;
    const on = (type, fn) => { document.addEventListener(type, fn); this._docEvents.push({ type, fn }); };
    on('cf:reload', (e) => this.setReloadProgress(e.detail));
    on('cf:ads', (e) => {
      const onAds = !!(e.detail && e.detail.on);
      this.el.crosshair.classList.toggle('ads', onAds);
      // cf:ads 携带 optic（weapons.js emit，AWM 时为 'sniper'）——据实切 overlay 类，1×/狙击分划不混用
      this._applyOpticScope(e.detail && e.detail.optic);
    });
    on('cf:optic', () => this._applyOpticScope());
    on('cf:fire', () => {
      this.el.crosshair.classList.add('firing');
      this._later(() => this.el.crosshair.classList.remove('firing'), 90);
    });
    // 批次 2：治疗 / UAV / 连杀解锁 / 爆炸耳鸣余韵的事件兜底
    //（工程主程既可直接调方法，也可只派事件；ui.js 只监听 document，不重复处理）
    on('cf:medic', (e) => this.setMedicProgress(e && e.detail));
    on('cf:uav', (e) => this.setUAV(!!(e && e.detail && e.detail.on)));
    on('cf:streakUnlock', (e) => this.showStreakBanner(e && e.detail));
    on('cf:concussion', (e) => this.explosionFlash(e && e.detail && e.detail.intensity));
  }

  /* v1.3.1 A3：opticId 合法（含 AWM 固定 'sniper'）则优先采用，否则回退 localStorage cf_optic。
   * setScope(true) 时调用；setScope(false) 只隐藏不清类（下次开镜会重设）。 */
  _applyOpticScope(opticId) {
    const VALID = ['iron', 'reddot', 'holo', 'acog', 'sniper'];
    let optic = (opticId && VALID.indexOf(opticId) >= 0) ? opticId : 'reddot';
    try {
      if (!(opticId && VALID.indexOf(opticId) >= 0) && typeof localStorage !== 'undefined') {
        const v = localStorage.getItem('cf_optic');
        if (v && VALID.indexOf(v) >= 0) optic = v;
      }
    } catch (e) {}
    const so = this.el.scopeOverlay;
    if (so) so.className = 'optic-' + optic;
  }

  /* ---------------- 现有方法（签名全部保持） ----------------
   * v1.3.3 T3 · P1-8：以下每帧写入统一加脏检查，值未变直接 return，
   * 避免 60Hz 下重复 textContent / style / classList 写入触发重排。 */
  setScores(bl, gr) {
    if (this._last.scoresBL === bl && this._last.scoresGR === gr) return;
    this._last.scoresBL = bl; this._last.scoresGR = gr;
    this.el.scoreBL.textContent = bl;
    this.el.scoreGR.textContent = gr;
    this.el.scoreBL.classList.toggle('lead', bl > gr);
    this.el.scoreGR.classList.toggle('lead', gr > bl);
  }
  setPing(v) {
    if (this._last.ping === v) return;
    this._last.ping = v;
    const el = this.el.pingBox;
    if (this.el.pingText) this.el.pingText.textContent = v + 'ms';
    el.classList.toggle('good', v < 60);
    el.classList.toggle('mid', v >= 60 && v < 150);
    el.classList.toggle('bad', v >= 150);
    el.classList.toggle('crit', v >= 250);
  }

  setHealth(hp, armor) {
    const h = Math.max(0, hp), a = Math.max(0, armor);
    if (this._last.hp === h && this._last.armor === a) return;
    this._last.hp = h; this._last.armor = a;
    this.el.healthBar.style.width = h + '%';
    this.el.healthBar.style.background = h > 60
      ? 'linear-gradient(90deg, #58c26a, #2f9e46)'
      : h > 30 ? 'linear-gradient(90deg, #ffc531, #e89a10)'
        : 'linear-gradient(90deg, #ff5a4e, #d32f2f)';
    this.el.armorBar.style.width = a + '%';
    this.el.hpText.textContent = Math.round(h);
    if (this.el.hpTextSmall) this.el.hpTextSmall.textContent = Math.round(h);
    this.el.hpText.classList.toggle('crit', h <= 30);
    this.el.vignette.classList.toggle('crit', h > 0 && h <= 25);
  }

  setAmmo(mag, res, name) {
    const k = String(mag) + '|' + String(res) + '|' + String(name);
    if (this._last.ammo === k) return;
    this._last.ammo = k;
    const m = this.el.ammoMag;
    if (mag === Infinity) { m.textContent = '--'; this.el.ammoRes.textContent = ''; }
    else if (mag === -1) { m.textContent = '--'; this.el.ammoRes.textContent = ''; }
    else {
      m.textContent = mag;
      this.el.ammoRes.textContent = '/ ' + (res === Infinity ? '--' : res);
      const low = typeof mag === 'number' && mag > 0 && mag <= 5;
      m.classList.toggle('low', low);
      m.classList.toggle('dry', mag === 0);
    }
    const wn = this.el.weaponName.querySelector('span');
    if (wn) wn.textContent = name || '';
  }

  setGrenades(n) {
    /* v1.3.3 T3 · P1-8（报告 8.7 补丁示例）：脏检查 + 缓存数字节点，零每帧 innerHTML 重建。
       首次调用一次性建静态骨架（内联 SVG 图标 + 等宽数字 <b>），之后只改 textContent / 显隐；
       n<=0 时隐藏图标、清空数字，与旧实现 innerHTML='' 的视觉一致。方法签名不变。 */
    if (n === this._lastGrenades) return;
    this._lastGrenades = n;
    const box = this.el.grenadeCount;
    if (!box) return;
    if (!this._grenadeBuilt) {
      box.innerHTML = `<span id="grenadeIcon">${IE('grenade', 16)}</span><b id="grenadeNum"></b>`;
      this._grenadeBuilt = true;
    }
    if (!this.el.grenadeNum && typeof document !== 'undefined' && document.getElementById) {
      this.el.grenadeIcon = document.getElementById('grenadeIcon');
      this.el.grenadeNum = document.getElementById('grenadeNum');
    }
    const num = this.el.grenadeNum, ico = this.el.grenadeIcon;
    if (num) num.textContent = n > 0 ? String(n) : '';
    if (ico) ico.style.display = n > 0 ? '' : 'none';
  }

  setScope(on) {
    this.el.scopeOverlay.style.display = on ? 'block' : 'none';
    if (on) this._applyOpticScope();
  }
  setCrosshairSpread(px) { this.el.crosshair.style.setProperty('--spread', px + 'px'); }
  hideCrosshair(v) { this.el.crosshair.style.display = v ? 'none' : 'block'; }

  killMsg(killer, weapon, victim, hs, killerTeam, victimTeam) {
    const wmap = {
      knife: IE('knife', 15), grenade: IE('grenade', 15), awm: IE('scope', 15),
      ak47: IE('crosshair', 15), m4a1: IE('crosshair', 15), mp5: IE('crosshair', 15),
    };
    const wlabel = { awm: 'AWM', ak47: 'AK-47', m4a1: 'M4A1', mp5: 'MP5', knife: '刀', grenade: '雷' };
    const wIcon = (wmap[weapon] || IE('crosshair', 15)) + `<i class="kfWName">${wlabel[weapon] || weapon || ''}</i>`;
    const div = document.createElement('div');
    div.className = 'kfItem';
    div.innerHTML = `<span class="kfName ${killerTeam === 'GR' ? 'gr' : 'bl'}">${this._esc(killer)}</span>` +
      `<span class="kfW">${wIcon}${hs ? `<i class="kfHS">${IE('headshot', 12)}爆头</i>` : ''}</span>` +
      `<span class="kfName ${victimTeam === 'GR' ? 'gr' : 'bl'}">${this._esc(victim)}</span>`;
    this.el.killFeed.appendChild(div);
    this._later(() => div.remove(), 5000);
    while (this.el.killFeed.children.length > 6) this.el.killFeed.firstChild.remove();
  }

  hitmarker(hs, kill) {
    const h = this.el.hitmarker;
    h.classList.remove('show', 'hs', 'kill');
    void h.offsetWidth;
    h.classList.add('show');
    if (hs) h.classList.add('hs');
    if (kill) h.classList.add('kill');
    this._later(() => h.classList.remove('show'), 130);
  }

  damageFrom(angle) {
    // 受击方向弧（SVG 扇形），红色描边 + 屏幕边缘血色
    const div = document.createElement('div');
    div.className = 'dmgInd';
    div.style.transform = `rotate(${angle}rad)`;
    div.innerHTML = `<svg viewBox="0 0 60 60" aria-hidden="true"><path d="M6 54 A26 26 0 0 1 54 54" fill="none" stroke="rgba(255,60,45,0.92)" stroke-width="6" stroke-linecap="round"/></svg>`;
    this.el.dmgInd.appendChild(div);
    this.el.vignette.classList.add('hit');
    this._later(() => this.el.vignette.classList.remove('hit'), 300);
    this._later(() => div.remove(), 900);
  }

  center(text, dur = 2) {
    this.el.centerMsg.textContent = text;
    this.el.centerMsg.classList.add('show');
    this._clear(this._ct);
    this._ct = this._later(() => this.el.centerMsg.classList.remove('show'), dur * 1000);
  }

  respawn(text) {
    // v1.3.3 P1-8：死亡倒计时/重生提示每帧写入，脏检查避免重复 innerHTML 解析
    if (this._last.respawn === text) return;
    this._last.respawn = text;
    this.el.respawnMsg.innerHTML = text;
    this.el.respawnMsg.style.display = text ? 'block' : 'none';
  }

  chat(from, text) {
    const div = document.createElement('div');
    div.innerHTML = `<b>${this._esc(from)}:</b> ${this._esc(text)}`;
    this.el.chatLog.appendChild(div);
    while (this.el.chatLog.children.length > 7) this.el.chatLog.firstChild.remove();
    this.el.chatBox.classList.add('visible');
    this._clear(this._chatT);
    this._chatT = this._later(() => { if (!this.chatOpen) this.el.chatBox.classList.remove('visible'); }, 6000);
  }

  openChat() {
    this.chatOpen = true;
    this.el.chatBox.classList.add('visible');
    let input = document.getElementById('chatInput');
    if (!input) {
      input = document.createElement('input');
      input.id = 'chatInput'; input.maxLength = 60; input.placeholder = '按 Enter 发送…';
      this.el.chatBox.appendChild(input);
    }
    input.style.display = 'block'; input.value = '';
    this._later(() => input.focus(), 50);
    return input;
  }
  closeChat() {
    this.chatOpen = false;
    const input = document.getElementById('chatInput');
    if (input) input.style.display = 'none';
    this.el.chatBox.classList.remove('visible');
  }

  scoreboard(players, myId, roomName) {
    const sorted = [...players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    const mvp = sorted[0];
    const rows = sorted.map((p, i) => `
      <div class="sbRow ${p.dead ? 'sbDead' : ''} ${p.id === myId ? 'sbMe' : ''} ${mvp && p.id === mvp.id ? 'sbMvp' : ''}">
        <span class="sbRank">${i + 1}</span>
        <span class="sbName ${p.team === 'GR' ? 'gr' : 'bl'}">${this._esc(p.name)}</span>
        <span>${p.kills}</span><span>${p.deaths}</span><span>${p.ping || '-'}</span>
      </div>`).join('');
    const bl = players.filter(p => p.team === 'BL').reduce((s, p) => s + p.kills, 0);
    const gr = players.filter(p => p.team === 'GR').reduce((s, p) => s + p.kills, 0);
    this.el.scoreboard.innerHTML = `
      <div class="sbTitle">${IE('medic', 18)} 运输船 · 团队竞技 <small>${this._esc(roomName || '')}</small></div>
      <div class="sbHead"><span>#</span><span>玩家</span><span>击杀</span><span>死亡</span><span>延迟</span></div>
      ${rows}
      <div class="sbTeams"><span class="bl">潜伏者 ${bl}</span><span class="gr">保卫者 ${gr}</span></div>`;
  }

  matchEnd(winTeam, myTeam) {
    // 保留签名不变；胜负信息落缓存，由 _renderMatchEnd 统一渲染（setMatchStats 可前/后/单独调用）
    this._meWin = winTeam;
    this._meTeam = myTeam;
    this._renderMatchEnd();
  }
  matchEndHide() { this.el.matchEnd.classList.add('hidden'); }

  show(v) {
    this.root.style.display = v ? 'block' : 'none';
    /* v1.3.3 P1-5：结算/计分层已挂到 body，不再随 #hud 一起隐藏；隐藏 HUD 时
       同步复位显示态，保持「回大厅不残留结算面板」的原有行为（hidden 机制不变）。 */
    if (!v) {
      for (const el of [this.el.matchEnd, this.el.scoreboard]) {
        try { if (el && el.classList) el.classList.add('hidden'); } catch (e) {}
      }
    }
  }

  /* ---------------- 新增方法（供工程主程按需接线） ---------------- */
  setVolume(v) {
    // UI 音量总控（契约 2 列出的方法名）：写入 CSS 变量供 HUD 音浪条使用
    this.root.style.setProperty('--ui-volume', String(Math.max(0, Math.min(1, v))));
  }

  damageNumber(dmg, hs) {
    if (!this.el.dmgNumbers) return;
    const d = document.createElement('div');
    d.className = 'dmgNum' + (hs ? ' hs' : '');
    d.textContent = (hs ? '' : '') + Math.round(dmg);
    d.style.left = (48 + (Math.random() - 0.5) * 8) + '%';
    d.style.top = (44 + (Math.random() - 0.5) * 6) + '%';
    this.el.dmgNumbers.appendChild(d);
    this._later(() => d.remove(), 750);
  }

  setReloadProgress(detail) {
    if (!this.el.reloadRing) return;
    const on = !!(detail && detail.on);
    // 治疗期间换弹环被借用，忽略换弹结束事件以免清掉治疗进度
    if (this._medicMode && !on) return;
    const p = detail ? Math.max(0, Math.min(1, Number(detail.p) || 0)) : 0;
    const C = 2 * Math.PI * 18;
    this.el.reloadRing.classList.toggle('on', on);
    this.el.reloadLabel.classList.toggle('on', on);
    const fg = this.el.reloadRing.querySelector('.rrFg');
    if (fg) { fg.style.strokeDasharray = String(C); fg.style.strokeDashoffset = String(C * (1 - p)); }
  }

  setCookProgress(p, danger) {
    if (!this.el.cookRing) return;
    // 批次 2：治疗进行中温雷环让位给治疗环（复用换弹环），避免双环叠加打架
    if (this._medicMode) {
      this.el.cookRing.classList.remove('on', 'danger');
      this.el.cookLabel.classList.remove('on');
      return;
    }
    const on = (Number(p) || 0) > 0;
    const C = 2 * Math.PI * 18;
    this.el.cookRing.classList.toggle('on', on);
    this.el.cookLabel.classList.toggle('on', on);
    this.el.cookRing.classList.toggle('danger', !!danger);
    const fg = this.el.cookRing.querySelector('.crFg');
    if (fg) { fg.style.strokeDasharray = String(C); fg.style.strokeDashoffset = String(C * (1 - Math.max(0, Math.min(1, p)))); }
  }

  setStreak(kills, target, unlocked) {
    if (!this.el.streakBar) return;
    const fill = this.el.streakBar.querySelector('.stFill');
    const unlock = this.el.streakBar.querySelector('.stUnlock');
    if (fill) fill.style.width = Math.max(0, Math.min(100, (kills / (target || 3)) * 100)) + '%';
    if (unlock) unlock.innerHTML = unlocked ? IE(unlocked, 15) : '';
    this.el.streakBar.classList.toggle('ready', !!unlocked);
  }

  setKillConfirm() {
    this.el.crosshair.classList.add('kill');
    this._later(() => this.el.crosshair.classList.remove('kill'), 220);
  }

  setRadar(blips) {
    if (!this.el.radarBlips) return;
    // blips: [{x,y,enemy}] 归一化 0..1
    // v1.3.3 P1-8：序列化后脏检查，内容未变不重建雷达圆点 SVG（零每帧 innerHTML 解析）
    const html = (blips || []).map(b =>
      `<circle cx="${6 + b.x * 88}" cy="${6 + b.y * 88}" r="2.2" class="${b.enemy ? 'rdEnemy' : 'rdAlly'}"/>`).join('');
    if (this._last.radar === html) return;
    this._last.radar = html;
    this.el.radarBlips.innerHTML = html;
  }

  setMVP(name, stats) {
    const el = document.getElementById('meMvpName');
    if (el) el.textContent = name || '-';
    const sub = this.el.matchEnd.querySelector('.meSub');
    if (sub && stats) sub.textContent = `MVP ${name} · ${stats.kills || 0} 击杀 / ${stats.deaths || 0} 阵亡`;
  }

  setColorBlind(on) {
    const v = !!on;
    this.root.classList.toggle('cb-mode', v);
    /* v1.3.3 P1-5：#scoreboard 已挂到 body，body 同步加类让计分板阵营色规则继续生效
       （模板已补 body.cb-mode #scoreboard ... 选择器），可访问性零回退。 */
    try {
      if (typeof document !== 'undefined' && document.body && document.body.classList) {
        document.body.classList.toggle('cb-mode', v);
      }
    } catch (e) {}
  }

  /* ---------------- 批次 2 · 结算与比分时钟（C1） ---------------- */
  setMatchClock(sec, bl, gr, target) {
    const el = this.el.matchClockText || this.el.matchClock;
    if (el) {
      const t = Number(sec);
      if (isFinite(t) && t >= 0) {
        const s = Math.max(0, Math.floor(t));
        const mm = String(Math.floor(s / 60)).padStart(2, '0');
        const ss = String(s % 60).padStart(2, '0');
        el.textContent = mm + ':' + ss;
        if (this.el.matchClock) this.el.matchClock.classList.toggle('urgent', s <= 30);
      } else {
        el.textContent = '--:--';
      }
    }
    if (target !== undefined && target !== null && this.el.matchTarget) this.el.matchTarget.textContent = String(target);
    if (bl !== undefined && gr !== undefined) this.setScores(bl, gr);
  }

  setMatchStats(stats) {
    this._meStats = (stats && typeof stats === 'object') ? stats : {};
    if (this._meWin === undefined && this._meStats.winTeam) this._meWin = this._meStats.winTeam;
    if (this._meTeam === undefined && this._meStats.myTeam) this._meTeam = this._meStats.myTeam;
    this._renderMatchEnd();
  }

  /* 完整结算表格：击杀 / 死亡 / 爆头率 / 总伤害 / 命中率 / MVP 高亮 + 阵营色 + SVG 图标 +
   * 经验条动画 + 再来一局 / 换服务器 / 回大厅。matchEnd 与 setMatchStats 任意顺序都走这里。 */
  _renderMatchEnd() {
    const s = (this._meStats && typeof this._meStats === 'object') ? this._meStats : {};
    const winTeam = this._meWin || s.winTeam || 'BL';
    const myTeam = this._meTeam || s.myTeam || 'BL';
    const win = winTeam === myTeam;
    const teamName = winTeam === 'GR' ? '保卫者' : '潜伏者';
    const cls = winTeam === 'GR' ? 'gr' : 'bl';
    const num = (v) => {
      if (v === undefined || v === null || v === '') return '--';
      const n = Number(v);
      return isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(1)) : this._esc(v);
    };
    const rate = (v) => {
      if (v === undefined || v === null || v === '') return '--';
      let n = Number(v);
      if (!isFinite(n)) return '--';
      if (n > 1) n = n / 100;   // 允许 0..1 比率或 0..100 百分比
      return (Math.max(0, Math.min(1, n)) * 100).toFixed(1) + '%';
    };
    let dur = '--';
    if (s.duration !== undefined && s.duration !== null && isFinite(Number(s.duration))) {
      const t = Math.max(0, Math.round(Number(s.duration)));
      dur = Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
    }
    const rows = [
      ['击杀 KILLS', 'crosshair', num(s.kills)],
      ['死亡 DEATHS', 'skull', num(s.deaths)],
      ['爆头率 HEADSHOT', 'headshot', rate(s.headshots)],
      ['总伤害 DAMAGE', 'hit', num(s.damage)],
      ['命中率 ACCURACY', 'scope', rate(s.accuracy)],
      ['对局时长 TIME', 'clock', dur],
    ];
    const table = `<div class="meTable">${rows.map(([label, ic, val]) =>
      `<div class="meCell"><span class="meCellK">${IE(ic, 15)}<i>${label}</i></span><b class="meCellV">${val}</b></div>`).join('')}</div>`;
    const mvpOn = !!s.mvp;
    const mvpName = typeof s.mvp === 'string' ? s.mvp
      : (s.mvp && typeof s.mvp === 'object' ? (s.mvp.name || 'MVP') : (mvpOn ? 'MVP' : '-'));
    this.el.matchEnd.innerHTML = `
      <div class="meCard ${cls}">
        <div class="meTitle ${cls}">${teamName}获胜</div>
        <div class="meSub">${win ? '任务完成！干得漂亮' : '再接再厉，战士'}</div>
        ${table}
        <div class="meStats">
          <div class="meStat mvpRow ${mvpOn ? 'isMvp' : ''}"><span>本局 MVP</span><b>${IE('mvp', 16)} <i id="meMvpName">${this._esc(mvpName)}</i></b></div>
          <div class="meStat"><span>经验</span><div class="meXp"><div class="meXpFill"></div></div></div>
        </div>
        <div class="meBtns">
          <button type="button" class="gbtn primary" data-me="rematch">${IE('refresh', 16)} 再来一局</button>
          <button type="button" class="gbtn ghost" data-me="change">${IE('swap', 16)} 换服务器</button>
          <button type="button" class="gbtn danger" data-me="lobby">${IE('exit', 16)} 回大厅</button>
        </div>
        <div class="meSub small">10 秒后自动开始新一局</div>
      </div>`;
    this.el.matchEnd.classList.remove('hidden');
    const xp = this.el.matchEnd.querySelector('.meXpFill');
    if (xp) {
      const tick = () => { xp.style.width = '78%'; };
      this._frame(tick);
    }
    // 再来一局收起面板；换服务器 / 回大厅复用 game.js 的 #exitMatchBtn（无需 game.js 改动）
    this.el.matchEnd.querySelectorAll('[data-me]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.dataset.me === 'rematch') { this.matchEndHide(); this.center('新一局准备中…', 2); return; }
        const ex = document.getElementById('exitMatchBtn');
        if (ex && ex.click) ex.click();
        this.matchEndHide();
      });
    });
  }

  /* ---------------- 批次 2 · 治疗轮盘 / 状态四态（C2） ---------------- */
  showMedicWheel(items, onPick) {
    this.hideMedicWheel();
    const list = Array.isArray(items) ? items : [];
    const root = document.createElement('div');
    root.id = 'medicWheel';
    root.className = 'medicWheel';
    const hub = document.createElement('div');
    hub.className = 'medicHub';
    hub.innerHTML = `${IE('medic', 20)}<span>选择治疗物品</span>`;
    root.appendChild(hub);
    this._medicWheelBtns = [];
    const n = list.length || 1;
    list.forEach((it, i) => {
      it = (it && typeof it === 'object') ? it : {};
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gbtn-round medicOpt';
      btn.setAttribute('role', 'button');
      btn.setAttribute('aria-label', String(it.name || '治疗物品'));
      const id = (it.id == null ? i : it.id);
      btn.dataset.medicId = String(id);
      const ang = (i / n) * Math.PI * 2 - Math.PI / 2;
      const R = 96;
      btn.style.setProperty('--wx', (Math.cos(ang) * R).toFixed(1) + 'px');
      btn.style.setProperty('--wy', (Math.sin(ang) * R).toFixed(1) + 'px');
      btn.innerHTML =
        `<span class="rbIcon">${IE(it.icon || 'medic', 24)}</span>` +
        `<span class="medicOptName">${this._esc(it.name || '治疗')}</span>` +
        `<span class="medicOptMeta">${it.time != null ? this._esc(it.time) + 's' : ''}${it.count != null ? ' x' + this._esc(it.count) : ''}</span>`;
      btn.addEventListener('click', () => {
        try { if (typeof onPick === 'function') onPick(id); } catch (e) {}
        this.hideMedicWheel();
      });
      root.appendChild(btn);
      this._medicWheelBtns.push({ el: btn, id });
    });
    // v1.3.1 A2 修复：挂 body（而不是 #hud）——#hud 的 stacking context 内 z-index:62 压不过
    // #touchUI(55) 的 #lookZone，触摸事件被吃掉；挂 body 后 62 直接压过 55，按钮可点。
    document.body.appendChild(root);
    this._medicWheel = root;
    return root;
  }
  hideMedicWheel() {
    const w = this._medicWheel;
    if (w && w.parentNode && w.parentNode.removeChild) w.parentNode.removeChild(w);
    else if (w && w.style) w.style.display = 'none';
    this._medicWheel = null;
    this._medicWheelBtns = [];
  }

  /* 四态全靠 CSS 类切换（零每帧 DOM）；传 {} / null / undefined 一键全部清除 */
  setCondition(cond) {
    const c = (cond && typeof cond === 'object') ? cond : {};
    const pain = Math.max(0, Math.min(1, Number(c.pain) || 0));
    const root = this.root;
    if (!root) return;
    root.classList.toggle('cond-pain', pain > 0);
    root.classList.toggle('cond-fracture', !!c.fracture);
    root.classList.toggle('cond-bleeding', !!c.bleeding);
    root.classList.toggle('cond-healing', !!c.healing);
    if (pain !== this._painV) { this._painV = pain; root.style.setProperty('--pain', String(pain)); }
  }

  /* 治疗读条：复用换弹环（reloadRing / .rrFg 样式）显示，温雷环让位。
   * 支持 setMedicProgress({p,on}) / setMedicProgress(p, on)；由 cf:medic 事件自动驱动。 */
  setMedicProgress(a, b) {
    const d = (a && typeof a === 'object') ? a : { p: a, on: b };
    const on = !!d.on;
    const p = Math.max(0, Math.min(1, Number(d.p) || 0));
    this._medicMode = on;
    const ring = this.el.reloadRing, label = this.el.reloadLabel, heal = this.el.healLabel;
    if (!ring) return;
    const C = 2 * Math.PI * 18;
    ring.classList.toggle('on', on);
    ring.classList.toggle('medic', on);
    if (label) label.classList.remove('on');
    if (heal) heal.classList.toggle('on', on);
    const fg = ring.querySelector('.rrFg');
    if (fg) { fg.style.strokeDasharray = String(C); fg.style.strokeDashoffset = String(C * (1 - p)); }
    if (on && this.el.cookRing) {
      this.el.cookRing.classList.remove('on', 'danger');
      this.el.cookLabel.classList.remove('on');
    }
  }

  /* ---------------- v1.3.2 · 人体状态图（暗区突围式，工程主程接线用） ----------------
   * setBodyStatus(parts)：parts 形如 { head:'ok', chest:'injured', lArm:'fracture', ... }，
   * 六键全给（BODY_PARTS 契约顺序）；对象由工程复用传入，这里只读值不缓存引用。
   * 三态：ok=白 / injured=红 / fracture=黑（需手术）；缺键/非法值按 'ok' 处理。
   * 幂等：状态未变化的部位不重写 DOM/类；变红/变黑瞬间触发一次性 hit-fx 脉冲动画
   * （0.6s，animationend 自动归位；同状态重复调用不重启动画）。
   * 全 'ok' 时整块降不透明度到 0.55（.all-ok），有伤恢复 1；存在 fracture 显示「需手术」提示。
   * 死亡/重生时工程传全 'ok'，本方法自然归位。 */
  setBodyStatus(parts) {
    const p = (parts && typeof parts === 'object') ? parts : {};
    if (!this._bodyState) this._initBody();
    const norm = (v) => (v === 'injured' || v === 'fracture') ? v : 'ok';
    let allOk = true, hasFracture = false;
    for (const key of BODY_PARTS) {
      const st = norm(p[key]);
      allOk = allOk && st === 'ok';
      hasFracture = hasFracture || st === 'fracture';
      if (st === this._bodyState[key]) continue; // 幂等：未变化不碰 DOM
      const el = this._bodyParts && this._bodyParts[key];
      if (el) {
        el.classList.remove(...BODY_STATES, 'hit-fx');
        el.classList.add('p-' + st);
        if (st !== 'ok') { void el.offsetWidth; el.classList.add('hit-fx'); } // 受击闪烁（一次性）
      }
      this._bodyState[key] = st;
    }
    const root = this.el.bodyStatus;
    if (root) root.classList.toggle('all-ok', allOk);
    if (this.el.bodySurgery) this.el.bodySurgery.classList.toggle('show', hasFracture);
  }

  /* ---------------- 批次 2 · 连杀表现（C4） ---------------- */
  setUAV(on) { if (this.el.radar) this.el.radar.classList.toggle('uav', !!on); }

  showStreakBanner(info) {
    const META = {
      3: ['无人侦察机 UAV', 'uav'], 5: ['炸弹小飞机', 'airstrike'], 6: ['空投补给', 'airdrop'],
      7: ['精准空袭', 'airstrike'], 10: ['攻击直升机', 'helicopter'],
    };
    let tier = null, name = null, iconName = null;
    if (typeof info === 'number') tier = info;
    else if (info && typeof info === 'object') { tier = info.tier != null ? info.tier : info.streak; name = info.name; iconName = info.icon; }
    const meta = META[tier] || ['连杀奖励解锁', 'streak'];
    name = name || meta[0];
    iconName = iconName || meta[1];
    const b = this.el.streakBanner;
    if (!b) return;
    b.innerHTML = `<span class="sbIcon">${IE(iconName, 26)}</span>` +
      `<span class="sbText"><i>连杀奖励解锁</i><b>${this._esc(name)}</b></span>` +
      `<span class="sbTier">${tier != null ? this._esc(tier) + ' KILLS' : ''}</span>`;
    b.classList.remove('show');
    void b.offsetWidth;
    b.classList.add('show');
    this._clear(this._bannerT);
    this._bannerT = this._later(() => b.classList.remove('show'), 2200);
  }

  /* ---------------- 批次 2 · 爆炸耳鸣余韵后的轻视觉白噪/色差（C5） ---------------- */
  explosionFlash(intensity) {
    const fx = this.el.concussionFx;
    if (!fx) return;
    const k = Math.max(0, Math.min(1, Number(intensity) || 0.6));
    fx.style.setProperty('--concussion', String(k));
    fx.classList.remove('show');
    void fx.offsetWidth;
    fx.classList.add('show');
    this._clear(this._concT);
    this._concT = this._later(() => fx.classList.remove('show'), 620);
  }

  _esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* ---------------- v1.3.3 T3 · P1-13：Hud.dispose() ----------------
   * T2 的 Game.dispose() 用
   *   `if (this.hud && typeof this.hud.dispose === 'function') this.hud.dispose()`
   * 可选调用。本方法解绑本实例注册的 document 监听与人体图 animationend 监听、
   * 清空所有登记的 setTimeout / rAF、移除动态创建的节点（治疗轮盘、聊天输入、
   * killFeed / 伤害飘字 / 受击方向弧 / 聊天记录的动态子、以及挂到 body 的结算层），
   * 并复位结算层显示态。幂等：重复调用直接返回；不改 id、不改任何方法签名、
   * 不动 #hud 根节点（下一局 root.innerHTML 会重建它）。 */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    // 1) document 事件监听（cf:reload / cf:ads / cf:optic / cf:fire / cf:medic / cf:uav / ...）
    if (typeof document !== 'undefined' && document.removeEventListener) {
      for (const h of this._docEvents) {
        try { document.removeEventListener(h.type, h.fn); } catch (e) {}
      }
    }
    this._docEvents.length = 0;
    // 2) 人体状态图的动画归位监听
    for (const h of this._bodyEvents) {
      try { if (h.el && h.el.removeEventListener) h.el.removeEventListener(h.type, h.fn); } catch (e) {}
    }
    this._bodyEvents.length = 0;
    // 3) 定时器 / 动画帧
    for (const id of this._timers) { try { clearTimeout(id); } catch (e) {} }
    this._timers.clear();
    for (const id of this._rafIds) {
      try { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id); } catch (e) {}
    }
    this._rafIds.clear();
    // 4) 动态创建的节点
    try { this.hideMedicWheel(); } catch (e) {}
    const dropChildren = (el) => {
      if (!el || !el.children) return;
      const kids = Array.prototype.slice.call(el.children);
      for (const c of kids) { try { if (el.removeChild) el.removeChild(c); } catch (e) {} }
    };
    dropChildren(this.el.killFeed);
    dropChildren(this.el.dmgNumbers);
    dropChildren(this.el.dmgInd);
    dropChildren(this.el.chatLog);
    const d = (typeof document !== 'undefined') ? document : null;
    const chatInput = (d && d.getElementById) ? d.getElementById('chatInput') : null;
    if (chatInput && chatInput.parentNode && chatInput.parentNode.removeChild) {
      try { chatInput.parentNode.removeChild(chatInput); } catch (e) {}
    }
    // 5) 挂到 body 的结算/计分层：复位 hidden 后移除，避免跨局残留 / 重复 id
    for (const node of this._overlayNodes) {
      try { if (node.classList) node.classList.add('hidden'); } catch (e) {}
      try {
        if (node.parentNode && node.parentNode.removeChild) node.parentNode.removeChild(node);
      } catch (e) {}
    }
    this._overlayNodes.length = 0;
    this.chatOpen = false;
  }
}
