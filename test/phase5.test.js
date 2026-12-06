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

test('Disposed assets are left out', () => {
  ok(acc('disposeNow', { code: 'FL-000002', reason: 'Scrapped', values: { date: '2027-03-10', proceeds: 0 } }));
  const d = ok(admin('dashOverview'));
  assert.strictEqual(d.totals.count, 1);
  assert.strictEqual(d.totals.cost, 1000);
});

test('Only people with dashboard access can open it', () => {
  assert.strictEqual(ok(acc('dashOverview')).totals.count, 1);
  const r = mgt('dashOverview');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'FORBIDDEN');
});

console.log(passed + ' passed');
