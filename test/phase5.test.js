// Phase 5: dashboard Overview (tangible assets only, split by location/category/brand/department).
const assert = require('assert');
const { makeEnv } = require('./mockenv');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

const env = makeEnv();
env.ctx.setup();
const tokens = { admin: 'osama@foodlabs.com.kw', acc: 'acc@foodlabs.com.kw', mgt: 'mgt@foodlabs.com.kw' };
Object.keys(tokens).forEach((k) => env.addToken('t-' + k, tokens[k]));
const as = (who) => (action, payload) => env.call('t-' + who, action, payload);
const admin = as('admin'), acc = as('acc'), mgt = as('mgt');
const ok = (r) => { assert(r.ok, JSON.stringify(r)); return r.data; };
env.ctx.today_ = () => '2027-03-20';

let L1, L2, DEP, TYP;
test('set up: two locations, a tangible and an intangible category, assets', () => {
  ok(admin('me'));
  ok(admin('save', { table: 'Brands', isNew: true, record: { Name: "Philly's" } }));
  L1 = ok(admin('save', { table: 'Locations', isNew: true, record: { Name: 'Salwa', Type: 'Branch', Brand: 'BRD-001' } })).record.LocationId;
  L2 = ok(admin('save', { table: 'Locations', isNew: true, record: { Name: 'Head Office', Type: 'Office' } })).record.LocationId;
  DEP = ok(admin('save', { table: 'Departments', isNew: true, record: { Name: 'Accounting' } })).record.DepartmentId;
  ok(admin('save', { table: 'Users', isNew: true, record: { Email: tokens.acc, Name: 'acc', Role: 'Accounting', Locations: [], Active: true, DashboardAccess: true } }));
  ok(admin('save', { table: 'Users', isNew: true, record: { Email: tokens.mgt, Name: 'mgt', Role: 'Management', Locations: [], Active: true } }));
  TYP = ok(admin('save', { table: 'Types', isNew: true, record: { Name: 'Oven', CategoryId: 'CAT-001' } })).record.TypeId;
  ok(admin('createLabelBatch', { quantity: 10 }));
  const mk = (code, loc, fin) => {
    ok(admin('register', { code, asset: { Name: 'Asset ' + code, CategoryId: 'CAT-001', TypeId: TYP, LocationId: loc, DepartmentId: DEP, Condition: 'Used' } }));
    ok(acc('setFinance', { code, values: Object.assign({ activate: true }, fin) }));
  };
  mk('FL-000001', L1, { Cost: 1000, PurchaseDate: '2025-01-01', LifeMonths: 60, OpeningAccumDepr: 400, RemainingMonths: 36 });
  mk('FL-000002', L2, { Cost: 500, PurchaseDate: '2025-01-01', LifeMonths: 60, OpeningAccumDepr: 100, RemainingMonths: 48 });
});

test('Overview totals and splits', () => {
  const d = ok(admin('dashOverview'));
  assert.strictEqual(d.totals.count, 2);
  assert.strictEqual(d.totals.cost, 1500);
  assert.strictEqual(d.totals.nbv, 1000);
  assert.strictEqual(d.totals.accum, 500);
  ['location', 'category', 'brand', 'department'].forEach((k) => {
    assert.strictEqual(d.split[k].reduce((s, r) => s + r.nbv, 0), 1000, k);
    assert.strictEqual(d.split[k].reduce((s, r) => s + r.count, 0), 2, k);
  });
  assert.strictEqual(d.split.location[0].name.length > 0, true);
  assert(d.split.location[0].nbv >= d.split.location[1].nbv, 'sorted by value');
});

test('An asset disposed after the reporting month is still counted in that month', () => {
  ok(acc('disposeNow', { code: 'FL-000002', reason: 'Scrapped', values: { date: '2027-03-10', proceeds: 0 } }));
  const d = ok(admin('dashOverview'));
  assert.strictEqual(d.totals.count, 2);
  assert.strictEqual(d.totals.cost, 1500);
});

test('Only people with dashboard access can open it', () => {
  assert.strictEqual(ok(acc('dashOverview')).totals.count, 2);
  const r = mgt('dashOverview');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'FORBIDDEN');
});


test('Overview filters, month list and comparison', () => {
  const d = ok(admin('dashOverview', { locationId: L1 }));
  assert.strictEqual(d.totals.count, 1);
  assert(d.months.length >= 1 && d.asOf === d.months[0]);
  assert(d.options.locations.length >= 2 && d.options.categories.length >= 1);
  assert.strictEqual(typeof d.before.nbv, 'number');
});

test('Depreciation: roll-forward balances and lists fully depreciated assets', () => {
  const d = ok(admin('dashDepr'));
  const r = d.rollForward;
  assert.strictEqual(r.check, 0);
  assert.strictEqual(d.kinds.tangible + d.kinds.intangible, r.closing);
  assert(Array.isArray(d.fullyDepreciated) && Array.isArray(d.byMonth));
});

test('Locations: assets, values and comparison', () => {
  const d = ok(admin('dashLocation', { locationId: L1, compareId: L2 }));
  assert.strictEqual(d.a.count, 1);
  assert.strictEqual(d.a.rows[0].code, 'FL-000001');
  assert.strictEqual(d.b.count, 1);
  assert.strictEqual(ok(admin('dashLocation', {})).a, null);
});

test('Maintenance: open requests, cost and repair time', () => {
  ok(admin('requestMaintenance', { code: 'FL-000001', request: { Type: 'Breakdown', Description: 'Not heating', Priority: 'Normal' } }));
  let d = ok(admin('dashMaintenance'));
  assert.strictEqual(d.openCount, 1);
  assert.strictEqual(d.costYear, 0);
  assert.strictEqual(d.open[0].code, 'FL-000001');
});

test('Stock count, Transfers and Data quality answer', () => {
  const c = ok(admin('dashCount'));
  assert.strictEqual(c.total, 1);
  assert.strictEqual(c.stale, 1);
  const t = ok(admin('dashTransfers'));
  assert.strictEqual(t.waitingCount, 0);
  ok(admin('requestTransfer', { code: 'FL-000001', toLocationId: L2, toDepartmentId: DEP, reason: 'Needed there' }));
  assert.strictEqual(ok(admin('dashTransfers')).waitingCount, 1);
  const q = ok(admin('dashQuality'));
  assert.strictEqual(q.counts.noPhoto, 0, 'every registered asset now has a photo');
  assert(q.noAccounts.length >= 1);
});

test('Asset file: data, value, places, repairs, counts and changes', () => {
  ok(acc('updateAsset', { code: 'FL-000002', asset: { LocationId: L1 } }));
  const d = ok(admin('dashAsset', { code: 'FL-000002' }));
  assert.strictEqual(d.info.code, 'FL-000002');
  assert.strictEqual(d.info.location.indexOf('Salwa') !== -1, true, 'current location');
  assert.strictEqual(d.finance.cost, 500);
  assert.strictEqual(d.finance.bookValue, d.finance.cost - d.finance.accumulated);
  assert(d.finance.monthly > 0);
  assert(d.places.some((p) => p.kind === 'Corrected location' && p.to.indexOf('Salwa') !== -1 && p.from.indexOf('Head Office') !== -1), 'location correction listed with names');
  assert(Array.isArray(d.repairs) && Array.isArray(d.counts) && Array.isArray(d.disposals));
  assert(d.changes.length >= 1 && d.changes.some((c) => c.field === 'LocationId'));
  assert.strictEqual(d.info.photoIds.length, 1, 'photo ids are listed');
  const ph = ok(admin('dashPhoto', { code: 'FL-000002', fileId: d.info.photoIds[0] }));
  assert(ph.dataUrl.startsWith('data:image/'), 'photo comes back as an image');
  assert.strictEqual(admin('dashPhoto', { code: 'FL-000002', fileId: 'not-mine' }).error.code, 'NOT_FOUND', 'only photos of this asset');
  assert.strictEqual(mgt('dashPhoto', { code: 'FL-000002', fileId: d.info.photoIds[0] }).error.code, 'FORBIDDEN', 'dashboard access needed');
  assert.strictEqual(admin('dashAsset', { code: 'FL-000999' }).error.code, 'NOT_FOUND');
  assert.strictEqual(admin('dashAsset', { code: 'nope' }).error.code, 'INVALID');
  assert.strictEqual(ok(admin('dashMaintenance')).costByAsset.every((r) => r.code), true);
});

test('Drill-down lists match the numbers on the cards', () => {
  const ov = ok(admin('dashOverview'));
  const all = ok(admin('dashList', { kind: 'assets' }));
  assert.strictEqual(all.rows.length, ov.totals.count, 'assets list = Assets card');
  assert.strictEqual(all.totals.cost, ov.totals.cost);
  assert.strictEqual(all.totals.nbv, ov.totals.nbv);
  const loc = ov.split.location[0];
  assert(loc.id, 'split rows carry an id');
  const one = ok(admin('dashList', { kind: 'assets', locationId: loc.id }));
  assert.strictEqual(one.rows.length, loc.count, 'location row = its list');
  assert(Array.isArray(ov.split.type) && ov.split.type.length >= 1, 'split by type exists');
  assert.strictEqual(ov.split.type.reduce((n, r) => n + r.count, 0), ov.totals.count, 'types add up to the total');
  assert.strictEqual(ov.split.type.reduce((n, r) => n + r.nbv, 0).toFixed(3), ov.totals.nbv.toFixed(3));
  const ty = ov.split.type.find((r) => r.id);
  assert.strictEqual(ok(admin('dashList', { kind: 'assets', typeId: ty.id })).rows.length, ty.count, 'type row = its list');
  assert.strictEqual(ok(admin('dashList', { kind: 'assets', noBrand: true })).rows.every((r) => r.brand === ''), true);
  const dp = ok(admin('dashDepr'));
  assert.strictEqual(ok(admin('dashList', { kind: 'closing' })).totals.nbv, dp.rollForward.closing, 'closing list = Closing card');
  assert.strictEqual(ok(admin('dashList', { kind: 'opening' })).totals.nbv, dp.rollForward.opening, 'opening list = Opening card');
  assert.strictEqual(ok(admin('dashList', { kind: 'additions' })).totals.cost, dp.rollForward.additions, 'additions list = Additions card');
  assert.strictEqual(ok(admin('dashList', { kind: 'deprTotal' })).totals.amount, dp.rollForward.depreciation, 'depreciation list = Depreciation card');
  dp.byMonth.forEach((m) => assert.strictEqual(ok(admin('dashList', { kind: 'deprMonth', month: m.period })).totals.amount, m.total, 'month ' + m.period));
  const mt = ok(admin('dashMaintenance'));
  assert.strictEqual(ok(admin('dashList', { kind: 'repairs', mode: 'open' })).rows.length, mt.openCount);
  assert.strictEqual(ok(admin('dashList', { kind: 'repairs', mode: 'older' })).rows.length, mt.older);
  assert.strictEqual(ok(admin('dashList', { kind: 'repairs', mode: 'year' })).totals.cost, mt.costYear);
  const c = ok(admin('dashCount'));
  assert.strictEqual(ok(admin('dashList', { kind: 'missing' })).rows.length, c.missing);
  assert.strictEqual(ok(admin('dashList', { kind: 'stale6' })).rows.length, c.stale);
  assert.strictEqual(ok(admin('dashList', { kind: 'counted3' })).rows.length, c.counted);
  assert.strictEqual(ok(admin('dashList', { kind: 'underReview' })).rows.length, ov.excluded.underReview);
  assert.strictEqual(admin('dashList', { kind: 'nonsense' }).error.code, 'INVALID');
});

test('Every dashboard action refuses people without access', () => {
  ['dashList', 'dashAsset', 'dashOverview', 'dashDepr', 'dashLocation', 'dashMaintenance', 'dashCount', 'dashTransfers', 'dashQuality'].forEach((a) => {
    const r = mgt(a, { code: 'FL-000001' });
    assert.strictEqual(r.ok, false, a);
    assert.strictEqual(r.error.code, 'FORBIDDEN', a);
  });
});


test('Security: cutover and salvage are locked once a month is approved; only Admin sets the cutover', () => {
  const r1 = acc('save', { table: 'Settings', isNew: false, record: { Key: 'CutoverDate', Value: '2020-01-01' } });
  assert.strictEqual(r1.ok, false); assert.strictEqual(r1.error.code, 'FORBIDDEN');
  const ccs = ok(admin('list', { table: 'CostCenters' })).rows.map((c) => ({ CostCenterId: c.CostCenterId, Sales: 1000 }));
  ok(acc('saveSales', { period: '2027-01', entries: ccs }));
  ok(acc('approveRun', { period: '2027-01' }));
  const r2 = admin('save', { table: 'Settings', isNew: false, record: { Key: 'CutoverDate', Value: '2020-01-01' } });
  assert.strictEqual(r2.ok, false); assert.strictEqual(r2.error.code, 'INVALID');
  const r3 = acc('save', { table: 'Settings', isNew: false, record: { Key: 'SalvageValue', Value: '5' } });
  assert.strictEqual(r3.ok, false);
});

test('Security: free text that starts with a formula sign is stored as text', () => {
  const F = '=HYPERLINK("http://evil","x")';
  const r = ok(admin('save', { table: 'Brands', isNew: true, record: { Name: F } }));
  assert(!/^=/.test(r.record.Name));
});

test('Security: no more than 6 photos in one request', () => {
  const photo = 'data:image/png;base64,iVBORw0KGgo=';
  const r = admin('register', { code: 'FL-000009', asset: { Name: 'X', CategoryId: 'CAT-001', TypeId: TYP, LocationId: L1, DepartmentId: DEP, Condition: 'Used' }, photos: Array(7).fill(photo) });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.error.code, 'INVALID');
});

console.log(passed + ' passed');
