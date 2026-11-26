/* 程序化音效（v1.3.0 · 第 10/28 章增强）：WebAudio 合成，零外部音频资源、零网络依赖。
 * A9：3D PannerNode(HRTF) 方位音频；材质化脚步（金属/木/水/集装箱顶 × 跑/走/蹲）；
 *     枪声三层（近场爆音 / 中频机械 / 远场回声，AK 沉 / M4 脆 / AWM 炸 / MP5 快）；
 *     换弹三段机械音 + 拉栓 + 切枪 + 空仓挂机；爆炸低频 40~80Hz + 耳鸣余韵；
 *     海浪/船体吱呀/风声环境床随氛围变化；UI 四种音；master/sfx/ui/ambience 三路（四总线）音量。
 * 现有方法签名全部保持：shot / reload / ui / jump / explode / hurt / death / killConfirm / setVolume 等；
 * game.js 调用的 dryFire / hitmark / headshot / grenadeBounce / step / land / win / lose 均保留（step/new 参数为可选）。
 * 新增方法：setListener / shotAt / bolt / switchWeapon / dryBolt / adsSound / ui(kind) / setAmbience / setVolume(v,channel)
 */
export class AudioFX {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.sfxBus = null;
    this.uiBus = null;
    this.ambBus = null;
    this.volume = 0.8;
    this._amb = null;
    this._creakT = 0;
    this._night = false;
  }

  ensure() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return true; }
    try {
      const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return false;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
      // 三路音量总线（+ master 总控）
      this.sfxBus = this.ctx.createGain(); this.sfxBus.gain.value = 1; this.sfxBus.connect(this.master);
      this.uiBus = this.ctx.createGain(); this.uiBus.gain.value = 1; this.uiBus.connect(this.master);
      this.ambBus = this.ctx.createGain(); this.ambBus.gain.value = 1; this.ambBus.connect(this.master);
      return true;
    } catch (e) { return false; }
  }

  /* setVolume(v) 保持总控语义；setVolume(v, channel) 支持 'sfx' / 'ui' / 'ambience' 三路 */
  setVolume(v, channel) {
    if (!channel || channel === 'master') { this.volume = v; if (this.master) this.master.gain.value = v; return; }
    const bus = channel === 'sfx' ? this.sfxBus : channel === 'ui' ? this.uiBus : channel === 'ambience' ? this.ambBus : null;
    if (bus) bus.gain.value = v;
  }

  _noiseBuf(dur) {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, Math.max(1, Math.floor(sr * dur)), sr);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /* 3D PannerNode(HRTF)：给音源挂空间定位；无位置时返回目标总线 */
  _panner(pos, bus) {
    if (!pos || !this.ctx.createPanner) return bus;
    try {
      const p = this.ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 4; p.maxDistance = 140; p.rolloffFactor = 1.1;
      if (p.positionX) { p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z; }
      else if (p.setPosition) p.setPosition(pos.x, pos.y, pos.z);
      p.connect(bus);
      return p;
    } catch (e) { return bus; }
  }

  /* 听者位置/朝向（yaw 与 game.js 一致：视线 = (-sin yaw, 0, -cos yaw)） */
  setListener(pos, yaw) {
    if (!this.ctx || !this.ctx.listener) return;
    try {
      const l = this.ctx.listener, t = this.ctx.currentTime;
      const fx = -Math.sin(yaw || 0), fz = -Math.cos(yaw || 0);
      if (l.positionX) {
        l.positionX.setValueAtTime(pos.x, t); l.positionY.setValueAtTime(pos.y, t); l.positionZ.setValueAtTime(pos.z, t);
        l.forwardX.setValueAtTime(fx, t); l.forwardY.setValueAtTime(0, t); l.forwardZ.setValueAtTime(fz, t);
        l.upX.setValueAtTime(0, t); l.upY.setValueAtTime(1, t); l.upZ.setValueAtTime(0, t);
      } else if (l.setPosition) {
        l.setPosition(pos.x, pos.y, pos.z); l.setOrientation(fx, 0, fz, 0, 1, 0);
      }
    } catch (e) {}
  }

  _burst({ dur = 0.15, freq = 900, q = 1, gain = 0.5, type = 'bandpass', pitchEnd = 0.4, delay = 0, out = null, pos = null } = {}) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const dest = pos ? this._panner(pos, out || this.sfxBus) : (out || this.sfxBus);
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuf(dur + 0.05);
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.setValueAtTime(freq, t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, freq * pitchEnd), t0 + dur);
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(dest);
    src.start(t0); src.stop(t0 + dur + 0.05);
  }

  _tone({ dur = 0.1, freq = 440, end = 220, gain = 0.3, type = 'sine', delay = 0, out = null, pos = null } = {}) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const dest = pos ? this._panner(pos, out || this.sfxBus) : (out || this.sfxBus);
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, end), t0 + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g); g.connect(dest);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }

  /* ---------- 枪声三层（近场爆音 / 中频机械 / 远场回声） ----------
   * shot(kind, dist) 保持原签名；shotAt(kind, worldPos) 走 HRTF 空间定位。 */
  shot(kind, dist = 0, pos = null) {
    if (!this.ensure()) return;
    const att = Math.max(0.08, 1 - dist / 70);
    const P = { pos, out: this.sfxBus };
    const layers = {
      ak:   { near: [0.24, 620, 0.62, 0.7], mech: [0.10, 1500, 0.30], echo: [0.34, 260, 0.16], low: [130, 58], gap: 0.07 },
      m4:   { near: [0.17, 1150, 0.50, 0.9], mech: [0.08, 2100, 0.26], echo: [0.26, 380, 0.13], low: [170, 78], gap: 0.05 },
      mp5:  { near: [0.11, 1450, 0.40, 1.1], mech: [0.06, 2400, 0.22], echo: [0.20, 460, 0.10], low: [190, 92], gap: 0.035 },
      awm:  { near: [0.52, 400, 0.82, 0.55], mech: [0.14, 900, 0.34], echo: [0.60, 180, 0.20], low: [95, 36], gap: 0.10 },
      pistol:{ near: [0.13, 1250, 0.42, 1], mech: [0.07, 2000, 0.2], echo: [0.2, 420, 0.1], low: [160, 70], gap: 0.05 },
      knife:{ near: [0.09, 3000, 0.25, 1], mech: [0.04, 1800, 0.1], echo: [0.12, 900, 0.06], low: [240, 120], gap: 0.02 },
    }[kind] || { near: [0.16, 1000, 0.45, 0.9], mech: [0.08, 1800, 0.25], echo: [0.25, 350, 0.12], low: [160, 70], gap: 0.05 };
    // 层 1：近场爆音（噪声 burst + 低频冲击）
    this._burst({ dur: layers.near[0], freq: layers.near[1], gain: layers.near[2] * att, q: layers.near[3], type: 'bandpass', pitchEnd: 0.32, ...P });
    this._tone({ dur: layers.near[0] * 0.7, freq: layers.low[0], end: layers.low[1], gain: 0.34 * att, type: 'triangle', ...P });
    // 层 2：中频机械（枪机动作）
    this._burst({ dur: layers.mech[0], freq: layers.mech[1], gain: layers.mech[2] * att, type: 'bandpass', q: 1.4, pitchEnd: 0.5, delay: 0.012, ...P });
    // 层 3：远场回声（船体金属空间感，随距离增强）
    const echoGain = (layers.echo[2] + Math.min(0.18, dist / 240)) * att;
    this._burst({ dur: layers.echo[0], freq: layers.echo[1], gain: echoGain, type: 'lowpass', q: 0.7, pitchEnd: 0.4, delay: layers.gap, ...P });
    if (kind === 'awm') this._burst({ dur: 0.7, freq: 2300, gain: 0.12 * att, delay: 0.06, ...P });
  }
  shotAt(kind, worldPos) { this.shot(kind, 0, worldPos); }

  /* ---------- 机械音细节 ---------- */
  dryFire() { if (this.ensure()) { this._burst({ dur: 0.05, freq: 2500, gain: 0.15 }); this._tone({ dur: 0.03, freq: 900, end: 500, gain: 0.1, type: 'square' }); } }
  reload() {
    if (!this.ensure()) return;
    // 三段：弹匣脱扣 → 插入卡榫 → 拍实（+ 拉机柄复位）
    this._burst({ dur: 0.06, freq: 1800, gain: 0.3 }); this._tone({ dur: 0.05, freq: 620, end: 380, gain: 0.16, type: 'square' });
    this._burst({ dur: 0.08, freq: 1200, gain: 0.3, delay: 0.18 });
    this._tone({ dur: 0.06, freq: 300, end: 180, gain: 0.14, type: 'triangle', delay: 0.2 });
    this._burst({ dur: 0.05, freq: 2200, gain: 0.25, delay: 0.5 });
    this._burst({ dur: 0.04, freq: 1600, gain: 0.18, delay: 0.62 }); // 拉机柄复位
  }
  bolt() { // AWM 拉栓：后拉 - 旋转开锁 - 前推 - 下压闭锁
    if (!this.ensure()) return;
    this._burst({ dur: 0.09, freq: 800, gain: 0.24, type: 'bandpass' });
    this._tone({ dur: 0.07, freq: 420, end: 260, gain: 0.14, type: 'triangle', delay: 0.1 });
    this._burst({ dur: 0.07, freq: 1400, gain: 0.22, delay: 0.28 });
    this._tone({ dur: 0.05, freq: 260, end: 160, gain: 0.12, type: 'square', delay: 0.4 });
  }
  switchWeapon() {
    if (!this.ensure()) return;
    this._burst({ dur: 0.07, freq: 700, gain: 0.2, type: 'bandpass' });
    this._tone({ dur: 0.06, freq: 340, end: 240, gain: 0.12, type: 'triangle', delay: 0.14 });
  }
  dryBolt() { if (this.ensure()) { this._burst({ dur: 0.06, freq: 1100, gain: 0.2 }); this._tone({ dur: 0.04, freq: 500, end: 300, gain: 0.1, type: 'square' }); } }
  adsSound() { if (this.ensure()) this._burst({ dur: 0.05, freq: 900, gain: 0.1, type: 'lowpass' }); }

  hitmark() { if (this.ensure()) this._tone({ dur: 0.06, freq: 1500, end: 1100, gain: 0.25, type: 'square', out: this.uiBus }); }
  headshot() {
    if (!this.ensure()) return;
    this._tone({ dur: 0.08, freq: 2100, end: 1500, gain: 0.3, type: 'square', out: this.uiBus });
    this._tone({ dur: 0.1, freq: 2600, end: 1900, gain: 0.2, type: 'square', delay: 0.05, out: this.uiBus });
  }
  hurt() { if (this.ensure()) { this._burst({ dur: 0.2, freq: 300, gain: 0.5, type: 'lowpass' }); this._tone({ dur: 0.15, freq: 90, end: 50, gain: 0.4, type: 'triangle' }); } }
  explode(dist = 0) {
    if (!this.ensure()) return;
    const att = Math.max(0.15, 1 - dist / 60);
    // 低频冲击 40~80Hz + 中频碎片 + 高频爆裂 + 耳鸣余韵
    this._tone({ dur: 0.8, freq: 72, end: 40, gain: 0.62 * att, type: 'sine' });
    this._tone({ dur: 0.7, freq: 58, end: 36, gain: 0.5 * att, type: 'triangle' });
    this._burst({ dur: 0.9, freq: 260, gain: 0.9 * att, type: 'lowpass' });
    this._burst({ dur: 0.3, freq: 2600, gain: 0.3 * att, type: 'highpass' });
    // 耳鸣：高频正弦缓慢衰减
    this._tone({ dur: 1.8, freq: 4200, end: 3600, gain: 0.06 * att, type: 'sine', delay: 0.05 });
    this._tone({ dur: 1.5, freq: 5300, end: 4800, gain: 0.035 * att, type: 'sine', delay: 0.08 });
  }
  grenadeBounce() { if (this.ensure()) this._tone({ dur: 0.07, freq: 500, end: 300, gain: 0.15, type: 'triangle' }); }

  /* 材质化脚步：metal / wood / water / container × run / walk / crouch（无参调用保持原行为） */
  step(material = 'metal', mode = 'run') {
    if (!this.ensure()) return;
    const cfg = {
      metal:     { freq: 520, q: 1.2, base: 0.10, type: 'bandpass' },
      wood:      { freq: 320, q: 0.9, base: 0.09, type: 'lowpass' },
      water:     { freq: 900, q: 0.6, base: 0.12, type: 'bandpass' },
      container: { freq: 240, q: 1.0, base: 0.11, type: 'lowpass' },
    }[material] || { freq: 500, q: 1, base: 0.09, type: 'lowpass' };
    const mul = mode === 'crouch' ? 0.4 : mode === 'walk' ? 0.7 : 1;
    this._burst({ dur: 0.05, freq: cfg.freq + Math.random() * 180, q: cfg.q, gain: cfg.base * mul, type: cfg.type });
    if (material === 'metal' || material === 'container') this._tone({ dur: 0.05, freq: 180, end: 110, gain: 0.05 * mul, type: 'triangle' });
  }
  jump() { if (this.ensure()) this._burst({ dur: 0.07, freq: 700, gain: 0.1, type: 'lowpass' }); }
  land(v = 0.5) { if (this.ensure()) this._burst({ dur: 0.1, freq: 380, gain: 0.12 + v * 0.15, type: 'lowpass' }); }
  death() { if (this.ensure()) this._tone({ dur: 0.5, freq: 220, end: 60, gain: 0.4, type: 'sawtooth' }); }
  killConfirm() { if (this.ensure()) { this._tone({ dur: 0.1, freq: 900, end: 1200, gain: 0.22, type: 'sine', out: this.uiBus }); this._tone({ dur: 0.14, freq: 1300, end: 1700, gain: 0.18, type: 'sine', delay: 0.08, out: this.uiBus }); } }
  win() { if (!this.ensure()) return; [523, 659, 784, 1046].forEach((f, i) => this._tone({ dur: 0.3, freq: f, end: f, gain: 0.2, delay: i * 0.15, out: this.uiBus })); }
  lose() { if (!this.ensure()) return; [400, 340, 280, 200].forEach((f, i) => this._tone({ dur: 0.35, freq: f, end: f * 0.8, gain: 0.2, delay: i * 0.16, out: this.uiBus })); }

  /* UI 四种音：hover / click / success / fail（无参 ui() 保持 click 语义） */
  ui(kind = 'click') {
    if (!this.ensure()) return;
    if (kind === 'hover') this._tone({ dur: 0.04, freq: 620, end: 780, gain: 0.07, type: 'sine', out: this.uiBus });
    else if (kind === 'success') { this._tone({ dur: 0.12, freq: 660, end: 990, gain: 0.16, type: 'sine', out: this.uiBus }); this._tone({ dur: 0.16, freq: 990, end: 1320, gain: 0.12, type: 'sine', delay: 0.1, out: this.uiBus }); }
    else if (kind === 'fail') { this._tone({ dur: 0.16, freq: 320, end: 180, gain: 0.16, type: 'square', out: this.uiBus }); }
    else this._tone({ dur: 0.05, freq: 800, end: 1000, gain: 0.12, out: this.uiBus });
  }

  /* 环境床：海浪（低频噪声 LFO）/ 风声（带通）/ 船体金属吱呀（偶发），随氛围 day/dusk/night 变化 */
  setAmbience(atmo = 'day') {
    if (!this.ensure()) return;
    this._night = atmo === 'night';
    if (this._amb) { try { this._amb.src.stop(); this._amb.lfo.stop(); this._amb.creak && clearTimeout(this._amb.creak); } catch (e) {} this._amb = null; }
    const src = this.ctx.createBufferSource(); src.buffer = this._noiseBuf(2.5); src.loop = true;
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = this._night ? 240 : (atmo === 'dusk' ? 360 : 520);
    const g = this.ctx.createGain(); g.gain.value = this._night ? 0.055 : 0.04;
    const lfo = this.ctx.createOscillator(); lfo.frequency.value = 0.11; // 海浪起伏
    const lg = this.ctx.createGain(); lg.gain.value = 0.022;
    lfo.connect(lg); lg.connect(g.gain);
    src.connect(lp); lp.connect(g); g.connect(this.ambBus);
    src.start(); lfo.start();
    const amb = { src, lfo, g, lp, creak: null };
    const creak = () => {
      if (this._amb !== amb) return;
      // 船体金属吱呀：低频滑音，夜晚更稀疏空旷
      this._tone({ dur: 0.7, freq: 120 + Math.random() * 60, end: 70, gain: this._night ? 0.05 : 0.035, type: 'sawtooth', out: this.ambBus });
      amb.creak = setTimeout(creak, (this._night ? 9000 : 6000) + Math.random() * 6000);
    };
    amb.creak = setTimeout(creak, 4000);
    this._amb = amb;
  }
  stopAmbience() { if (this._amb) { try { this._amb.src.stop(); this._amb.lfo.stop(); clearTimeout(this._amb.creak); } catch (e) {} this._amb = null; } }

  /* P1-13：每局重建 Game 会新建 AudioFX；不关闭 AudioContext 会在连续进出对局后
   * 累积到浏览器上下文上限（约 6 局）导致音效失效。close() 返回 Promise，静默吞掉拒绝。 */
  dispose() {
    this.stopAmbience();
    try {
      if (this.ctx && typeof this.ctx.close === 'function') {
        const p = this.ctx.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) {}
    this.ctx = null; this.master = null;
    this.sfxBus = null; this.uiBus = null; this.ambBus = null;
  }
}
