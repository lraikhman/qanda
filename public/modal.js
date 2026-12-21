// In-app modals: a drop-in for alert / confirm / prompt. Native browser dialogs are not used anywhere in this app.
export const QAModal = (() => {
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const uid = () => Math.random().toString(36).slice(2, 8);

  // Paragraphs are separated by a blank line in the text passed in.
  function message(text) {
    const frag = document.createDocumentFragment();
    String(text).split('\n\n').forEach((p) => frag.appendChild(el('p', null, p)));
    return frag;
  }

  // buttons: [{ label, tier: 'gold'|'accent'|'outline'|'danger', value, beforeClose?, autofocus? }]
  // `value` may be a function. `beforeClose` returning false vetoes the close (validation).
  // Esc, the x button and a click on the backdrop resolve with `dismissValue`.
  function open({ title, body, buttons, wide = false, dismissable = true, dismissValue = null, focus = null }) {
    return new Promise((resolve) => {
      const opener = document.activeElement;
      let result = dismissValue;
      const dlg = el('dialog', 'qa-modal' + (wide ? ' qa-modal-wide' : ''));
      const titleId = 'qa-modal-t' + uid();
      dlg.setAttribute('aria-labelledby', titleId);

      const head = el('div', 'qa-modal-head');
      const h = el('h2', 'qa-modal-title', title);
      h.id = titleId;
      head.appendChild(h);
      if (dismissable) {
        const x = el('button', 'qa-modal-close', '\u00d7');
        x.type = 'button';
        x.setAttribute('aria-label', 'Close');
        x.addEventListener('click', () => dlg.close());
        head.appendChild(x);
      }

      const bodyEl = el('div', 'qa-modal-body');
      bodyEl.appendChild(body);

      const foot = el('div', 'qa-modal-foot');
      let focusTarget = focus;
      for (const b of buttons) {
        const btn = el('button', 'btn btn-' + b.tier, b.label);
        btn.type = 'button';
        btn.addEventListener('click', async () => {
          if (b.beforeClose && (await b.beforeClose()) === false) return;
          result = typeof b.value === 'function' ? b.value() : b.value;
          dlg.close();
        });
        foot.appendChild(btn);
        if (b.autofocus) focusTarget = btn;
      }
      dlg.append(head, bodyEl, foot);

      dlg.addEventListener('cancel', (e) => { if (!dismissable) e.preventDefault(); });
      let downOnBackdrop = false;
      dlg.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === dlg; });
      dlg.addEventListener('click', (e) => { if (dismissable && downOnBackdrop && e.target === dlg) dlg.close(); });
      dlg.addEventListener('close', () => {
        dlg.remove();
        if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
        resolve(result);
      });

      // Always a direct child of <body>.
      document.body.appendChild(dlg);
      dlg.showModal();
      (focusTarget || dlg.querySelector('input, select, textarea, .qa-modal-foot .btn')).focus();
    });
  }

  return {
    open,

    alert(title, text) {
      return open({ title, body: message(text), dismissValue: true, buttons: [{ label: 'OK', tier: 'accent', value: true, autofocus: true }] });
    },

    // Resolves true or false. danger: true makes the confirm button a .btn-danger and focuses Cancel.
    confirm(title, text, { confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
      return open({
        title, body: message(text), dismissValue: false,
        buttons: [
          { label: cancelLabel, tier: 'outline', value: false, autofocus: danger },
          { label: confirmLabel, tier: danger ? 'danger' : 'gold', value: true },
        ],
      });
    },

    // Resolves the entered string, or null if cancelled. validate(value) returns an error string to block closing.
    prompt(title, label, { value = '', type = 'text', confirmLabel = 'OK', validate = null } = {}) {
      const id = 'qa-modal-f' + uid();
      const wrap = el('div', 'field');
      const lab = el('label', null, label);
      lab.htmlFor = id;
      const input = el('input');
      input.id = id;
      input.type = type;
      input.value = value;
      const err = el('div', 'status-banner status-banner-error');
      err.hidden = true;
      err.setAttribute('role', 'alert');
      wrap.append(lab, input, err);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); input.closest('dialog').querySelector('.qa-modal-foot .btn-gold').click(); }
      });
      return open({
        title, body: wrap, focus: input, dismissValue: null,
        buttons: [
          { label: 'Cancel', tier: 'outline', value: null },
          {
            label: confirmLabel, tier: 'gold', value: () => input.value,
            beforeClose: () => {
              const msg = validate ? validate(input.value) : '';
              if (msg) { err.textContent = msg; err.hidden = false; input.focus(); return false; }
              err.hidden = true;
            },
          },
        ],
      });
    },
  };
})();
