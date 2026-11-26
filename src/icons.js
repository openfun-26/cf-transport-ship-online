/* 统一内联 SVG 图标库（v1.3.0 · 第 5 章）
 * 规范：24×24 viewBox / stroke=currentColor / 线宽 1.75 / 圆角端点 / 纯字符串 / 零外部请求 / 零 emoji。
 * ICONS 映射存「svg 内部片段」，icon(name,size) 包成完整独立 SVG 字符串。
 * 全项目禁用 emoji、图标字体、位图，一律走此库。
 */

export const ICON_VIEWBOX = '0 0 24 24';

export const ICONS = {
  /* ---- 战斗动作 ---- */
  fire: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/>',
  scope: '<circle cx="12" cy="12" r="8"/><path d="M12 3.5v17M3.5 12h17"/><circle cx="12" cy="12" r="2.2"/>',
  jump: '<circle cx="12" cy="4.2" r="1.9"/><path d="M9 21l2.2-5.5L9 12l-2.4 2.6M13.2 15.5L15 21M9 12l3-2 3 1 2.4 2M12 10l-1-3.8"/><path d="M4 8h3M2 11h3"/>',
  crouch: '<circle cx="8.5" cy="5" r="1.8"/><path d="M6 20h4l1.4-5.2 3.6 1.2 2 3.4M7.5 9.2l3.7-.7 2.2 3.1 3.1.4M20 20h-3"/>',
  prone: '<circle cx="5" cy="13" r="1.8"/><path d="M7 15.5h4l2-2.2 3 .4 3 2.3M9 15.5l-1 3M16 15.5l1 3M2 20h20"/>',
  reload: '<path d="M20 8a8 8 0 1 0 1 6"/><path d="M20 3v5h-5"/><rect x="9.5" y="9" width="5" height="8" rx="1"/><path d="M10.5 11h3M10.5 13h3"/>',
  swap: '<path d="M4 8h13l-3-3M20 16H7l3 3"/><path d="M17 5l3 3-3 3M7 19l-3-3 3-3"/>',
  grenade: '<path d="M8.5 9.5a5 5 0 0 1 7 0v5.5a3.5 3.5 0 0 1-7 0z"/><path d="M10 9V6.5h4V9M14 6.5l2-2M16 4.5a2 2 0 0 1 2.6 2.6"/><path d="M9.5 13h5M9.5 16h5"/>',
  melee: '<path d="M4 20l9-9M13 11l6-6-1-1-6 6 1 1z"/><path d="M12 12l-2.5-2.5M4 20l-1.5 1.5"/><path d="M15 9l2 2"/>',
  knife: '<path d="M4 20l9-9M13 11l6-6-1-1-6 6 1 1z"/><path d="M4 20l-1.5 1.5M13 11l1.6 1.6"/>',
  medic: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 7v10M7 12h10"/>',
  cook: '<circle cx="12" cy="13" r="7"/><path d="M12 9v4l2.5 1.5M12 2v2M9 1.5l1 2M15 1.5l-1 2"/>',

  /* ---- 功能 ---- */
  scoreboard: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M7 13h2M7 16h2M13 13h4M13 16h3"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  exit: '<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5"/><path d="M14 8l4 4-4 4M8 12h10"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 3v5h-5"/>',
  create: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 7v10M7 12h10"/>',
  match: '<path d="M9 4L4 12h6l-1 8 6-9h-6z"/><path d="M15 4l3 4M18 8l-2 3"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.3" fill="currentColor" stroke="none"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1.5A4.5 4.5 0 0 1 7.5 14h3A4.5 4.5 0 0 1 15 18.5V20"/><circle cx="17" cy="9" r="2.2"/><path d="M16 14.2A4 4 0 0 1 21 18v2"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/>',
  close: '<path d="M5 5l14 14M19 5L5 19"/>',
  check: '<path d="M4 12.5l5 5L20 6"/>',
  warning: '<path d="M12 3L2.5 20h19z"/><path d="M12 9v5M12 17.2v.1"/>',
  spinner: '<path d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5" stroke-linecap="round"/><path d="M12 6a6 6 0 0 1 6 6" opacity="0.35"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/>',

  /* ---- 氛围 ---- */
  day: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M5 5l1.6 1.6M17.4 17.4L19 19M19 5l-1.6 1.6M6.6 17.4L5 19"/>',
  dusk: '<path d="M3 18h18M6 18a6 6 0 0 1 12 0"/><path d="M12 4v2M5 8l1.4 1.4M19 8l-1.4 1.4M2 14h2M20 14h2"/>',
  night: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/><path d="M17 4v2M16 5h2M20 7v1.5"/>',

  /* ---- 命中 / 状态 ---- */
  headshot: '<path d="M6 20v-2a6 6 0 0 1 12 0v2"/><circle cx="12" cy="9" r="5"/><path d="M12 4v10M7 9h10"/>',
  hit: '<path d="M5 5l4 4M19 5l-4 4M5 19l4-4M19 19l-4-4"/><circle cx="12" cy="12" r="2"/>',
  health: '<path d="M12 20.5S3.5 15 3.5 8.8A4.3 4.3 0 0 1 12 6.5a4.3 4.3 0 0 1 8.5 2.3C20.5 15 12 20.5 12 20.5z"/>',
  armor: '<path d="M12 2.5l8 3v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10v-6z"/><path d="M12 7v9M8 11.5h8"/>',
  shield: '<path d="M12 2.5l8 3v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10v-6z"/><path d="M12 7v9M8 11.5h8"/>',
  crosshair: '<circle cx="12" cy="12" r="7.5"/><path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  ping: '<path d="M2.5 8.5a14 14 0 0 1 19 0M5.5 12a9.5 9.5 0 0 1 13 0M8.5 15.5a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none"/>',
  mvp: '<path d="M7 3h10v5a5 5 0 0 1-10 0z"/><path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3M12 13v4M8 21h8M9 17h6"/>',

  /* ---- 雷达 / 地图 / 载具 / 连杀 ---- */
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/><circle cx="16.5" cy="9" r="1.2" fill="currentColor" stroke="none"/>',
  map: '<path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/>',
  uav: '<rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 9L5 5M15 9l4-4M9 15l-4 4M15 15l4 4"/><circle cx="4" cy="4" r="2"/><circle cx="20" cy="4" r="2"/><circle cx="4" cy="20" r="2"/><circle cx="20" cy="20" r="2"/>',
  airstrike: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16"/><path d="M16 6l-2 2m0 0l-2 2m2-2l2 2m-2-2l-2-2"/>',
  helicopter: '<rect x="8" y="9" width="9" height="5" rx="2"/><path d="M17 10l3-1v4l-3-1M8 11H4M2 8h14M6 14l-2 3h9l-2-3"/>',
  airdrop: '<path d="M12 3a8 8 0 0 1 8 8M12 3a8 8 0 0 0-8 8M12 3v8M4 11h16"/><rect x="8.5" y="12" width="7" height="6" rx="1"/><path d="M8.5 11l3.5 3 3.5-3"/>',
  streak: '<path d="M12 2l2.4 6.6H21l-5.3 4 2 6.6-5.7-4-5.7 4 2-6.6-5.3-4h6.6z"/>',

  /* ---- 批次 2：结算 / 状态 / 治疗 ---- */
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  bandage: '<rect x="3.5" y="8" width="17" height="8" rx="4" transform="rotate(45 12 12)"/><path d="M9 9l6 6M9 15l6-6"/>',
  skull: '<path d="M6 11a6 6 0 0 1 12 0v3l-2 1v3H8v-3l-2-1z"/><circle cx="9.6" cy="11" r="1.2"/><circle cx="14.4" cy="11" r="1.2"/>',
  drop: '<path d="M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11z"/>',
  bone: '<path d="M7 17L17 7"/><circle cx="6" cy="18" r="2"/><circle cx="8" cy="16" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="16" cy="8" r="2"/>',
  pulse: '<path d="M2 12h4l2-5 3 10 2.5-5h3l1.5 2.5H22"/>',

  /* ---- 装备 ---- */
  mag: '<path d="M8 3h8v16a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z"/><path d="M8 7h8M8 11h8M8 15h8"/><path d="M10 3V1.8h4V3"/>',
  optic: '<rect x="3" y="8" width="18" height="8" rx="3"/><circle cx="12" cy="12" r="2.6"/><path d="M6 8V6h3v2M15 8V6h3v2M9 16v3h6v-3"/>',
  ammo: '<rect x="7" y="6" width="10" height="14" rx="1.5"/><path d="M9 6V3h6v3M9 11h6M9 14h6M9 17h6"/>',
  sprint: '<circle cx="14" cy="4" r="2"/><path d="M8 21l2.5-6 3-2-1-4-3 2-2 3M13.5 13l3.5 2 1 6M2 7h4M3 11h4"/>',
  prone2: '<path d="M3 17h4l2-3 4 1 3 3M6 17l-1 3M16 18l1 2M17 6a3 3 0 1 1 4 4"/>',
};

/* icon(name,size) → 完整独立 SVG 字符串（size 为数字或 CSS 长度字符串） */
export function icon(name, size = 24, extraClass = '') {
  const body = ICONS[name] || ICONS.close;
  const s = typeof size === 'number' ? size + '' : size;
  const cls = extraClass ? ` class="${extraClass}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ICON_VIEWBOX}" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${cls}>${body}</svg>`;
}

export function iconNames() { return Object.keys(ICONS); }
