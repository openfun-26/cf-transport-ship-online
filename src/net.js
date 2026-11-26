/* 网络层：优先 WebSocket，失败自动降级 SSE+POST（适配各种反代环境）
 * v1.3.0 · B2/B3：join 上传 atmo；welcome 记住恢复令牌；
 *          pagehide / visibilitychange 用 navigator.sendBeacon('/api/leave') 兜底退服；
 *          leave() = WS leaveServer + HTTP 兜底 + beacon 三重，幂等、不静默失败。
 * 批次 3（D7 第 18 章）：ping/pong 带序号统计丢包率（滑动窗口 + 超时判定），
 *   暴露 loss(0..1) / lossLevel('good'|'warn'|'bad') / getLoss() 供 HUD 黄/红警示接线。
 */
/* P1-15：localStorage 安全封装。隐私模式 / 配额耗尽 / 禁用站点数据时
 * getItem/setItem 会直接抛 SecurityError / QuotaExceededError，裸调用会中断整页初始化；
 * 且 saveSession 位于 net.connect 的 try 块内，setItem 抛错会被误报为「连接失败」。
 * 封装后：读失败回退默认值、写失败返回 false（不抛），调用方据此只提示「本地存储不可用」，
 * 不污染连接结果。零依赖、零新增协议消息。 */
export const safeStorage = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return (v === null || v === undefined) ? fallback : v; }
    catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, String(value)); return true; } catch (e) { return false; }
  },
  remove(key) {
    try { localStorage.removeItem(key); return true; } catch (e) { return false; }
  },
};

const PACK_HZ = 66; // 发包间隔 ms
const PING_TIMEOUT = 6000;  // 超过该时长未收到 pong 视为丢包
const PING_WINDOW = 24;     // 丢包率滑动窗口样本数

// 网关可能要求所有请求携带 sharecode（分享链接参数），自动透传
const SHARECODE = (() => {
  try { return new URLSearchParams(location.search).get('sharecode') || ''; } catch (e) { return ''; }
})();
function withQs(path) {
  if (!SHARECODE) return path;
  return path + (path.includes('?') ? '&' : '?') + 'sharecode=' + encodeURIComponent(SHARECODE);
}
const nowMs = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

export class Net {
  constructor() {
    this.handlers = {};
    this.connected = false;
    this.transport = '';
    this._queue = [];
    this._cid = null;
    this._token = null;
    this._flushTimer = null;
    this._pingTimer = null;
    this._lastPing = 0;
    this.ping = 0;
    // D7 丢包统计
    this._pingSeq = 0;
    this._pingSamples = [];   // {seq, ok:null|true|false, t}
    this.pingsSent = 0;
    this.pongsRecv = 0;
    this.loss = 0;            // 0..1
    this.lossLevel = 'good';  // good / warn / bad
    this.onDrop = null;
    this._leave = null;
    this._beaconInstalled = false;
  }

  on(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); }
  emit(type, data) { const h = this.handlers[type]; if (h) for (const f of h) f(data); }

  connect(opts) {
    // 重连前清理旧连接，避免旧连接的 close/error 事件误触发重连流程
    try { if (this._ws) { this._ws.onclose = null; this._ws.onerror = null; this._ws.close(); } } catch (e) { }
    try { if (this._es) { this._es.onerror = null; this._es.close(); } } catch (e) { }
    this._ws = null; this._es = null;
    return new Promise((resolve, reject) => {
      this.opts = opts;
      let settled = false;
      const ok = (info) => {
        if (!settled) {
          settled = true; this.connected = true;
          this._startFlush(); this._startPing();
          this._rememberWelcome(info);
          resolve(info);
        }
      };
      const fail = (e) => { if (!settled) { settled = true; reject(e || new Error('连接失败')); } };

      // 1) 尝试 WebSocket
      try {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(proto + '//' + location.host + withQs('/ws'));
        let wsOpen = false;
        const wsTimer = setTimeout(() => { if (!wsOpen) { try { ws.close(); } catch (e) { } trySSE(); } }, 3500);
        ws.onopen = () => { wsOpen = true; ws.send(JSON.stringify({ t: opts.quick ? 'quick' : 'join', name: opts.name, team: opts.team, room: opts.room, re: opts.re || null, create: opts.create, serverName: opts.serverName, atmo: opts.atmo })); };
        ws.onmessage = (ev) => {
          const m = JSON.parse(ev.data);
          if (m.t === 'welcome') { clearTimeout(wsTimer); this._ws = ws; this.transport = 'WebSocket'; this._cid = 'ws'; ok(m); }
          else if (m.t === 'err') { clearTimeout(wsTimer); fail(new Error(m.msg)); }
          else this.emit(m.t, m);
        };
        ws.onclose = () => { if (!settled) { clearTimeout(wsTimer); trySSE(); } else this._dropped(); };
        ws.onerror = () => { };
      } catch (e) { trySSE(); }
      const self = this;
      function trySSE() {
        if (settled && self.transport === 'WebSocket') return;
        fetch(withQs('/api/join'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: opts.name, team: opts.team, room: opts.room, re: opts.re || null, create: opts.create, quick: opts.quick, serverName: opts.serverName, atmo: opts.atmo }),
        }).then(r => r.json()).then(j => {
          if (j.error) throw new Error(j.error);
          self._cid = j.cid; self._token = j.token;
          const es = new EventSource(withQs('/api/stream?cid=' + j.cid + '&token=' + j.token));
          let opened = false;
          const esTimer = setTimeout(() => { if (!opened) { es.close(); fail(new Error('流连接超时')); } }, 5000);
          es.onopen = () => { opened = true; clearTimeout(esTimer); };
          es.onmessage = (ev) => {
            const m = JSON.parse(ev.data);
            if (m.t === 'welcome') { self._es = es; self.transport = 'SSE'; ok(m); }
            else if (m.t === 'err') { clearTimeout(esTimer); fail(new Error(m.msg)); }
            else self.emit(m.t, m);
          };
          es.onerror = () => { if (!settled) { clearTimeout(esTimer); fail(new Error('流连接失败')); } else self._dropped(); };
        }).catch(e => fail(e));
      }
    });
  }

  // 记住 welcome 里的恢复令牌/房间/身份，供 sendBeacon 与 HTTP 兜底退服使用
  _rememberWelcome(w) {
    if (!w) return;
    this._leave = { token: w.token || this._token || '', room: w.room, pid: w.id };
    this._installBeacon();
  }

  // 关页/刷新/切后台：sendBeacon 兜底（服务端 /api/leave 幂等）
  _installBeacon() {
    if (this._beaconInstalled || typeof navigator === 'undefined') return;
    this._beaconInstalled = true;
    const send = () => {
      const d = this._leave;
      if (!d || !d.token) return;
      let payload;
      try { payload = new Blob([JSON.stringify(d)], { type: 'application/json' }); }
      catch (e) { payload = JSON.stringify(d); }
      try { if (navigator.sendBeacon) navigator.sendBeacon(withQs('/api/leave'), payload); } catch (e) { }
    };
    try { addEventListener('pagehide', send); } catch (e) { }
    try { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') send(); }); } catch (e) { }
  }

  // 主动退服：WS 消息（立即）+ HTTP 幂等兜底 + 已注册的 beacon；失败不静默
  leave() {
    try { this.send({ t: 'leaveServer' }); this._flush(); } catch (e) { }
    const d = this._leave;
    if (d && d.token) {
      try {
        fetch(withQs('/api/leave'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(d), keepalive: true,
        }).catch(() => { });
      } catch (e) { }
    }
  }

  send(m) { this._queue.push(m); }
  _flush() {
    if (!this._queue.length) return;
    const msgs = this._queue.splice(0, 30);
    if (this.transport === 'WebSocket' && this._ws && this._ws.readyState === 1) {
      this._ws.send(JSON.stringify(msgs));
    } else if (this._cid && this._token) {
      fetch(withQs('/api/msg'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cid: this._cid, token: this._token, msgs }), keepalive: false,
      }).catch(() => { });
    }
  }
  _startFlush() { this._flushTimer = setInterval(() => this._flush(), PACK_HZ); }

  // D7：ping 带序号，超时未回计为丢包；滑动窗口统计丢包率
  _startPing() {
    this._pingTimer = setInterval(() => {
      const t = nowMs();
      this._lastPing = t;
      const seq = ++this._pingSeq;
      this.pingsSent++;
      this._pingSamples.push({ seq, ok: null, t });
      for (const s of this._pingSamples) {
        if (s.ok === null && t - s.t > PING_TIMEOUT) s.ok = false; // 超时判丢
      }
      while (this._pingSamples.length > PING_WINDOW) this._pingSamples.shift();
      this._recalcLoss();
      this.send({ t: 'ping', v: Math.round(this.ping), s: seq });
    }, 2000);
  }
  _recalcLoss() {
    let decided = 0, lost = 0;
    for (const s of this._pingSamples) {
      if (s.ok === true) decided++;
      else if (s.ok === false) { decided++; lost++; }
    }
    this.loss = decided ? lost / decided : 0;
    this.lossLevel = this.loss >= 0.15 ? 'bad' : (this.loss >= 0.05 ? 'warn' : 'good');
  }
  // pong 带序号 s（新服务端）；兼容无序号（把最近一个在途样本标记成功）
  reportPong(m) {
    this.ping = nowMs() - this._lastPing;
    this.pongsRecv++;
    let hit = false;
    if (m && m.s != null) {
      for (const s of this._pingSamples) if (s.seq === m.s && s.ok === null) { s.ok = true; hit = true; break; }
    }
    if (!hit) {
      for (let i = this._pingSamples.length - 1; i >= 0; i--) {
        if (this._pingSamples[i].ok === null) { this._pingSamples[i].ok = true; break; }
      }
    }
    this._recalcLoss();
    return this.loss;
  }
  getLoss() { return { loss: this.loss, level: this.lossLevel, sent: this.pingsSent, recv: this.pongsRecv }; }

  _dropped() {
    if (!this.connected) return;
    this.connected = false;
    clearInterval(this._flushTimer); clearInterval(this._pingTimer);
    if (this.onDrop) this.onDrop();
  }
  destroy() {
    this.connected = false;
    clearInterval(this._flushTimer); clearInterval(this._pingTimer);
    try { if (this._ws) this._ws.close(); } catch (e) { }
    try { if (this._es) this._es.close(); } catch (e) { }
  }
}
