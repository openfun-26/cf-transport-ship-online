/* T4 独立质量门 · 协议契约静态核对 · v1.3.3「阶段 A 止血」
 * 独立复跑：node tests/qa-v133-static.mjs
 * 只读产品源码，不修改任何文件；失败非零退出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const results = [];
function ck(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function info(s) { console.log('INFO ' + s); }
function section(t) { console.log('\n--- ' + t + ' ---'); }

// 顶层逗号/分号感知的分割（跳过括号内嵌套），用于解析对象字面量字段与数组元素
function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    if (ch === sep && depth === 0) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function keysOf(objLiteralTail) {
  return new Set(splitTop(objLiteralTail).map((part) => {
    const i = part.indexOf(':');
    return (i < 0 ? part : part.slice(0, i)).trim();
  }).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k)));
}
// 客户端 this.net.send({ t:'xxx', ... }) 的实发字段集合（含简写属性）
function clientSendFields(src, t) {
  const out = [];
  const re = new RegExp("this\\.net\\.send\\(\\{\\s*t:\\s*'" + t + "'\\s*,([\\s\\S]*?)\\}\\s*\\)", 'g');
  let m;
  while ((m = re.exec(src))) out.push(keysOf(m[1]));
  return out;
}
// 服务端 handleMessage 中某 case 块读取的 m.xxx 集合
function serverCaseBlock(src, t, nextT) {
  const a = src.indexOf("case '" + t + "':");
  const b = src.indexOf("case '" + nextT + "':", a + 1);
  return a < 0 || b < 0 ? '' : src.slice(a, b);
}
function readFields(block) {
  return new Set([...block.matchAll(/\bm\.([A-Za-z_$][\w$]*)/g)].map((x) => x[1]));
}
const eqSet = (a, b) => a.size === b.size && [...a].every((k) => b.has(k));
const fmtSet = (s) => '{' + [...s].sort().join(',') + '}';

const server = R('server.js');
const game = R('src/game.js');
const remote = R('src/remote.js');
const net = R('src/net.js');
const ui = R('src/ui.js');
const medics = R('src/medics.js');
const tpl = R('index.template.html');

/* ---------------- 1. grenade / boom 字段集合一一对应 ---------------- */
section('1. 客户端实发字段 vs 服务端读取字段（§2.2 / §6 R1）');
for (const [t, nextT] of [['grenade', 'boom'], ['boom', 'leaveServer']]) {
  const cs = clientSendFields(game, t);
  const ss = readFields(serverCaseBlock(server, t, nextT));
  const expect = t === 'grenade' ? ['o', 'v', 'fuse', 'nid'] : ['x', 'y', 'z', 'nid'];
  ck(`${t}: 客户端存在实发点 (${cs.length} 处)`, cs.length >= 2, `count=${cs.length}`);
  ck(`${t}: 服务端读取集合 = ${fmtSet(new Set(expect))}`, eqSet(ss, new Set(expect)), `server=${fmtSet(ss)}`);
  let allEq = true;
  cs.forEach((s, i) => {
    const ok = eqSet(s, ss);
    if (!ok) allEq = false;
    ck(`${t}: 第 ${i + 1} 处实发字段与服务端的确一一对应`, ok, `client=${fmtSet(s)} server=${fmtSet(ss)}`);
  });
  if (cs.length >= 2) ck(`${t}: 全部实发点字段一致`, allEq);
}
// 服务端广播（§2.2 要求 grenade/boom 广播带 nid）
ck('服务端 grenade 广播带 nid', /room\.broadcast\(\{\s*t:\s*'grenade',[^}]*\bnid\b/.test(server), 'server.js case grenade');
ck('服务端 boom 广播带 nid', /room\.broadcast\(\{\s*t:\s*'boom',[^}]*\bnid\b/.test(server), 'server.js settleBoom');
ck('客户端 n.on(boom) 按 nid 对齐本地实体', /n\.on\('boom'[\s\S]{0,600}m\.nid/.test(game), 'src/game.js');
ck('net.send 仅入队/JSON 序列化，不改字段', /send\(m\)\s*\{\s*this\._queue\.push\(m\);?\s*\}/.test(net), 'src/net.js:163');

/* ---------------- 2. inHand 时序 ---------------- */
section('2. inHand 路径先 grenade 后 boom（§2.2 / R2）');
const ihA = game.indexOf('if (opts.inHand) {');
const ihB = game.indexOf('const fuse = opts.fuse', ihA);
const ih = game.slice(ihA, ihB);
const gi = ih.indexOf("t: 'grenade'"), bi = ih.indexOf("t: 'boom'");
ck('inHand 分支存在且 grenade 在 boom 之前', ihA >= 0 && gi >= 0 && bi > gi, `grenade@${gi} boom@${bi}`);
ck('inHand grenade 的 fuse≈0 且 v=[0,0,0]（R2 温雷补偿前提）', /fuse:\s*0,\s*nid/.test(ih) && /v:\s*\[0,\s*0,\s*0\]/.test(ih));

/* ---------------- 3. snapshot.ps 15 字段 ---------------- */
section('3. snapshot.ps 仍 15 字段（§2.3）');
const psM = /ps\.push\(\[([\s\S]*?)\]\);/.exec(server);
const psItems = psM ? splitTop(psM[1]) : [];
ck('ps.push 恰好 15 个字段', psItems.length === 15, `count=${psItems.length} :: ${psItems.map((x) => x.slice(0, 18)).join(' | ')}`);
ck('remote.js 解析仍依赖 ps[13]/ps[14]（name/team）', /p\.p\[13\]/.test(remote) && /p\.p\[14\]/.test(remote), 'src/remote.js:358');
ck('snapshot 返回结构含 t/ps/time 且逐接收者下发', /return\s*\{\s*t:\s*'state',\s*ps,\s*time:\s*now\s*\}/.test(server) && /function broadcastState\(room\)/.test(server));

/* ---------------- 4. 构建占位符 ---------------- */
section('4. 构建契约');
ck('index.template.html 仍保留 /*__BUNDLE__*/ 占位符', /\/\*__BUNDLE__\*\//.test(tpl), 'index.template.html:1048');

/* ---------------- 5. 零 emoji（dist/ 之外） ---------------- */
section('5. 零 emoji（全项目源码与模板，排除 dist/ 与 node_modules）');
function walk(rel) {
  const out = [];
  const full = path.join(ROOT, rel);
  const st = fs.statSync(full);
  if (st.isFile()) { if (/\.(js|mjs|cjs|html|md|json|css|sh|bat|txt)$/.test(rel)) out.push(rel); return out; }
  for (const f of fs.readdirSync(full)) {
    if (['node_modules', 'dist', '.git', '.cache', 'logs'].includes(f)) continue;
    out.push(...walk(path.join(rel, f)));
  }
  return out;
}
const scanFiles = ['server.js', 'src', 'index.template.html', 'tests', 'build.mjs', 'start.sh', 'start.bat', 'package.json', 'README.md', 'VERSION.md'].flatMap(walk);
// 与报告 4.9.2 一致：主平面 + 杂项符号 + 变体选择符，排除 U+2190~21FF 箭头（避免误报）
const emojiRe = /[\u{1F000}-\u{1FAFF}\u{1F1E6}-\u{1F1FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;
const coreFiles = scanFiles.filter((f) => /\.(js|mjs|cjs|html|md|json|css)$/.test(f));
const shellFiles = scanFiles.filter((f) => /\.(sh|bat|txt)$/.test(f));
const coreHits = [], shellHits = [];
function scanEmoji(files, bucket) {
  for (const f of files) {
    const lines = R(f).split('\n');
    lines.forEach((l, i) => {
      if (emojiRe.test(l)) {
        const cs = [...l].filter((c) => emojiRe.test(c)).map((c) => c + '(U+' + c.codePointAt(0).toString(16).toUpperCase() + ')');
        bucket.push(`${f}:${i + 1} ${cs.join(',')}`);
      }
    });
  }
}
scanEmoji(coreFiles, coreHits);
scanEmoji(shellFiles, shellHits);
ck(`零 emoji：本轮源码与模板（${coreFiles.length} 个 js/mjs/html/md/json/css 文件）`, coreHits.length === 0,
  coreHits.length ? coreHits.slice(0, 12).join(' ; ') : '0 hit');
if (shellHits.length) {
  info(`P2 既有残留（非本轮引入、不判阻断）：启动脚本含 ${shellHits.length} 处 emoji -> ` + shellHits.join(' ; '));
  info('依据：第三方报告 13162/13164-13165 已记录「扫描清单不含 start.sh/start.bat」「start.sh 有 5 个 emoji，全项目零 emoji 名不副实」；start.sh/start.bat 为 v1.3.2 既有文件(Nov 12 20:40)，阶段 A 未改动，且仅用于终端提示、不在游戏界面内。交主理人裁决。');
} else {
  info('宽扫启动脚本：0 hit');
}

/* ---------------- 6. 界面版本串 ---------------- */
section('6. 界面版本串 v1.3.3');
ck('DEPLOY // v1.3.3', /DEPLOY \/\/ v1\.3\.3/.test(tpl), 'index.template.html:947');
ck('<b>v1.3.3</b> / BUILD 20261115', /<b>v1\.3\.3<\/b>/.test(tpl) && /BUILD 20261115/.test(tpl), 'index.template.html:1021');
ck('无残留 v1.3.2 界面版本串', !/DEPLOY \/\/ v1\.3\.2/.test(tpl) && !/<b>v1\.3\.2<\/b>/.test(tpl));
ck('package.json version = 1.3.3', JSON.parse(R('package.json')).version === '1.3.3');
const distHtml = R('dist/index.html');
const distVer = (/DEPLOY \/\/ (v[\d.]+)/.exec(distHtml) || [])[1] || '?';
info(`dist/index.html 当前版本串 = ${distVer}（契约 §0：成员禁写 dist/，由主理人汇编统一构建；属预期构建残留，非产品代码缺陷，但发布前必须重构建）`);

/* ---------------- 7. v1.3.2 三项回归敏感点 ---------------- */
section('7. v1.3.2 三项修复未被破坏');
ck('手雷积分后基准 preX/preZ + 1e-9（积 分 后、resolveXZ 前取值）',
  /const preX = body\.x, preZ = body\.z;/.test(game) &&
  /Math\.abs\(body\.x - preX\) > 1e-9/.test(game) &&
  /Math\.abs\(body\.z - preZ\) > 1e-9/.test(game) &&
  game.indexOf('const preX') > game.indexOf('n.p.addScaledVector(n.v, dt)') &&
  game.indexOf('const preX') < game.indexOf('this.physics.resolveXZ(body'),
  `积分@${game.indexOf('n.p.addScaledVector(n.v, dt)')} preX@${game.indexOf('const preX')} resolve@${game.indexOf('this.physics.resolveXZ(body')}`);
ck('止痛药 painkillerUntil 定义/压制/赋值仍在',
  /painkillerUntil:\s*0/.test(medics) &&
  /now < state\.painkillerUntil/.test(medics) &&
  /state\.painkillerUntil = state\.now \+/.test(medics) &&
  /isPainActive/.test(game),
  'src/medics.js:33,41,159 + src/game.js');
const parts = "['head', 'chest', 'lArm', 'rArm', 'lLeg', 'rLeg']";
ck('六部位 BODY_PARTS（medics.js 导出 + ui.js 渲染契约）',
  medics.includes('export const BODY_PARTS = ' + parts) && ui.includes('const BODY_PARTS = ' + parts), parts);
ck('setBodyStatus 定义 + 可选调用签名未变',
  /setBodyStatus\(parts\)\s*\{/.test(ui) && /typeof this\.hud\.setBodyStatus === 'function'/.test(game) && /for \(const key of BODY_PARTS\)/.test(ui),
  'src/ui.js:749 / src/game.js:1385');

/* ---------------- 汇总 ---------------- */
const fails = results.filter((r) => !r.ok);
console.log('\n================ QA v1.3.3 静态契约核对汇总 ================');
console.log(`总计 ${results.length} 项断言，通过 ${results.length - fails.length}，失败 ${fails.length}`);
for (const f of fails) console.log(`  FAIL ${f.name} :: ${f.detail}`);
process.exit(fails.length ? 1 : 0);
