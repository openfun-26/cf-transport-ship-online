/* 美术侧逻辑冒烟测试（Node，真实 three 导入纯场景图计算）
 * 覆盖：
 *  1. buildViewModel：vm.env 契约（mapping 已设）、材质 metalness/roughness 约束、
 *     root 补光、WeaponSystem 驱动的可见性切换与枪口焰挂载
 *  2. RemotePlayers：士兵朝向 +π 偏移（面朝方向 = 玩家视线方向）、肢体挂点、
 *     双手持枪姿态、移动摆腿、呼吸动画、命中盒、材质无全黑风险
 * 运行：node tests/art-smoke.mjs
 */
import * as THREE from 'three';

/* ---- 最小 DOM stub：程序化贴图/名牌 Sprite 的 canvas 2d 绘制用 ---- */
const gradientStub = { addColorStop: () => {} };
const ctxStub = new Proxy({}, {
  get(t, p) {
    if (p === 'measureText') return () => ({ width: 10 });
    if (p === 'createLinearGradient' || p === 'createRadialGradient' || p === 'createPattern') return () => gradientStub;
    if (p in t) return t[p];
    return () => {};
  },
  set(t, p, v) { t[p] = v; return true; },
});
globalThis.document = {
  createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => ctxStub }),
};

const sceneStub = { add() {}, remove() {} };

/* src/*.js 在 commonjs 包内会被按 CJS 解析（package.json 不可改动），
 * 这里把源码镜像为 .mjs 临时副本后按 ESM 导入（内部仅 import 'three'，裸导入可正常解析） */
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
mkdirSync(new URL('./.cache/', import.meta.url), { recursive: true });
const mods = {};
for (const name of ['weapons', 'remote']) {
  const dst = new URL(`./.cache/${name}.mjs`, import.meta.url);
  writeFileSync(dst, readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8'));
  mods[name] = await import(pathToFileURL(dst.pathname).href);
}
const { buildViewModel, WeaponSystem } = mods.weapons;
const { RemotePlayers } = mods.remote;

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.error('  FAIL ' + name); }
}

/* ================= 1. 第一人称枪模视图模型 ================= */
console.log('[1] buildViewModel：env 契约 + 材质健壮性 + 补光 + 可见性');
const vm = buildViewModel();

check('vm.env 存在且为 CanvasTexture', !!vm.env && vm.env.isCanvasTexture === true);
check('vm.env.mapping === EquirectangularReflectionMapping', vm.env.mapping === THREE.EquirectangularReflectionMapping);
check('root 下挂 ≥2 盏补光 DirectionalLight', vm.root.children.filter(o => o.isDirectionalLight).length >= 2);

// 材质约束：非豁免材质 metalness ≤ 0.6 且 roughness ≥ 0.35
const bad = [], high = [];
vm.root.traverse(o => {
  if (!o.isMesh || !o.material || !o.material.isMeshStandardMaterial) return;
  const m = o.material;
  if (m.userData.keepHighMetal) { high.push(m); return; }
  if (m.metalness > 0.6 || m.roughness < 0.35) bad.push(m);
});
check('非豁免材质全部 metalness ≤ 0.6 且 roughness ≥ 0.35（无全黑风险）', bad.length === 0);
check('豁免高金属度小件（刀刃/镜片）已标记 keepHighMetal', high.length >= 2);

// 可见性切换 + 枪口焰挂载（_vmTick 驱动，不依赖 game.js）
const ws = new WeaponSystem(['ak47']);
ws.update(1 / 60);
check('默认 ak47 可见、其余枪隐藏', vm.models.ak47.group.visible === true && !vm.models.m4a1.group.visible);
ws.switchSlot(2); // mp5
ws.update(1 / 60);
check('切枪后 mp5 可见、ak47 隐藏', vm.models.mp5.group.visible === true && !vm.models.ak47.group.visible);
check('枪口焰自动挂载到当前武器 muzzle', vm.flash.parent === vm.muzzles.mp5);

// game.js 依赖的契约字段全部保留（含新增 env）
for (const k of ['root', 'gun', 'scope', 'knife', 'nade', 'flash', 'armL', 'armR', 'models', 'mags', 'muzzles', 'env']) {
  check(`vm.${k} 字段存在`, vm[k] !== undefined);
}

/* ================= 2. 远端士兵模型 ================= */
console.log('[2] RemotePlayers：朝向修复 + 士兵建模 + 姿态动画');
const rp = new RemotePlayers(sceneStub, {});
const r = rp.get('p1', 'Alice', 'BL');
for (const k of ['group', 'legL', 'legR', 'armL', 'armR', 'gun', 'plate', 'torso', 'head', 'helmet', 'bodyHit', 'headHit', 'headGroup', 'muzzleRef', 'bodyPivot']) {
  check(`r.${k} 挂点/引用存在`, r[k] !== undefined);
}
check('命中盒 userData 完整（remoteId/part）',
  r.bodyHit.userData.remoteId === 'p1' && r.bodyHit.userData.part === 'body' && r.headHit.userData.part === 'head');
check('士兵材质全部 Lambert（无 metalness/envMap 全黑风险）',
  Object.values(rp.mats.BL).every(m => m.isMeshLambertMaterial));
check('BL/GR 阵营配色可区分',
  rp.mats.BL.body.color.getHex() !== rp.mats.GR.body.color.getHex());

// 推一帧快照并 update，验证朝向偏移
const yaw = 0.7;
rp.pushSnapshot({ ps: [['p1', 0, 0, 0, yaw, 0, 100, false, 'ak47', 0]] });
rp.update(1 / 60, performance.now());
check('group.rotation.y === tyaw + PI', Math.abs(r.group.rotation.y - (yaw + Math.PI)) < 1e-6);
r.group.updateMatrixWorld(true);
// 模型面朝本地 +z；世界面朝方向应等于玩家视线方向 (-sin yaw, 0, -cos yaw)
const dir = r.group.getWorldDirection(new THREE.Vector3());
check('士兵面朝方向 = 玩家视线方向 (-sin yaw, 0, -cos yaw)',
  Math.abs(dir.x + Math.sin(yaw)) < 1e-4 && Math.abs(dir.z + Math.cos(yaw)) < 1e-4);
// 枪口位于士兵面朝方向前方
const mz = new THREE.Vector3();
r.muzzleRef.getWorldPosition(mz);
const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
check('枪口位于面朝方向前方（dot > 0.3）', mz.clone().sub(r.group.position).dot(fwd) > 0.3);

// 双手持枪姿态 + 移动摆腿 + 呼吸
check('双臂前伸持枪（肩关节 rotation.x < 0）', r.armR.shoulder.rotation.x < 0 && r.armL.shoulder.rotation.x < 0);
check('枪管朝本地 +z（muzzleRef.z > 0.3）', r.muzzleRef.position.z > 0.3);
rp.pushSnapshot({ ps: [['p1', 0, 0, 0, yaw, 0, 100, false, 'ak47', 1]] });
rp.update(1 / 60, performance.now());
check('移动状态摆腿（hip.rotation.x ≠ 0）', Math.abs(r.legL.hip.rotation.x) > 0.01);
check('呼吸动画（bodyPivot 轻微起伏，幅度 < 0.05）', Math.abs(r.bodyPivot.position.y - 0.9) < 0.05);

// 开火动画不报错、命中盒射线接口正常
rp.playFire('p1', false);
rp.update(1 / 60, performance.now());
check('playFire 后开火动画生效（gun 后坐偏移）', r.fireAnim > 0);
check('hitMeshes 返回命中盒', rp.hitMeshes().includes(r.bodyHit) && rp.hitMeshes().includes(r.headHit));

// GR 阵营构建 + 死亡/复活不报错
const r2 = rp.get('p2', 'Bob', 'GR');
rp.markDead('p2');
rp.update(1 / 60, performance.now());
rp.handleRespawn('p2');
rp.update(1 / 60, performance.now());
check('GR 阵营构建 + 死亡/复活流程正常', !!r2 && !r2.dead && r2.group.visible);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
rmSync(new URL('./.cache/', import.meta.url), { recursive: true, force: true });
process.exit(fail ? 1 : 0);
