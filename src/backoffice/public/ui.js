// Shared line-icon set for the backoffice (one stroke, one size, muted color).
// Static markup uses data-icon="name" / data-mark; scripts call icon(name).
// Icons in the spirit of the unslop skill (@heydamir, CC-BY-4.0).
(function () {
  const P = {
    pickaxe: '<path d="M3 9c4.5-4 13.5-4 18 0"/><path d="M12 6.4 9.2 21"/>',
    plug: '<path d="M9 4v4.5"/><path d="M15 4v4.5"/><path d="M7 8.5h10V11a5 5 0 0 1-10 0z"/><path d="M12 16v4"/>',
    palette: '<circle cx="12" cy="12" r="8.5"/><circle cx="8.5" cy="9.5" r="1"/><circle cx="12" cy="8" r="1"/><circle cx="15.5" cy="9.5" r="1"/><path d="M12 20.5a3 3 0 0 0 0-6 2 2 0 0 1 0-4"/>',
    chart: '<path d="M4 20V11"/><path d="M10 20V5"/><path d="M16 20v-6"/><path d="M4 20h16"/>',
    tag: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8" cy="8" r="1.2"/>',
    message: '<path d="M5 5h14v10H9l-4 4z"/>',
    sliders: '<path d="M4 8h9"/><path d="M19 8h1"/><circle cx="15" cy="8" r="2"/><path d="M4 16h5"/><path d="M15 16h5"/><circle cx="11" cy="16" r="2"/>',
    layers: '<path d="M4 17 10 8l4 6 2-3 4 6z"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5c2.6 2.4 2.6 14.6 0 17M12 3.5c-2.6 2.4-2.6 14.6 0 17"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    upload: '<path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M5 15v4h14v-4"/>',
    coins: '<ellipse cx="8" cy="7" rx="5" ry="2.6"/><path d="M3 7v4c0 1.4 2.2 2.6 5 2.6s5-1.2 5-2.6V7"/><path d="M13 9.4c2.3-.3 4-1.3 4-2.4 0-1.4-2.2-2.6-5-2.6"/><path d="M17 7v4c0 1.1-1.5 2-3.6 2.4"/>',
    gauge: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="M12 16l4-3.2"/>',
    depth: '<path d="M12 4v10"/><path d="M8 10.5 12 14.5l4-4"/><path d="M5 20h14"/>',
    gem: '<path d="M3 9l4-5h10l4 5-9 11z"/><path d="M3 9h18"/>',
    stack: '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>',
    chevL: '<path d="M15 6l-6 6 6 6"/>',
    chevR: '<path d="M9 6l6 6-6 6"/>',
    players: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 5.5a3 3 0 0 1 0 5"/><path d="M15.5 19a5.5 5.5 0 0 0-1.6-3.9"/>'
  };
  window.icon = (name, cls) => `<svg class="icon${cls ? ' ' + cls : ''}" viewBox="0 0 24 24">${P[name] || ''}</svg>`;
  window.esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function fill() {
    document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = window.icon(el.getAttribute('data-icon')); });
    document.querySelectorAll('[data-mark]').forEach((el) => { el.innerHTML = window.icon('pickaxe'); });
  }
  if (document.readyState !== 'loading') fill(); else document.addEventListener('DOMContentLoaded', fill);
})();
