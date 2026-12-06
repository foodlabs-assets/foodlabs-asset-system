/* Foodlabs Asset System — dashboard (separate page, plain JavaScript). */
(function () {
  'use strict';

  var CFG = window.FAS_CONFIG || {};
  var TOKEN_KEY = 'fas_token';
  var root = document.getElementById('app');
  var state = { token: null, data: null, by: 'location' };

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(child.nodeType ? child : document.createTextNode(String(child)));
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function money(n) {
    return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  }
  function whole(n) { return Number(n || 0).toLocaleString('en-US'); }
  function decodeJwt(token) {
    try {
      var part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(decodeURIComponent(escape(atob(part))));
    } catch (e) { return null; }
  }
  function savedToken() {
    try {
      var t = sessionStorage.getItem(TOKEN_KEY);
      var p = t && decodeJwt(t);
      if (p && p.exp * 1000 > Date.now() + 60000) return t;
    } catch (e) { /* storage blocked */ }
    return null;
  }

  function api(action, attempt) {
    attempt = attempt || 0;
    return fetch(CFG.backendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: state.token, action: action, payload: {} })
    }).then(function (r) {
      if (!r.ok) throw new Error('Could not reach the server. Check your connection.');
      return r.json();
    }, function () { throw new Error('Could not reach the server. Check your connection.'); })
      .then(function (res) {
        if (res.ok) return res.data;
        var err = new Error(res.error && res.error.message || 'Something went wrong.');
        err.code = res.error && res.error.code;
        throw err;
      }).catch(function (err) {
        if (err.code === 'BUSY' && attempt < 3) {
          return new Promise(function (r) { setTimeout(r, 2500 * (attempt + 1)); }).then(function () { return api(action, attempt + 1); });
        }
        throw err;
      });
  }

  function renderLogin(message) {
    clear(root);
    var btnBox = h('div', { class: 'gbtn' });
    root.appendChild(h('div', { class: 'login' },
      h('div', { class: 'login-card' },
        h('img', { src: 'assets/icon.svg', alt: '' }),
        h('h1', { text: 'Foodlabs Dashboard' }),
        h('p', { text: 'Sign in with your Foodlabs Google account.' }),
        btnBox, message ? h('div', { class: 'error', text: message }) : null)));
    var tries = 0;
    var t = setInterval(function () {
      if (window.google && google.accounts && google.accounts.id) {
        clearInterval(t);
        google.accounts.id.initialize({
          client_id: CFG.clientId, auto_select: true, cancel_on_tap_outside: false, itp_support: true,
          callback: function (resp) {
            state.token = resp.credential;
            try { sessionStorage.setItem(TOKEN_KEY, resp.credential); } catch (e) {}
            load();
          }
        });
        google.accounts.id.renderButton(btnBox, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', width: 280 });
        google.accounts.id.prompt();
      } else if (++tries > 100) { clearInterval(t); renderLogin('Google sign-in did not load. Reload the page.'); }
    }, 100);
  }

  function load() {
    clear(root);
    root.appendChild(h('div', { class: 'boot' }, h('div', { class: 'spinner' })));
    api('dashOverview').then(function (d) { state.data = d; paint(); }).catch(function (e) {
      if (e.code === 'AUTH') { try { sessionStorage.removeItem(TOKEN_KEY); } catch (x) {} state.token = null; return renderLogin(e.message); }
      clear(root);
      root.appendChild(h('div', { class: 'login' }, h('div', { class: 'login-card' },
        h('h1', { text: 'Dashboard' }), h('div', { class: 'error', text: e.message }),
        h('p', null, h('a', { href: './', text: 'Back to the assets app' })))));
    });
  }

  var DIMS = [['location', 'Location'], ['category', 'Category'], ['brand', 'Brand'], ['department', 'Department']];

  function paint() {
    var d = state.data;
    clear(root);
    var rows = d.split[state.by] || [];
    var max = rows.reduce(function (m, r) { return Math.max(m, r.nbv); }, 0) || 1;
    var ex = d.excluded || {};
    var notes = [];
    if (ex.underReview) notes.push(whole(ex.underReview) + ' assets under review are not counted.');
    if (ex.intangible) notes.push(whole(ex.intangible) + ' intangible assets are on the Depreciation page only.');
    if (ex.noCost) notes.push(whole(ex.noCost) + ' counted assets have no cost yet.');
    root.appendChild(h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('img', { src: 'assets/icon.svg', alt: '' }), h('span', { text: 'Foodlabs Dashboard' })),
      h('nav', null, h('a', { href: 'dashboard.html', class: 'active', text: 'Overview' })),
      h('div', { class: 'spacer' }),
      h('a', { href: './', text: 'Assets app' })));
    root.appendChild(h('main', { class: 'dash' },
      h('h2', { text: 'Overview' }),
      h('div', { class: 'asof', text: 'Tangible assets in use, book value at the end of ' + d.asOf + '. Amounts in KWD.' }),
      h('div', { class: 'kpis' },
        kpi('Assets', whole(d.totals.count), ''),
        kpi('Cost', money(d.totals.cost), 'KWD'),
        kpi('Net book value', money(d.totals.nbv), 'KWD')),
      h('h2', { text: 'Where the value sits' }),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Split by' }, DIMS.map(function (x) {
        return h('button', { class: state.by === x[0] ? 'on' : '', 'data-by': x[0], text: x[1], onclick: function () { state.by = x[0]; paint(); } });
      })),
      h('div', { class: 'bars' }, rows.length ? rows.map(function (r) {
        return h('div', { class: 'barrow' },
          h('div', { class: 'nm', title: r.name, text: r.name }),
          h('div', { class: 'track' }, h('div', { class: 'fill', style: 'width:' + Math.max(0, r.nbv / max * 100).toFixed(1) + '%' })),
          h('div', { class: 'num' }, money(r.nbv), h('small', { text: whole(r.count) + (r.count === 1 ? ' asset' : ' assets') + ' · cost ' + money(r.cost) })));
      }) : h('div', { class: 'note', text: 'No assets to show yet.' })),
      notes.length ? h('div', { class: 'note', text: notes.join(' ') }) : null));
  }
  function kpi(label, value, unit) {
    return h('div', { class: 'kpi' }, h('div', { class: 'label', text: label }),
      h('div', { class: 'value' }, value, unit ? h('span', { class: 'unit', text: unit }) : null));
  }

  state.token = savedToken();
  if (state.token) load(); else renderLogin();
})();
