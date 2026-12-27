'use strict';

// 为键盘和读屏用户提供页面区域跳转。只聚焦已存在的本地复盘区块。
(() => {
  const links = [
    ['jump-overview', 'overview-panel'],
    ['jump-composition', 'composition-panel'],
    ['jump-trend', 'panel'],
    ['jump-methods', 'methods']
  ];
  for (const [linkId, targetId] of links) {
    const link = document.getElementById(linkId);
    const target = document.getElementById(targetId);
    if (!link || !target) continue;
    link.addEventListener('click', () => target.focus({ preventScroll: true }));
  }
})();
