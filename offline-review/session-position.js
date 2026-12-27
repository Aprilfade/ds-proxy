'use strict';

// 只按原场次对象关联行头。开场表每次换档重建，变化表会跳过短场并复用旧行。
function createSessionPosition({ get, node }) {
  const opening = new Map();
  const halves = new Map();
  const back = get('opening-return');
  let current;
  let fixed = false;

  function mark(entry, active) {
    if (!entry) return;
    entry.button.setAttribute('aria-current', String(active));
    entry.tag.textContent = active ? '正在查看' : '';
  }

  function register(session, source, th, button) {
    const table = source === 'opening-halves' ? halves : opening;
    const tag = node('span');
    tag.className = 'current-session';
    tag.setAttribute('aria-hidden', 'true');
    th.append(tag);
    const entry = { button, tag };
    table.set(session, entry);
    mark(entry, session === current && (table === opening || fixed));
  }

  function select(session) {
    if (current === session) return;
    mark(opening.get(current), false);
    mark(halves.get(current), false);
    current = session;
    mark(opening.get(current), true);
    if (fixed) mark(halves.get(current), true);
  }

  function setFixed(value) {
    fixed = value;
    mark(halves.get(current), fixed);
  }

  // 普通激活回到当前行，保留原生锚点作为缺行时的后备，也不拦截组合键。
  back.addEventListener('click', event => {
    if (event.defaultPrevented || event.button > 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = back.getAttribute('href');
    if (target !== '#opening-panel' && target !== '#opening-halves') return;
    const changes = target === '#opening-halves';
    const button = (changes ? halves : opening).get(current)?.button;
    if (!button || button.isConnected === false || button.disabled || button.hidden) return;
    if (changes) {
      const details = get('halves-details');
      if (!fixed || !details || details.hidden) return;
      details.open = true;
    }
    button.focus();
    if (button.ownerDocument && button.ownerDocument.activeElement !== button) return;
    event.preventDefault();
  });

  return { register, select, setFixed };
}

if (typeof module !== 'undefined') module.exports = createSessionPosition;
