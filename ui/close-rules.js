// "Close messages" rules (one row per message type), shared by the side panel and the settings page.
// renderCloseRules(box, settings, save): save(patch) stores the change.
(() => {
  const MODES = [['ask', 'Ask'], ['auto', 'Auto'], ['ignore', 'Off']];

  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
    return e;
  }

  function pctInput(key, s, save) {
    const inp = el('input', { type: 'number', min: '1', max: '100', step: '1', id: 'rule_' + key, 'aria-label': 'Percent to close' });
    inp.value = s[key];
    inp.addEventListener('change', () => {
      const v = Number(inp.value);
      if (!(v >= 1 && v <= 100)) { inp.value = s[key]; return; }
      save({ [key]: v });
    });
    return el('span', { class: 'rule-pct' }, inp, el('span', {}, '%'));
  }

  window.renderCloseRules = (box, s, save, opt = {}) => {
    const focused = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : null;
    const rows = (self.TS_CLOSE_RULES || []).map(r => {
      const modeKey = 'act' + r.key, mode = s[modeKey] || 'ask';
      const seg = el('div', { class: 'seg mini', role: 'group', 'aria-label': r.label, 'data-rule': r.key },
        MODES.map(([v, t]) => el('button', { type: 'button', 'data-v': v, class: v === mode ? 'on m-' + v : 'm-' + v,
          title: v === 'ask' ? 'Ask me first (alert + Do it / Ignore)' : v === 'auto' ? 'Do it on Cwallet automatically' : 'Ignore this message',
          onclick: () => { if (v !== mode) save({ [modeKey]: v }); } }, t)));

      let does = null;
      if (r.doKey) {
        const sel = el('select', { id: 'rule_' + r.doKey, 'aria-label': 'What to do' },
          el('option', { value: 'sl_entry' }, 'Move SL to entry'), el('option', { value: 'close' }, 'Close part'));
        sel.value = s[r.doKey] || 'sl_entry';
        sel.addEventListener('change', () => save({ [r.doKey]: sel.value }));
        does = el('div', { class: 'rule-do' }, sel, sel.value === 'close' ? pctInput(r.pct, s, save) : null);
      } else if (r.pct) {
        does = el('div', { class: 'rule-do' }, el('span', {}, r.does), pctInput(r.pct, s, save),
          r.key === 'Partial' ? el('span', { class: 'hint' }, '(a % in the message wins)') : null);
      } else {
        does = opt.compact ? null : el('div', { class: 'rule-do hint' }, r.does);
      }
      if (opt.compact && does && r.key === 'Partial') does.lastChild.remove(); // "(a % in the message wins)"
      if (opt.compact && does && r.pct && !r.doKey) does.firstChild.textContent = 'Close';
      return el('div', { class: 'rule' + (mode === 'ignore' ? ' off' : '') },
        el('div', { class: 'rule-top' },
          el('div', { class: 'rule-txt', title: r.example + (r.does ? ' → ' + r.does : '') }, el('div', { class: 'rule-name' }, r.label), opt.compact ? null : el('div', { class: 'rule-ex' }, r.example)),
          seg),
        mode === 'ignore' ? null : does);
    });
    box.replaceChildren(...rows);
    if (focused && document.getElementById(focused)) document.getElementById(focused).focus();
  };
})();
