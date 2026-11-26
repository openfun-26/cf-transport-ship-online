/* 移动端触屏控制（v1.3.0 · 第 5/8/21/31 章）
 * 左摇杆 + 右滑动视角 + 半透明正圆按钮（src/buttons.js 统一生成，SVG 图标，零 emoji）。
 * 现有 onAction 动作名全部保留：jump / crouchToggle / reload / grenade / nextWeapon / scope / scoreToggle / pause。
 * 新增动作名（供工程主程在 game.js 按需接线）：
 *   cookNade, cookRelease, melee, medic, prone, sprint, streak, layout, quickCmd。
 * 与 src/layout.js 联动：所有按钮/摇杆带 data-ctrl，构造时 HudLayout.apply() 落 CSS 变量；
 * 编辑态（window.HudLayout.editing）下 bindPress 冻结动作，点按钮绝不开火。
 * 动态 DOM id 全部保留：touchUI / joyZone / joyBase / joyKnob / lookZone / btnFire / btnJump /
 * btnCrouch / btnReload / btnNade / btnSwap / btnScope / btnScore / btnPause（另新增若干按钮 id）。
 */
import { makeRoundButton, bindPress, vibrate, VIB } from './buttons.js';
import { icon } from './icons.js';
import { HudLayout } from './layout.js';

/* P1-16：触屏热区硬保底 56 CSS px（报告 8.4.2 / 契约 §4 T2）。
 * 尺寸最终以 T3 模板 CSS 的 --rbtn-size 为准（见 _applyTemplateSize），此处数值仅作为
 * 「模板不可用时」的内联兜底，全部 >= 56px；缩放只由 layout.js 的 --ctrl-scale 单一来源负责。 */
export const MIN_HIT_PX = 56;
/* 按钮定义：id / 图标 / 尺寸 / 现有动作 / 新增动作 / 布局控件 id / 标签 */
export const BUTTONS = [
  { id: 'btnFire',    icon: 'fire',       size: 78, primary: true, ctrl: 'btnFire',   title: '开火',           down: 'fireDown', up: 'fireUp' },
  { id: 'btnJump',    icon: 'jump',       size: 60, ctrl: 'btnJump',   title: '跳跃',           act: 'jump' },
  { id: 'btnCrouch',  icon: 'crouch',     size: 60, ctrl: 'btnCrouch', title: '下蹲',           act: 'crouchToggle' },
  { id: 'btnProne',   icon: 'prone',      size: 56, ctrl: 'btnProne',  title: '趴下',           act: 'prone' },
  { id: 'btnReload',  icon: 'reload',     size: 60, ctrl: 'btnReload', title: '换弹',           act: 'reload' },
  { id: 'btnSwap',    icon: 'swap',       size: 60, ctrl: 'btnSwap',   title: '切枪',           act: 'nextWeapon' },
  { id: 'btnNade',    icon: 'grenade',    size: 60, ctrl: 'btnNade',   title: '手雷（长按温雷）', act: 'grenade', nade: true },
  { id: 'btnMelee',   icon: 'melee',      size: 56, ctrl: 'btnMelee',  title: '近战',           act: 'melee' },
  { id: 'btnMedic',   icon: 'medic',      size: 56, ctrl: 'btnMedic',  title: '治疗',           act: 'medic' },
  { id: 'btnScope',   icon: 'scope',      size: 60, ctrl: 'btnScope',  title: '开镜',           act: 'scope' },
  { id: 'btnSprint',  icon: 'sprint',     size: 56, ctrl: 'btnSprint', title: '冲刺',           act: 'sprint' },
  { id: 'btnStreak',  icon: 'streak',     size: 56, ctrl: 'btnStreak', title: '连杀奖励',       act: 'streak' },
  { id: 'btnQuickCmd',icon: 'radar',      size: 56, ctrl: 'btnQuickCmd', title: '快捷指令',      act: 'quickCmd' },
  { id: 'btnLayout',  icon: 'settings',   size: 56, ctrl: 'btnLayout', title: '自定义布局',     act: 'layout' },
  { id: 'btnScore',   icon: 'scoreboard', size: 56, ctrl: 'btnScore',  title: '计分板',         act: 'scoreToggle' },
  { id: 'btnPause',   icon: 'menu',       size: 56, ctrl: 'btnPause',  title: '暂停菜单',       act: 'pause' },
];

export class TouchControls {
  constructor(opts = {}) {
    this.onAction = opts.onAction || (() => {});
    this.input = { moveX: 0, moveZ: 0, fire: false, lookDX: 0, lookDY: 0 };
    this.enabled = false;
    this._build();
    // 应用 HUD 布局（CSS 变量落值）；同时确保 layout.js 已进入 bundle
    try { if (HudLayout && HudLayout.apply) HudLayout.apply(); } catch (e) {}
  }

  _build() {
    const root = document.createElement('div');
    root.id = 'touchUI';
    root.innerHTML = `
      <div id="joyZone" data-ctrl="joyZone"><div id="joyBase"><div id="joyKnob"></div></div></div>
      <div id="lookZone"></div>`;
    document.body.appendChild(root);

    const joyZone = root.querySelector('#joyZone');
    const joyBase = root.querySelector('#joyBase');
    const joyKnob = root.querySelector('#joyKnob');
    const lookZone = root.querySelector('#lookZone');

    /* ---- 圆形按钮（全部 SVG 图标，半透明正圆，显式无 clip-path/方角） ---- */
    for (const b of BUTTONS) {
      const el = makeRoundButton({ id: b.id, iconName: b.icon, size: Math.max(MIN_HIT_PX, b.size), primary: b.primary, action: b.act || '', title: b.title });
      if (!el) continue;
      el.dataset.ctrl = b.ctrl;
      root.appendChild(el);
      this._applyTemplateSize(el);
      this._wireButton(el, b);
    }

    /* ---- 左摇杆（touch 事件，保留现有手感） ---- */
    let joyId = null, joyCX = 0, joyCY = 0;
    let lookId = null, lookX = 0, lookY = 0;
    const R = 55, DEAD = 0.12;
    joyZone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0];
      joyId = t.identifier; joyCX = t.clientX; joyCY = t.clientY;
      joyBase.style.display = 'block';
      joyBase.style.left = (t.clientX - R) + 'px';
      joyBase.style.top = (t.clientY - R) + 'px';
      joyKnob.style.transform = 'translate(0px,0px)';
    }, { passive: false });
    const joyMove = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== joyId) continue;
        e.preventDefault();
        let dx = t.clientX - joyCX, dy = t.clientY - joyCY;
        const len = Math.hypot(dx, dy);
        if (len > R) { dx = dx / len * R; dy = dy / len * R; }
        joyKnob.style.transform = `translate(${dx}px,${dy}px)`;
        const mag = Math.hypot(dx, dy) / R;
        if (mag < DEAD) { this.input.moveX = 0; this.input.moveZ = 0; }
        else {
          const k = (mag - DEAD) / (1 - DEAD) / mag;
          this.input.moveX = dx * k; this.input.moveZ = -dy * k;
        }
      }
    };
    const joyEnd = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== joyId) continue;
        joyId = null; this.input.moveX = 0; this.input.moveZ = 0; joyBase.style.display = 'none';
      }
    };
    joyZone.addEventListener('touchmove', joyMove, { passive: false });
    joyZone.addEventListener('touchend', joyEnd);
    joyZone.addEventListener('touchcancel', joyEnd);

    /* ---- 右滑动视角 ---- */
    lookZone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0];
      if (lookId === null) { lookId = t.identifier; lookX = t.clientX; lookY = t.clientY; }
    }, { passive: false });
    lookZone.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== lookId) continue;
        e.preventDefault();
        this.input.lookDX += (t.clientX - lookX);
        this.input.lookDY += (t.clientY - lookY);
        lookX = t.clientX; lookY = t.clientY;
      }
    }, { passive: false });
    const lookEnd = (e) => { for (const t of e.changedTouches) if (t.identifier === lookId) lookId = null; };
    lookZone.addEventListener('touchend', lookEnd);
    lookZone.addEventListener('touchcancel', lookEnd);

    /* ---- 对局内长按 HUD 空白区 0.6s 进入布局编辑（第 31.3 快捷入口） ---- */
    let blankT = 0;
    root.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.gbtn-round, #joyZone')) return;
      clearTimeout(blankT);
      blankT = setTimeout(() => { try { HudLayout.open && HudLayout.open(); } catch (err) {} }, 600);
    });
    ['pointerup', 'pointercancel', 'pointermove'].forEach(ev => root.addEventListener(ev, () => clearTimeout(blankT)));
  }

  /* P1-16：makeRoundButton 会写内联 --rbtn-size，内联优先级高于模板断点 CSS，
   * 会让 T3 在模板里做的尺寸/几何修正失效（且内联尺寸 + --ctrl-scale 形成双重尺寸来源）。
   * 先移除内联值并读模板计算宽度：>=56px 就完全交给模板；<56px 或无 CSS 环境则
   * 写回 56px 内联保底。缩放仍只由 layout.js 的 --ctrl-scale 一处负责。 */
  _applyTemplateSize(el) {
    if (!el || !el.style) return;
    try { if (el.style.removeProperty) el.style.removeProperty('--rbtn-size'); } catch (e) { return; }
    let cssW = 0;
    try { if (typeof getComputedStyle === 'function') cssW = parseFloat(getComputedStyle(el).width) || 0; } catch (e) {}
    if (!(cssW >= MIN_HIT_PX)) {
      try { el.style.setProperty('--rbtn-size', MIN_HIT_PX + 'px'); } catch (e) {}
    }
  }

  _wireButton(el, b) {
    const emit = (name, extra) => { try { this.onAction(name, extra); } catch (e) {} };
    if (b.nade) {
      // 短按 = 现有 grenade（立即投掷）；长按 320ms = 新增 cookNade（温雷开始）/ cookRelease（松手投出）
      let cookTimer = 0, cooked = false;
      bindPress(el, {
        vibrateMs: VIB.click,
        onDown: () => {
          cooked = false;
          el.classList.add('cooking');
          cookTimer = setTimeout(() => { cooked = true; el.classList.add('sel'); emit('cookNade'); vibrate(VIB.hit); }, 320);
        },
        onUp: () => {
          clearTimeout(cookTimer);
          el.classList.remove('cooking', 'sel');
          if (cooked) emit('cookRelease');
          else emit('grenade');
        },
      });
      return;
    }
    if (b.down === 'fireDown') {
      bindPress(el, {
        vibrateMs: VIB.fire, hold: true,
        onDown: () => { this.input.fire = true; el.classList.add('sel'); emit('fireStart'); },
        onUp: () => { this.input.fire = false; el.classList.remove('sel'); emit('fireEnd'); },
      });
      return;
    }
    bindPress(el, {
      vibrateMs: VIB.click,
      onDown: () => {
        if (b.act === 'layout') {
          // 布局入口：本地直接打开编辑器（不依赖 game.js 接线），同时回传动作名供工程主程可选接线
          try { HudLayout.open && HudLayout.open(); } catch (e) {}
        }
        if (b.act === 'crouchToggle' || b.act === 'scope' || b.act === 'scoreToggle' || b.act === 'prone') {
          el.classList.toggle('sel');
        }
        if (b.act) emit(b.act);
      },
      onUp: () => {},
    });
  }

  setEnabled(v) {
    this.enabled = v;
    const el = document.getElementById('touchUI');
    if (el) el.style.display = v ? 'block' : 'none';
    if (v) { try { HudLayout.apply && HudLayout.apply(); } catch (e) {} }
  }

  consumeLook() {
    const dx = this.input.lookDX, dy = this.input.lookDY;
    this.input.lookDX = 0; this.input.lookDY = 0;
    return [dx, dy];
  }
}
