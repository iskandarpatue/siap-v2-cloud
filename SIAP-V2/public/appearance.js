/* Appearance preferences only: no account, session, credential or data storage. */
(() => {
  'use strict';
  const key = 'siap.appearance.v1';
  const themes = new Set(['bahari','emerald','royal','gold','slate','midnight']);
  const backgrounds = new Set(['solid','aurora','waves','grid']);
  const defaults = Object.freeze({theme:'bahari', background:'aurora'});
  function normalize(value) {
    return {
      theme: themes.has(value?.theme) ? value.theme : defaults.theme,
      background: backgrounds.has(value?.background) ? value.background : defaults.background
    };
  }
  function read() {
    try { return normalize(JSON.parse(window.localStorage.getItem(key))); }
    catch { return {...defaults}; }
  }
  let selected = read();
  const root = document.documentElement;
  function apply() {
    root.dataset.siapTheme = selected.theme;
    root.dataset.siapBackground = selected.background;
  }
  apply(); // Apply before the page is painted, independent of API/login.
  function init() {
    const dialog = document.getElementById('appearanceDialog');
    if (!dialog) return;
    const status = document.getElementById('appearanceStatus');
    const radioThemes = [...dialog.querySelectorAll('input[name="siapTheme"]')];
    const radioBackgrounds = [...dialog.querySelectorAll('input[name="siapBackground"]')];
    function sync() {
      radioThemes.forEach(input => { input.checked = input.value === selected.theme; });
      radioBackgrounds.forEach(input => { input.checked = input.value === selected.background; });
    }
    function save(message) {
      apply();
      sync();
      try {
        window.localStorage.setItem(key, JSON.stringify(selected));
        status.textContent = message || 'Pilihan disimpan di browser ini.';
      } catch {
        status.textContent = 'Tampilan berubah; browser tidak mengizinkan penyimpanan pilihan untuk kunjungan berikutnya.';
      }
    }
    let trigger = null;
    function open(event) {
      trigger = event.currentTarget;
      sync();
      if (!dialog.open) dialog.showModal();
    }
    for (const id of ['loginAppearance','appAppearance']) {
      document.getElementById(id)?.addEventListener('click',open);
    }
    for (const input of radioThemes) {
      input.addEventListener('change', () => {
        if (input.checked && themes.has(input.value)) {
          selected = {...selected, theme:input.value};
          save();
        }
      });
    }
    for (const input of radioBackgrounds) {
      input.addEventListener('change', () => {
        if (input.checked && backgrounds.has(input.value)) {
          selected = {...selected, background:input.value};
          save();
        }
      });
    }
    for (const id of ['appearanceDone','appearanceCloseTop']) {
      document.getElementById(id)?.addEventListener('click', () => dialog.close());
    }
    dialog.addEventListener('close', () => {
      if (trigger && !trigger.closest('[hidden]')) trigger.focus();
      trigger = null;
    });
    document.getElementById('appearanceReset')?.addEventListener('click', () => {
      selected = {...defaults};
      save('Tampilan standar SIAP dipulihkan.');
    });
    window.addEventListener('storage', event => {
      if (event.key === key || event.key === null) {
        selected = read();
        apply();sync();
        status.textContent = 'Pilihan tampilan diperbarui dari tab lain.';
      }
    });
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();
