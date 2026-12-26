/* Foodlabs Asset System — dashboard (separate page, plain JavaScript). */
(function () {
  'use strict';

  var CFG = window.FAS_CONFIG || {};
  var TOKEN_KEY = 'fas_token';
  var root = document.getElementById('app');
  var state = { token: null, by: 'location', q: {} };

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

  function api(action, payload, attempt) {
    attempt = attempt || 0;
    return fetch(CFG.backendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: state.token, action: action, payload: payload || {} })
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
          return new Promise(function (r) { setTimeout(r, 2500 * (attempt + 1)); }).then(function () { return api(action, payload, attempt + 1); });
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
            try { google.accounts.id.cancel(); } catch (e) { /* ignore */ }
            state.token = resp.credential;
            try { sessionStorage.setItem(TOKEN_KEY, resp.credential); } catch (e) {}
            route();
          }
        });
        google.accounts.id.renderButton(btnBox, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', width: 280 });
        google.accounts.id.prompt();
      } else if (++tries > 100) { clearInterval(t); renderLogin('Google sign-in did not load. Reload the page.'); }
    }, 100);
  }


  // ------------------------------------------------------------- helpers
  function sel(label, value, options, onchange) {
    var s = h('select', { 'aria-label': label, onchange: function () { onchange(s.value); } },
      options.map(function (o) { return h('option', { value: o[0], selected: String(o[0]) === String(value) ? true : null, text: o[1] }); }));
    return s;
  }
  function stat(label, value, sub, tone, onclick) {
    var el = h('div', { class: 'kpi' + (tone ? ' ' + tone : '') + (onclick ? ' click' : ''), title: onclick ? 'Click to see the assets' : null }, h('div', { class: 'label', text: label }),
      h('div', { class: 'value' }, value), sub ? h('div', { class: 'sub', text: sub }) : null);
    if (onclick) { el.setAttribute('role', 'link'); el.setAttribute('tabindex', '0'); el.addEventListener('click', onclick); el.addEventListener('keydown', function (e) { if (e.key === 'Enter') onclick(); }); }
    return el;
  }
  /** Opens the list behind a number. q: {kind, asOf?, locationId?, ...} */
  function go(q) { location.hash = '#/list/' + encodeURIComponent(JSON.stringify(q)); }
  function pick(o, keys) { var r = {}; keys.forEach(function (k) { if (o && o[k]) r[k] = o[k]; }); return r; }
  function merge(a, b) { var r = {}; Object.keys(a || {}).forEach(function (k) { r[k] = a[k]; }); Object.keys(b || {}).forEach(function (k) { r[k] = b[k]; }); return r; }
  function delta(now, before, unit) {
    if (before === null || before === undefined) return '';
    var d = Math.round((now - before) * 1000) / 1000;
    return (d > 0 ? '+' : '') + (unit ? money(d) : whole(d)) + ' vs previous month';
  }
  function bars(rows, valueKey, subFn, onRow) {
    var max = rows.reduce(function (m, r) { return Math.max(m, r[valueKey]); }, 0) || 1;
    if (!rows.length) return h('div', { class: 'bars' }, h('div', { class: 'note', text: 'Nothing to show yet.' }));
    return h('div', { class: 'bars' }, rows.map(function (r) {
      var row = h('div', { class: 'barrow' + (onRow ? ' click' : '') },
        h('div', { class: 'nm', title: r.name, text: r.name }),
        h('div', { class: 'track' }, h('div', { class: 'fill', style: 'width:' + Math.max(0, r[valueKey] / max * 100).toFixed(1) + '%' })),
        h('div', { class: 'num' }, money(r[valueKey]), subFn ? h('small', { text: subFn(r) }) : null));
      if (onRow) row.addEventListener('click', function () { onRow(r); });
      return row;
    }));
  }
  function csvCell(v) {
    var t = v === null || v === undefined ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t) && isNaN(Number(t))) t = "'" + t;
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  function download(name, head, body) {
    var text = '﻿' + [head].concat(body).map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
    var a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), download: name });
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }
  /** A table with an Export button. cols: [title, key or fn, 'num'?] */
  function table(title, file, cols, rows, empty, onRow) {
    var box = h('div', { class: 'tablebox' },
      h('div', { class: 'tablehead' }, h('h3', { text: title }),
        h('button', { class: 'ghost', onclick: function () {
          download(file + '.csv', cols.map(function (c) { return c[0]; }), rows.map(function (r) { return cols.map(function (c) { return typeof c[1] === 'function' ? c[1](r) : r[c[1]]; }); }));
        }, text: 'Export' })));
    if (!rows.length) { box.appendChild(h('div', { class: 'note', text: empty || 'Nothing here.' })); return box; }
    var shown = rows.slice(0, 200);
    box.appendChild(h('div', { class: 'scroll' }, h('table', { class: 'dt' },
      h('thead', null, h('tr', null, cols.map(function (c) { return h('th', { class: c[2] === 'num' ? 'r' : '', text: c[0] }); }))),
      h('tbody', null, shown.map(function (r) {
        var tr = h('tr', { class: onRow ? 'click' : null });
        if (onRow) tr.addEventListener('click', function (e) { if (e.target.tagName !== 'A') onRow(r); });
        cols.forEach(function (c) {
          var v = typeof c[1] === 'function' ? c[1](r) : r[c[1]];
          if (c[2] === 'num' && typeof v === 'number') v = money(v);
          if ((c[0] === 'Code' || c[0] === 'Asset') && r.code && /^[A-Z]+X?-\d{6}$/i.test(String(r.code)) && v) {
            tr.appendChild(h('td', null, h('a', { class: 'assetlink', href: '#/asset/' + encodeURIComponent(r.code), text: v })));
            return;
          }
          tr.appendChild(h('td', { class: c[2] === 'num' ? 'r' : '', text: v === null || v === undefined ? '' : v }));
        });
        return tr;
      })))));
    if (rows.length > shown.length) box.appendChild(h('div', { class: 'note', text: 'Showing the first ' + shown.length + ' of ' + whole(rows.length) + '. Export has all of them.' }));
    return box;
  }

  // ---------------------------------------------------------------- pages
  var PAGES = [['overview', 'Overview'], ['depreciation', 'Depreciation'], ['locations', 'Locations'], ['maintenance', 'Maintenance'],
    ['count', 'Stock count'], ['transfers', 'Transfers'], ['quality', 'Data quality']];

  function frame(active, content) {
    clear(root);
    root.appendChild(h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('img', { src: 'assets/icon.svg', alt: '' }), h('span', { text: 'Foodlabs Dashboard' })),
      h('nav', null, PAGES.map(function (p) { return h('a', { href: '#/' + p[0], class: active === p[0] ? 'active' : '', text: p[1] }); })),
      h('div', { class: 'spacer' }), h('a', { href: './', text: 'Assets app' })));
    root.appendChild(h('main', { class: 'dash' }, content));
  }
  function loading() { clear(root); root.appendChild(h('div', { class: 'boot' }, h('div', { class: 'spinner' }))); }
  function fail(e) {
    if (e.code === 'AUTH') { try { sessionStorage.removeItem(TOKEN_KEY); } catch (x) {} state.token = null; return renderLogin(e.message); }
    clear(root);
    root.appendChild(h('div', { class: 'login' }, h('div', { class: 'login-card' },
      h('h1', { text: 'Dashboard' }), h('div', { class: 'error', text: e.message }),
      h('p', null, h('a', { href: './', text: 'Back to the assets app' })))));
  }
  function page(name, action, payload, draw) {
    loading();
    api(action, payload).then(function (d) { frame(name, draw(d)); }).catch(fail);
  }
  function monthSel(d, obj) {
    return sel('Month', d.asOf, d.months.map(function (m) { return [m, m]; }), function (v) { obj.asOf = v; route(); });
  }

  function overview() {
    var q = state.q.overview = state.q.overview || {};
    page('overview', 'dashOverview', q, function (d) {
      var rows = d.split[state.by] || [], ex = d.excluded || [], notes = [];
      if (ex.underReview) notes.push(whole(ex.underReview) + ' assets under review are not counted.');
      if (ex.intangible) notes.push(whole(ex.intangible) + ' intangible assets are on the Depreciation page only.');
      if (ex.noCost) notes.push(whole(ex.noCost) + ' counted assets have no cost yet.');
      var opt = d.options;
      var base = merge({ kind: 'assets', asOf: d.asOf }, pick(q, ['locationId', 'categoryId', 'brandId']));
      var DIM = { location: ['locationId', 'noLocation'], category: ['categoryId', 'noCategory'], type: ['typeId', 'noType'], brand: ['brandId', 'noBrand'], department: ['departmentId', 'noDepartment'] };
      function openRow(r) { var k = DIM[state.by], o = merge({}, base); if (r.id) o[k[0]] = r.id; else o[k[1]] = true; go(o); }
      function list(items, all) { return [['', all]].concat(items.map(function (x) { return [x.id, x.name]; })); }
      return [
        h('h2', { text: 'Overview' }),
        h('div', { class: 'filters' }, monthSel(d, q),
          sel('Location', q.locationId || '', list(opt.locations, 'All locations'), function (v) { q.locationId = v; route(); }),
          sel('Category', q.categoryId || '', list(opt.categories, 'All categories'), function (v) { q.categoryId = v; route(); }),
          sel('Brand', q.brandId || '', list(opt.brands, 'All brands'), function (v) { q.brandId = v; route(); })),
        h('div', { class: 'asof', text: 'Tangible assets in use, book value at the end of ' + d.asOf + '. Amounts in KWD.' }),
        h('div', { class: 'kpis' },
          stat('Assets', whole(d.totals.count), delta(d.totals.count, d.before.count), '', function () { go(base); }),
          stat('Cost', money(d.totals.cost), 'KWD', '', function () { go(base); }),
          stat('Net book value', money(d.totals.nbv), delta(d.totals.nbv, d.before.nbv, true), '', function () { go(base); })),
        h('h2', { text: 'Where the value sits' }),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Split by' }, [['location', 'Location'], ['category', 'Category'], ['type', 'Type'], ['brand', 'Brand'], ['department', 'Department']].map(function (x) {
          return h('button', { class: state.by === x[0] ? 'on' : '', 'data-by': x[0], text: x[1], onclick: function () { state.by = x[0]; route(); } });
        })),
        bars(rows, 'nbv', function (r) { return whole(r.count) + (r.count === 1 ? ' asset' : ' assets') + ' · cost ' + money(r.cost); }, openRow),
        table('Export the split', 'overview-' + state.by + '-' + d.asOf, [['Name', 'name'], ['Assets', 'count', 'num'], ['Cost', 'cost', 'num'], ['Net book value', 'nbv', 'num']], rows, null, openRow),
        notes.length ? h('div', { class: 'note', text: notes.join(' ') }) : null,
        ex.underReview ? h('div', { class: 'note' }, h('a', { href: '#', class: 'assetlink', onclick: function (e) { e.preventDefault(); go({ kind: 'underReview' }); }, text: 'See the ' + whole(ex.underReview) + ' assets under review' })) : null
      ];
    });
  }

  function depreciation() {
    var q = state.q.depr = state.q.depr || {};
    page('depreciation', 'dashDepr', q, function (d) {
      var r = d.rollForward, max = d.byMonth.reduce(function (m, x) { return Math.max(m, x.total); }, 0) || 1;
      return [
        h('h2', { text: 'Depreciation' }),
        h('div', { class: 'filters' }, monthSel(d, q)),
        h('div', { class: 'asof', text: 'Roll-forward from the opening balance to the end of ' + d.asOf + ', tangible and intangible together. Amounts in KWD.' }),
        h('div', { class: 'kpis six' },
          stat('Opening', money(r.opening), '', '', function () { go({ kind: 'opening', asOf: d.asOf }); }), stat('Additions', money(r.additions), '', '', function () { go({ kind: 'additions', asOf: d.asOf }); }),
          stat('Disposals', money(-r.disposals), '', '', function () { go({ kind: 'disposals', asOf: d.asOf }); }),
          stat('Depreciation', money(-r.depreciation), '', '', function () { go({ kind: 'deprTotal', asOf: d.asOf }); }),
          stat('Closing', money(r.closing), '', '', function () { go({ kind: 'closing', asOf: d.asOf }); }),
          stat('Check', money(r.check), r.check === 0 ? 'Adds up' : 'Does not add up', r.check === 0 ? 'good' : 'bad')),
        h('div', { class: 'note', text: 'Tangible ' + money(d.kinds.tangible) + ' · Intangible and fit-out ' + money(d.kinds.intangible) + '. Compare the closing figure with Xero on the Reconciliation page of the assets app.' }),
        h('h2', { text: 'Monthly depreciation' }),
        d.byMonth.length ? h('div', { class: 'cols' }, d.byMonth.map(function (m) {
          var colEl = h('div', { class: 'col click', onclick: function () { go({ kind: 'deprMonth', month: m.period, asOf: d.asOf }); } }, h('div', { class: 'colbar', style: 'height:' + Math.max(2, m.total / max * 120).toFixed(0) + 'px', title: m.period + ': ' + money(m.total) }),
            h('div', { class: 'collabel', text: m.period }), h('div', { class: 'colval', text: money(m.total) }));
          return colEl;
        })) : h('div', { class: 'note', text: 'No month has been approved yet.' }),
        table('Monthly depreciation by expense account', 'depreciation-by-account', [['Month', 'period']].concat(d.accounts.map(function (a) { return [a, function (m) { return m.byAccount[a] || 0; }, 'num']})).concat([['Total', 'total', 'num']]), d.byMonth, null, function (m) { go({ kind: 'deprMonth', month: m.period, asOf: d.asOf }); }),
        table('Fully depreciated and still on the register (at ' + money(1) + ' each)', 'fully-depreciated', [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location'], ['Cost', 'cost', 'num']], d.fullyDepreciated, 'No asset is fully depreciated yet.')
      ];
    });
  }

  function locations() {
    var q = state.q.loc = state.q.loc || {};
    page('locations', 'dashLocation', q, function (d) {
      var opts = [['', 'Choose a location']].concat(d.locations.map(function (l) { return [l.id, l.name]; }));
      var optsB = [['', 'No comparison']].concat(d.locations.map(function (l) { return [l.id, l.name]; }));
      function card(l, o) {
        var L = { locationId: l.id, asOf: d.asOf };
        return h('div', { class: 'kpis four' },
          stat('Assets', whole(l.count), o ? 'vs ' + whole(o.count) : '', '', function () { go(merge({ kind: 'assets' }, L)); }),
          stat('Net book value', money(l.nbv), o ? 'vs ' + money(o.nbv) : '', '', function () { go(merge({ kind: 'assets' }, L)); }),
          stat('Repairs this year', money(l.maintenance), o ? 'vs ' + money(o.maintenance) : '', '', function () { go(merge({ kind: 'repairs', mode: 'year' }, L)); }),
          stat('Missing', whole(l.missing), '', l.missing ? 'bad' : '', function () { go(merge({ kind: 'missing' }, L)); }));
      }
      var out = [h('h2', { text: 'Locations' }),
        h('div', { class: 'filters' }, monthSel(d, q),
          sel('Location', q.locationId || '', opts, function (v) { q.locationId = v; route(); }),
          sel('Compare with', q.compareId || '', optsB, function (v) { q.compareId = v; route(); }))];
      if (!d.a) { out.push(h('div', { class: 'note', text: 'Choose a location to see its assets.' })); return out; }
      out.push(h('h3', { text: d.a.name }), card(d.a, d.b));
      if (d.b) out.push(h('h3', { text: d.b.name }), card(d.b, d.a));
      [d.a, d.b].forEach(function (l) {
        if (!l) return;
        out.push(table(l.name + ': assets', 'location-' + l.id, [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Status', 'status'], ['Photo', function (r) { return r.hasPhoto ? 'Yes' : 'No'; }], ['Cost', 'cost', 'num'], ['Book value', 'nbv', 'num']], l.rows, 'No assets here yet.'));
      });
      return out;
    });
  }

  function maintenance() {
    page('maintenance', 'dashMaintenance', {}, function (d) {
      return [h('h2', { text: 'Maintenance' }),
        h('div', { class: 'kpis four' }, stat('Open requests', whole(d.openCount), '', '', function () { go({ kind: 'repairs', mode: 'open' }); }),
          stat('Open more than 7 days', whole(d.older), '', d.older ? 'warn' : '', function () { go({ kind: 'repairs', mode: 'older' }); }),
          stat('Repair cost ' + d.year, money(d.costYear), 'KWD', '', function () { go({ kind: 'repairs', mode: 'year' }); }), stat('Average repair time', d.avgDays === null ? '-' : d.avgDays + ' days', 'request to work done')),
        h('h3', { text: 'Cost by category' }), bars(d.costByCategory, 'cost', null, function (r) { go({ kind: 'repairs', mode: 'year', categoryId: r.id }); }),
        h('h3', { text: 'Cost by location' }), bars(d.costByLocation, 'cost', null, function (r) { go({ kind: 'repairs', mode: 'year', locationId: r.id }); }),
        table('Open requests', 'maintenance-open', [['Request', 'id'], ['Asset', function (r) { return r.code + ' ' + r.name; }], ['Location', 'location'], ['Type', 'type'], ['Status', 'status'], ['Days open', 'days']], d.open, 'No open requests.'),
        table('Repairs close to the asset value', 'maintenance-near-value', [['Asset', function (r) { return r.code + ' ' + r.name; }], ['Location', 'location'], ['Repairs', 'repairs', 'num'], ['Book value', 'nbv', 'num'], ['Share', function (r) { return r.share === null ? 'Above value' : r.share + '%'; }]], d.nearValue, 'No asset has repairs above half of its value.'),
        table('Cost by asset (top 15)', 'maintenance-by-asset', [['Asset', 'name'], ['Cost', 'cost', 'num']], d.costByAsset),
        table('Repair time per technician', 'maintenance-technicians', [['Technician', 'name'], ['Requests', 'requests'], ['Average days', 'avgDays']], d.technicians, 'No finished work yet.', function (r) { go({ kind: 'repairs', mode: 'tech', technician: r.id }); })];
    });
  }

  function count() {
    page('count', 'dashCount', {}, function (d) {
      return [h('h2', { text: 'Stock count' }),
        h('div', { class: 'kpis' }, stat('Counted in the last 3 months', d.share + '%', whole(d.counted) + ' of ' + whole(d.total) + ' assets', '', function () { go({ kind: 'counted3' }); }),
          stat('Not scanned for 6+ months', whole(d.stale), '', d.stale ? 'warn' : '', function () { go({ kind: 'stale6' }); }),
          stat('Missing now', whole(d.missing), '', d.missing ? 'bad' : '', function () { go({ kind: 'missing' }); })),
        h('h3', { text: 'Share counted, by location' }),
        h('div', { class: 'bars' }, d.byLocation.length ? d.byLocation.map(function (r) {
          return h('div', { class: 'barrow click', onclick: function () { if (r.id) go({ kind: 'assets', locationId: r.id }); } }, h('div', { class: 'nm', text: r.name }),
            h('div', { class: 'track' }, h('div', { class: 'fill' + (r.share < 50 ? ' low' : ''), style: 'width:' + r.share + '%' })),
            h('div', { class: 'num' }, r.share + '%', h('small', { text: r.last ? 'Last count ' + r.last : 'Never counted' })));
        }) : h('div', { class: 'note', text: 'Nothing to show yet.' })),
        table('Missing assets', 'count-missing', [['Code', 'code'], ['Asset', 'name'], ['Location', 'location'], ['Missing since', 'since']], d.missingList, 'No missing assets.'),
        table('Found away from the recorded location', 'count-elsewhere', [['Asset', function (r) { return r.code + ' ' + r.name; }], ['Recorded at', 'recorded'], ['Found at', 'found'], ['Date', 'date']], d.elsewhere, 'None.'),
        table('Not scanned for 6+ months', 'count-not-scanned', [['Code', 'code'], ['Asset', 'name'], ['Location', 'location'], ['Last scanned', function (r) { return r.last || 'Never'; }]], d.stale6)];
    });
  }

  function transfers() {
    page('transfers', 'dashTransfers', {}, function (d) {
      return [h('h2', { text: 'Transfers' }),
        h('div', { class: 'kpis' }, stat('Awaiting receipt', whole(d.waitingCount), '', d.waitingCount ? 'warn' : ''), stat('Received this month', whole(d.doneThisMonth)),
          stat('Average time to receive', d.avgDays === null ? '-' : d.avgDays + ' days')),
        table('Awaiting receipt', 'transfers-waiting', [['Ref', 'id'], ['Asset', function (r) { return r.code + ' ' + r.name; }], ['From', 'from'], ['To', 'to'], ['Waiting (days)', 'days']], d.waiting, 'Nothing is waiting.'),
        table('History', 'transfers-history', [['Ref', 'id'], ['Asset', function (r) { return r.code + ' ' + r.name; }], ['From', 'from'], ['To', 'to'], ['Requested', 'requestedAt'], ['Received', 'receivedAt']], d.history, 'No transfer has been received yet.')];
    });
  }

  function quality() {
    page('quality', 'dashQuality', {}, function (d) {
      var c = d.counts;
      function box(label, n) { return h('div', { class: 'qbox' + (n ? ' has' : '') }, h('span', { text: label }), h('b', { text: whole(n) })); }
      return [h('h2', { text: 'Data quality' }),
        h('div', { class: 'qgrid' }, box('Tangible assets with no photo', c.noPhoto), box('Categories missing life or Xero accounts', c.noAccounts),
          box('Counted but not matched to the register', c.unmatched), box('Assets with no cost', c.noCost),
          box('Register lines with no asset', c.noAsset), box('Opening balance differs from recalculation', c.differs)),
        table('Assets with no photo', 'quality-no-photo', [['Code', 'code'], ['Asset', 'name'], ['Location', 'location'], ['Registered by', 'by']], d.noPhoto, 'Every tangible asset has a photo.'),
        table('Categories missing useful life or Xero accounts', 'quality-categories', [['Category', 'name'], ['Missing', 'missing']], d.noAccounts, 'All categories are complete.'),
        table('Assets with no cost', 'quality-no-cost', [['Code', 'code'], ['Asset', 'name'], ['Location', 'location']], d.noCost, 'Every asset has a cost.'),
        table('Register lines with no asset', 'quality-no-asset', [['Line', 'id'], ['Name', 'name'], ['Location', 'location'], ['Book value Dec 2026', 'nbv', 'num']], d.noAsset, 'Every register line is matched.'),
        table('Opening balance differs from recalculation', 'quality-opening', [['Code', 'code'], ['Asset', 'name'], ['Booked', 'booked', 'num'], ['Recalculated', 'calculated', 'num']], d.differs, 'No differences above 1 KWD.')];
    });
  }

  /** Photos of an asset. Asset photos load by themselves; maintenance photos load when clicked. Click a photo to see it large. */
  function photoStrip(code, ids, auto) {
    var box = h('div', { class: 'photostrip' });
    ids.forEach(function (id) {
      var slot = h('div', { class: 'photoslot' });
      function load() {
        clear(slot); slot.appendChild(h('div', { class: 'note', text: 'Loading…' }));
        api('dashPhoto', { code: code, fileId: id }).then(function (d) {
          clear(slot);
          var img = h('img', { src: d.dataUrl, alt: code, onclick: function () { big(d.dataUrl); } });
          slot.appendChild(img);
        }).catch(function (e) { clear(slot); slot.appendChild(h('button', { class: 'ghost', onclick: load, text: 'Retry: ' + e.message })); });
      }
      if (auto) load(); else slot.appendChild(h('button', { class: 'ghost', onclick: load, text: 'Show photo' }));
      box.appendChild(slot);
    });
    return box;
  }
  function big(src) {
    var ov = h('div', { class: 'lightbox', onclick: function () { document.body.removeChild(ov); } }, h('img', { src: src, alt: '' }));
    document.body.appendChild(ov);
  }

  /** The full file of one asset, opened by clicking its code or name in any table. */
  function assetFile(code) {
    loading();
    api('dashAsset', { code: code }).then(function (d) {
      var i = d.info, f = d.finance;
      function kv(rows) {
        return h('div', { class: 'factgrid' }, rows.filter(function (r) { return r[1] !== '' && r[1] !== null && r[1] !== undefined; }).map(function (r) {
          return h('div', { class: 'fact' }, h('span', { text: r[0] }), h('b', { text: String(r[1]) }));
        }));
      }
      function section(title, body) { return h('section', { class: 'tablebox' }, h('div', { class: 'tablehead' }, h('h3', { text: title })), h('div', { class: 'pad' }, body)); }
      function m(v) { return v === null || v === undefined ? '' : money(v); }
      var back = h('button', { class: 'ghost', onclick: function () {
        if (history.length > 1) history.back(); else location.hash = '#/overview';
      }, text: 'Back' });
      var parts = [
        h('div', { class: 'filehead' }, back, h('h2', { text: i.code + ' · ' + i.name }), h('span', { class: 'pill', text: i.status }),
          h('a', { class: 'ghost linkbtn', href: './#/scan/' + encodeURIComponent(i.code), text: 'Open in the assets app' }),
          h('button', { class: 'ghost', onclick: function () { exportFile(d); }, text: 'Export' })),
        h('div', { class: 'kpis four' },
          stat('Cost', money(f.cost), f.purchaseDate ? 'Bought ' + f.purchaseDate : ''),
          stat('Accumulated depreciation', money(f.accumulated), 'To the end of ' + f.asOf),
          stat('Book value', f.bookValue === null ? '-' : money(f.bookValue), f.monthly ? 'Depreciation ' + money(f.monthly) + ' a month' : ''),
          stat('Repairs paid', money(d.repairCost), d.repairShare === null ? '' : d.repairShare + '% of book value')),
        section('Asset data', kv([['Category', i.category], ['Type', i.type], ['Location', i.location], ['Department', i.department], ['Brand', i.brand], ['Make', i.make],
          ['Model', i.model], ['Serial number', i.serialNo], ['Condition', i.condition], ['Notes', i.notes], ['Photos', i.photos],
          ['Registered', i.registeredAt ? i.registeredAt + ' by ' + i.registeredBy : ''], ['Last counted', i.lastCountAt ? i.lastCountAt + ' by ' + i.lastCountBy : 'Never'],
          ['Warranty ends', i.warrantyEnd], ['Warranty by', i.warrantyProvider], ['Missing since', i.missingSince]])),
        i.photoIds.length ? section('Photos', photoStrip(i.code, i.photoIds, true)) : null,
        section('Value and depreciation', f.reason && !f.cost ? h('div', { class: 'note', text: f.reason + '. Values are not entered yet.' }) : kv([
          ['Purchase date', f.purchaseDate], ['Supplier', f.supplier], ['Invoice number', f.invoiceNo],
          ['Cost', m(f.cost)], ['Accumulated at 31 Dec 2026', m(f.openingAccum)], ['Useful life (months)', f.lifeMonths], ['Remaining at 1 Jan 2027 (months)', f.remainingMonths],
          ['Monthly depreciation', m(f.monthly)], ['Schedule starts', f.scheduleStart], ['Months left on the schedule', f.monthsLeft],
          ['Accumulated now (' + f.asOf + ')', m(f.accumulated)], ['Book value now', f.bookValue === null ? '' : m(f.bookValue)],
          ['Cost centres (exception)', f.costCentres.join(', ')], ['Matched', f.matchedAt ? f.matchedAt + ' by ' + f.matchedBy : '']]))
      ];
      if (f.oldLines.length) parts.push(table('Old register lines', 'old-lines-' + i.code, [['Line', 'id'], ['Name', 'name'], ['Cost', 'cost', 'num'], ['Accumulated Dec 2026', 'accum', 'num']], f.oldLines));
      parts.push(table('Places and transfers', 'places-' + i.code, [['Date', function (r) { return String(r.at).slice(0, 16); }], ['What', 'kind'], ['From', 'from'], ['To', 'to'], ['Status', 'status'],
        ['By', 'by'], ['Received', function (r) { return r.receivedAt ? String(r.receivedAt).slice(0, 16) + ' by ' + r.receivedBy : ''; }], ['Reason', 'reason']], d.places, 'Never moved.'));
      parts.push(table('Maintenance (' + d.repairs.length + ')', 'maintenance-' + i.code, [['Request', 'id'], ['Date', function (r) { return String(r.requestedAt).slice(0, 10); }], ['Type', 'type'], ['Priority', 'priority'],
        ['Status', 'status'], ['Problem', 'description'], ['Technician', 'technician'], ['Work done', 'workNotes'], ['Outcome', 'outcome'], ['Closed', function (r) { return String(r.closedAt).slice(0, 10); }],
        ['Supplier', 'supplier'], ['Invoice', 'invoiceNo'], ['Cost', 'cost', 'num']], d.repairs, 'No maintenance yet.'));
      var rp = d.repairs.filter(function (r) { return r.photoIds.length; });
      if (rp.length) parts.push(section('Maintenance photos', h('div', null, rp.map(function (r) {
        return h('div', { class: 'photogroup' }, h('div', { class: 'note', text: r.id + ' · ' + String(r.requestedAt).slice(0, 10) + ' · ' + r.type }), photoStrip(i.code, r.photoIds, false));
      }))));
      parts.push(table('Stock counts', 'counts-' + i.code, [['Count', 'id'], ['Date', function (r) { return String(r.at).slice(0, 10); }], ['Location', 'location'], ['Result', 'result'], ['By', 'by']], d.counts, 'Not in any finished count yet.'));
      if (d.disposals.length) parts.push(table('Disposal', 'disposal-' + i.code, [['Request', 'id'], ['Reason', 'reason'], ['Status', 'status'], ['Requested', function (r) { return String(r.requestedAt).slice(0, 10); }],
        ['Date', 'date'], ['Proceeds', 'proceeds', 'num'], ['Book value', 'nbv', 'num'], ['Gain or loss', 'gainLoss', 'num'], ['Decided by', 'decidedBy'], ['Note', 'note']], d.disposals));
      parts.push(table('Every change', 'changes-' + i.code, [['Date', function (r) { return String(r.at).slice(0, 16); }], ['By', 'by'], ['What', 'action'], ['Field', 'field'], ['From', 'from'], ['To', 'to']], d.changes, 'No change recorded.'));
      frame('', parts);
    }).catch(fail);
  }
  function exportFile(d) {
    var i = d.info, f = d.finance, out = [];
    function add(a, b) { out.push([a, b === null || b === undefined ? '' : b]); }
    ['code', 'name', 'status', 'category', 'type', 'location', 'department', 'brand', 'make', 'model', 'serialNo', 'condition', 'notes', 'registeredAt', 'lastCountAt', 'warrantyEnd'].forEach(function (k) { add(k, i[k]); });
    ['purchaseDate', 'cost', 'openingAccum', 'lifeMonths', 'remainingMonths', 'monthly', 'accumulated', 'bookValue', 'supplier', 'invoiceNo'].forEach(function (k) { add(k, f[k]); });
    out.push([]); out.push(['Places and transfers']);
    d.places.forEach(function (r) { out.push([r.at, r.kind, r.from, r.to, r.status, r.by]); });
    out.push([]); out.push(['Maintenance']);
    d.repairs.forEach(function (r) { out.push([r.id, r.requestedAt, r.type, r.status, r.description, r.workNotes, r.cost]); });
    out.push([]); out.push(['Stock counts']);
    d.counts.forEach(function (r) { out.push([r.id, r.at, r.location, r.result]); });
    out.push([]); out.push(['Every change']);
    d.changes.forEach(function (r) { out.push([r.at, r.by, r.action, r.field, r.from, r.to]); });
    download('asset-file-' + i.code + '.csv', ['Item', 'Value'], out);
  }

  /** The list behind a number: opened from any card, bar or row. */
  function listPage(q) {
    loading();
    api('dashList', q).then(function (d) {
      var t = d.totals, bits = [whole(t.count) + (t.count === 1 ? ' row' : ' rows')];
      if (t.cost !== undefined) bits.push('cost ' + money(t.cost));
      if (t.nbv !== undefined) bits.push('book value ' + money(t.nbv));
      if (t.amount !== undefined) bits.push('total ' + money(t.amount));
      frame('', [
        h('div', { class: 'filehead' }, h('button', { class: 'ghost', onclick: function () { if (history.length > 1) history.back(); else location.hash = '#/overview'; }, text: 'Back' }), h('h2', { text: d.title })),
        d.subtitle ? h('div', { class: 'asof', text: d.subtitle }) : null,
        h('div', { class: 'asof', text: bits.join(' · ') + '. Amounts in KWD.' }),
        table('Assets', 'list-' + (q.kind || 'assets'), d.columns, d.rows, 'Nothing here.')
      ]);
    }).catch(fail);
  }

  var ROUTES = { overview: overview, depreciation: depreciation, locations: locations, maintenance: maintenance, count: count, transfers: transfers, quality: quality };
  function route() {
    if (!state.token) return renderLogin();
    var name = (location.hash || '#/overview').replace('#/', '');
    if (name.indexOf('list/') === 0) { var lq; try { lq = JSON.parse(decodeURIComponent(name.slice(5))); } catch (e) { lq = { kind: 'assets' }; } return listPage(lq); }
    if (name.indexOf('asset/') === 0) return assetFile(decodeURIComponent(name.slice(6)));
    (ROUTES[name] || overview)();
  }
  window.addEventListener('hashchange', function () { if (state.token) route(); });

  state.token = savedToken();
  if (state.token) route(); else renderLogin();
})();
