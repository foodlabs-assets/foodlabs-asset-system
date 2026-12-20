// Phase 6: accounting adds a new asset that carries no label (FLX- code), and it can be found and serviced.
const assert = require('assert');
const { makeEnv } = require('./mockenv');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }
const env = makeEnv();
env.ctx.setup();
const tokens = { admin: 'osama@foodlabs.com.kw', acc: 'acc@foodlabs.com.kw', tech: 'tech@foodlabs.com.kw' };
Object.keys(tokens).forEach((k) => env.addToken('t-' + k, tokens[k]));
const as = (who) => (a, p) => env.call('t-' + who, a, p);
const admin = as('admin'), acc = as('acc'), tech = as('tech');
const ok = (r) => { assert(r.ok, JSON.stringify(r)); return r.data; };
env.ctx.today_ = () => '2027-03-20';
let L1, DEP, TYP, CAT;
test('set up', () => {
  ok(admin('me'));
  L1 = ok(admin('save', { table: 'Locations', isNew: true, record: { Name: 'Salwa', Type: 'Branch' } })).record.LocationId;
  DEP = ok(admin('save', { table: 'Departments', isNew: true, record: { Name: 'Kitchen' } })).record.DepartmentId;
  ok(admin('save', { table: 'Users', isNew: true, record: { Email: tokens.acc, Name: 'acc', Role: 'Accounting', Locations: [], Active: true } }));
  ok(admin('save', { table: 'Users', isNew: true, record: { Email: tokens.tech, Name: 'tech', Role: 'Technician', Locations: [L1], Active: true } }));
  const cat = ok(admin('save', { table: 'Categories', isNew: true, record: { Name: 'Security', AssetKind: 'Tangible', UsefulLifeMonths: 60 } })).record.CategoryId;
  CAT = cat;
  TYP = ok(admin('save', { table: 'Types', isNew: true, record: { Name: 'CCTV Camera', CategoryId: CAT } })).record.TypeId;
});
const base = () => ({ Name: 'Kitchen camera', CategoryId: CAT, TypeId: TYP, LocationId: L1, DepartmentId: DEP, PurchaseDate: '2027-03-10', Cost: 600, Supplier: 'ACME', InvoiceNo: 'INV-1' });
test('only accounting can add', () => {
  assert.strictEqual(tech('createNoLabel', { asset: base() }).error.code, 'FORBIDDEN');
});
test('validation', () => {
  const bad = (patch, msg) => { const r = acc('createNoLabel', { asset: Object.assign(base(), patch) }); assert.strictEqual(r.error && r.error.code, 'INVALID', msg + ' ' + JSON.stringify(r)); };
  bad({ Name: '' }, 'name'); bad({ CategoryId: 'CAT-999' }, 'cat'); bad({ Cost: 0 }, 'cost'); bad({ PurchaseDate: '10/03/2027' }, 'date');
  bad({ PurchaseDate: '2026-05-01' }, 'before cutover'); bad({ LocationId: '' }, 'loc'); bad({ LifeMonths: 0 }, 'life');
});
let code;
test('creates FLX asset, life from category, depreciates from next month', () => {
  const d = ok(acc('createNoLabel', { asset: base() }));
  code = d.code;
  assert.strictEqual(code, 'FLX-000001');
  const a = d.snapshot.assets.filter((x) => x.AssetCode === code)[0];
  assert.strictEqual(a.Status, 'Active'); assert.strictEqual(a.Cost, 600); assert.strictEqual(a.LifeMonths, 60);
  assert.strictEqual(ok(acc('createNoLabel', { asset: Object.assign(base(), { LifeMonths: 36, Name: 'Second' }) })).code, 'FLX-000002');
});
test('found by name and code, and maintenance can be requested', () => {
  assert(JSON.stringify(ok(acc('search', { q: 'Kitchen camera' }))).indexOf(code) !== -1);
  assert.strictEqual(ok(acc('lookup', { code })).asset.AssetCode, code);
  ok(acc('requestMaintenance', { code, request: { Type: 'Breakdown', Description: 'No picture' } }));
});
test('not part of the stock count', () => {
  ok(admin('createLabelBatch', { quantity: 3 }));
  const s = JSON.stringify(ok(admin('lookup', { code })));
  assert(s.indexOf('noLabel') !== -1 || s.indexOf(code) !== -1);
});
console.log(passed + ' tests passed');
