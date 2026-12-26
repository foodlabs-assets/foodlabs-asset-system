// Runs Code.gs in a Node VM with in-memory mocks of the Apps Script services.
const assert = require('assert');
const { makeEnv } = require('./mockenv');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

const env = makeEnv();
test('setup creates sheets, settings and seed categories', () => {
  env.ctx.setup();
  ['Users', 'Locations', 'Departments', 'Brands', 'Categories', 'Types', 'Settings', 'AuditLog']
    .forEach((n) => assert(env.sheets[n], 'missing ' + n));
  assert.strictEqual(env.sheets.Categories.data.length, 8);
  assert.strictEqual(env.sheets.Settings.data.length, 14);
  assert.strictEqual(env.props.BOOTSTRAP_ADMIN, 'osama@foodlabs.com.kw');
  env.ctx.setup(); // idempotent
  assert.strictEqual(env.sheets.Categories.data.length, 8);
  assert.strictEqual(env.sheets.Settings.data.length, 14);
});

env.addToken('t-osama', 'Osama@foodlabs.com.kw');
env.addToken('t-acc', 'acc@foodlabs.com.kw');
env.addToken('t-mgr', 'rima@foodlabs.com.kw');
env.addToken('t-stranger', 'someone@gmail.com');
env.addToken('t-wrongaud', 'osama@foodlabs.com.kw', { aud: 'other' });
env.addToken('t-expired', 'osama@foodlabs.com.kw', { exp: String(Math.floor(Date.now() / 1000) - 10) });

test('rejects missing, invalid, wrong-audience and expired tokens', () => {
  assert.strictEqual(env.call(undefined, 'me').error.code, 'AUTH');
  assert.strictEqual(env.call('garbage', 'me').error.code, 'AUTH');
  assert.strictEqual(env.call('t-wrongaud', 'me').error.code, 'AUTH');
  assert.strictEqual(env.call('t-expired', 'me').error.code, 'AUTH');
});

test('stranger cannot bootstrap before admin exists', () => {
  assert.strictEqual(env.call('t-stranger', 'me').error.code, 'FORBIDDEN');
  assert.strictEqual(env.sheets.Users.data.length, 1);
});

test('bootstrap admin is created on first sign-in', () => {
  const r = env.call('t-osama', 'me');
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.user.role, 'Admin');
  assert.strictEqual(r.data.user.canAdmin, true);
  assert.strictEqual(env.sheets.Users.data.length, 2);
});

test('token verification is cached', () => {
  const before = env.fetchCount();
  env.call('t-osama', 'me');
  assert.strictEqual(env.fetchCount(), before);
});

test('meta exposes admin tables to admin', () => {
  const r = env.call('t-osama', 'meta');
  assert.deepStrictEqual(Object.keys(r.data.tables).sort(),
    ['Brands', 'Categories', 'CostCenters', 'Departments', 'LabelTemplates', 'Locations', 'Makes', 'NotificationTypes', 'Settings', 'Types', 'Users', 'XeroBalances']);
});

test('creating locations gives sequential IDs and audit rows', () => {
  let r = env.call('t-osama', 'save', { table: 'Brands', record: { Name: "Philly's" }, isNew: true });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.record.BrandId, 'BRD-001');
  r = env.call('t-osama', 'save', { table: 'Locations', record: { Name: 'Salwa', Type: 'Branch', Brand: 'BRD-001' }, isNew: true });
  assert.strictEqual(r.data.record.LocationId, 'LOC-001');
  r = env.call('t-osama', 'save', { table: 'Locations', record: { Name: 'Central kitchen', Type: 'Central kitchen' }, isNew: true });
  assert.strictEqual(r.data.record.LocationId, 'LOC-002');
  assert(env.sheets.AuditLog.data.length >= 4);
});

test('validation: required, unique, select, ref, number range, formula injection', () => {
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Locations', record: { Type: 'Branch' }, isNew: true }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Locations', record: { Name: 'salwa', Type: 'Branch', Brand: 'BRD-001' }, isNew: true }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Locations', record: { Name: 'X', Type: 'Moon' }, isNew: true }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Locations', record: { Name: 'Y', Type: 'Branch', Brand: 'BRD-999' }, isNew: true }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Categories', record: { CategoryId: 'CAT-001', Name: 'Kitchen equipment', AssetKind: 'Tangible', ResidualPct: 150 } }).error.code, 'INVALID');
  const r = env.call('t-osama', 'save', { table: 'Departments', record: { Name: '=HYPERLINK("x")' }, isNew: true });
  assert(r.ok);
  assert(r.data.record.Name.startsWith("'="));
});

test('update records only changed fields in audit log', () => {
  const before = env.sheets.AuditLog.data.length;
  const r = env.call('t-osama', 'save', { table: 'Categories', record: {
    CategoryId: 'CAT-001', Name: 'Kitchen equipment', AssetKind: 'Tangible', UsefulLifeMonths: 60, ResidualPct: 0, Active: true } });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(env.sheets.AuditLog.data.length - before, 2);
  const again = env.call('t-osama', 'save', { table: 'Categories', record: {
    CategoryId: 'CAT-001', Name: 'Kitchen equipment', AssetKind: 'Tangible', UsefulLifeMonths: 60, ResidualPct: 0, Active: true } });
  assert.strictEqual(again.data.unchanged, true);
});

test('users: accounting can add managers but cannot grant or touch Admin', () => {
  let r = env.call('t-osama', 'save', { table: 'Users', isNew: true,
    record: { Email: 'Acc@Foodlabs.com.kw', Name: 'Accountant', Role: 'Accounting', Active: true } });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.record.Email, 'acc@foodlabs.com.kw');
  r = env.call('t-acc', 'save', { table: 'Users', isNew: true,
    record: { Email: 'rima@foodlabs.com.kw', Name: 'Rima', Role: 'Manager', Locations: ['LOC-001'], Active: true } });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(env.call('t-acc', 'save', { table: 'Users', isNew: true,
    record: { Email: 'x@foodlabs.com.kw', Name: 'X', Role: 'Admin' } }).error.code, 'FORBIDDEN');
  assert.strictEqual(env.call('t-acc', 'save', { table: 'Users',
    record: { Email: 'osama@foodlabs.com.kw', Name: 'Osama', Role: 'Admin', Active: false } }).error.code, 'FORBIDDEN');
  assert.strictEqual(env.call('t-acc', 'save', { table: 'Users', isNew: true,
    record: { Email: 'y@foodlabs.com.kw', Name: 'Y', Role: 'Manager', Locations: 'LOC-404' } }).error.code, 'INVALID');
});

test('managers have no admin access', () => {
  const me = env.call('t-mgr', 'me');
  assert.strictEqual(me.data.user.role, 'Manager');
  assert.deepStrictEqual(me.data.user.locations, ['LOC-001']);
  assert.deepStrictEqual(Object.keys(env.call('t-mgr', 'meta').data.tables), []);
  assert.strictEqual(env.call('t-mgr', 'list', { table: 'Users' }).error.code, 'FORBIDDEN');
  assert.strictEqual(env.call('t-mgr', 'save', { table: 'Locations', record: { Name: 'Z', Type: 'Branch' }, isNew: true }).error.code, 'FORBIDDEN');
});

test('last admin cannot demote or deactivate themselves', () => {
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Users',
    record: { Email: 'osama@foodlabs.com.kw', Name: 'Osama', Role: 'Accounting', Active: true } }).error.code, 'INVALID');
});

test('deactivated user is locked out', () => {
  env.call('t-osama', 'save', { table: 'Users',
    record: { Email: 'rima@foodlabs.com.kw', Name: 'Rima', Role: 'Manager', Locations: 'LOC-001', Active: false } });
  assert.strictEqual(env.call('t-mgr', 'me').error.code, 'FORBIDDEN');
});

test('settings can be edited but not added; unknown table and action rejected', () => {
  assert(env.call('t-osama', 'save', { table: 'Settings', record: { Key: 'CountReminderMonths', Value: '6' } }).ok);
  assert.strictEqual(env.call('t-osama', 'save', { table: 'Settings', record: { Key: 'New', Value: '1' }, isNew: true }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'list', { table: 'AuditLog' }).error.code, 'BAD_REQUEST');
  assert.strictEqual(env.call('t-osama', 'drop').error.code, 'BAD_REQUEST');
});

test('audit history per record', () => {
  const r = env.call('t-osama', 'audit', { table: 'Categories', id: 'CAT-001' });
  assert(r.data.rows.length >= 2);
});

test('list returns rows without internal row numbers', () => {
  const r = env.call('t-osama', 'list', { table: 'Locations' });
  assert.strictEqual(r.data.rows.length, 2);
  assert.strictEqual(r.data.rows[0].__row, undefined);
});

test('bootstrap returns meta and every admin table in one call', () => {
  const r = env.call('t-osama', 'bootstrap');
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.user.role, 'Admin');
  assert.strictEqual(r.data.data.Locations.length, 2);
  assert.strictEqual(r.data.data.Categories.length, 7);
  assert(!('AuditLog' in r.data.data));
  assert.deepStrictEqual(Object.keys(env.call('t-acc', 'bootstrap').data.data).length, 12);
});

test('table reads come from cache and writes invalidate it', () => {
  env.call('t-osama', 'list', { table: 'Brands' });
  const sh = env.sheets.Brands;
  const orig = sh.getRange;
  let reads = 0;
  sh.getRange = function () { reads++; return orig.apply(sh, arguments); };
  env.call('t-osama', 'list', { table: 'Brands' });
  assert.strictEqual(reads, 0, 'second list should not touch the sheet');
  env.call('t-osama', 'save', { table: 'Brands', record: { Name: 'Burger Bros' }, isNew: true });
  const after = env.call('t-osama', 'list', { table: 'Brands' });
  assert(after.data.rows.some((b) => b.Name === 'Burger Bros'));
  sh.getRange = orig;
});

test('large tables are chunked across cache keys', () => {
  const big = [];
  for (let i = 0; i < 3000; i++) big.push({ a: 'x'.repeat(50) + i });
  env.ctx.cachePutJson_('tbl_Big', big, 600);
  assert(Number(env.cache['tbl_Big_n']) > 1);
  assert.strictEqual(env.ctx.cacheGetJson_('tbl_Big').length, 3000);
});

// ------------------------------------------------------------------ phase 2
test('setup seeds label sizes and count window setting', () => {
  env.ctx.setup();
  assert.strictEqual(env.sheets.LabelTemplates.data.length, 3);
  const b = env.call('t-osama', 'bootstrap').data;
  assert.strictEqual(b.settings.countTeamOpen, false);
  assert.strictEqual(b.settings.labelPrefix, 'FL');
  assert(b.lists.Categories.length >= 7);
});

test('label batches run on from the last number', () => {
  let r = env.call('t-osama', 'createLabelBatch', { quantity: 100 });
  assert(r.ok, JSON.stringify(r));
  assert.deepStrictEqual([r.data.batch.FromNo, r.data.batch.ToNo], [1, 100]);
  r = env.call('t-osama', 'createLabelBatch', { quantity: 50, notes: 'Second roll' });
  assert.deepStrictEqual([r.data.batch.FromNo, r.data.batch.ToNo], [101, 150]);
  assert.strictEqual(env.call('t-osama', 'createLabelBatch', { quantity: 0 }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-mgr2', 'createLabelBatch', { quantity: 5 }).error.code, 'AUTH');
});

env.addToken('t-count', 'count1@foodlabs.com.kw');
env.addToken('t-mgr2', 'hamad@foodlabs.com.kw');

test('lookup tells invalid, not printed and blank labels apart', () => {
  assert.strictEqual(env.call('t-osama', 'lookup', { code: 'hello' }).data.status, 'invalid');
  assert.strictEqual(env.call('t-osama', 'lookup', { code: 'FL-000999' }).data.status, 'not_issued');
  const r = env.call('t-osama', 'lookup', { code: 'fl-000001' }).data;
  assert.strictEqual(r.status, 'unregistered');
  assert.strictEqual(r.code, 'FL-000001');
  assert.strictEqual(r.canRegister, true);
});

let typeId;
test('count team can register only while the count is open', () => {
  env.call('t-osama', 'save', { table: 'Users', isNew: true, record: { Email: 'count1@foodlabs.com.kw', Name: 'Count One', Role: 'CountTeam', Active: true } });
  env.call('t-osama', 'save', { table: 'Users', isNew: true, record: { Email: 'hamad@foodlabs.com.kw', Name: 'Hamad', Role: 'Manager', Locations: 'LOC-002', Active: true } });
  const t = env.call('t-osama', 'save', { table: 'Types', isNew: true, record: { Name: 'Oven', CategoryId: 'CAT-001' } });
  typeId = t.data.record.TypeId;
  const asset = { Name: 'Combi oven', CategoryId: 'CAT-001', TypeId: typeId, LocationId: 'LOC-002', DepartmentId: 'DEP-001', Condition: 'Used' };
  assert.strictEqual(env.call('t-count', 'lookup', { code: 'FL-000001' }).data.canRegister, false);
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000001', asset }).error.code, 'FORBIDDEN');
  assert(env.call('t-osama', 'setCountWindow', { open: true }).ok);
  const img = 'data:image/jpeg;base64,' + Buffer.from('fakejpeg').toString('base64');
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000001', asset, photos: [img], newMake: 'Rational' }).error.code, 'FORBIDDEN', 'count team cannot add a make');
  assert.strictEqual(env.call('t-count', 'addMake', { name: 'Rational' }).error.code, 'FORBIDDEN');
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000001', asset, photos: [] }).error.code, 'INVALID', 'a photo is required');
  const mkAdd = env.call('t-osama', 'addMake', { name: 'Rational' });
  assert(mkAdd.ok, JSON.stringify(mkAdd));
  assert.strictEqual(env.call('t-osama', 'addMake', { name: 'rational' }).data.make.id, mkAdd.data.make.id, 'same make is reused');
  assert.strictEqual(env.call('t-osama', 'addMake', { name: '  ' }).error.code, 'INVALID');
  const r = env.call('t-count', 'register', { code: 'FL-000001', asset: Object.assign({}, asset, { MakeId: mkAdd.data.make.id }), photos: [img] });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.asset.Status, 'Under review');
  assert.strictEqual(r.data.asset.Photos.length, 1);
  assert.strictEqual(r.data.asset.Cost, undefined, 'count team must not see money fields');
  const mkRows = env.sheets.Makes.data.slice(1);
  assert(mkRows.some((row) => row[1] === 'Rational' && row[2] === 'Approved'), 'made by accounting: approved at once');
  assert.strictEqual(mkRows.filter((row) => String(row[1]).toLowerCase() === 'rational').length, 1);
  const r2 = env.call('t-count', 'register', { code: 'FL-000002', asset: Object.assign({}, asset, { Name: 'Oven 2' }) });
  assert(r2.ok, JSON.stringify(r2));
});

test('makes found in the old register are added once', () => {
  const names = env.sheets.Makes.data.slice(1).map((row) => row[1]);
  ['Lenovo', 'Kuvings', 'Breville', 'Black+Decker', 'Zumex'].forEach((n) => assert(names.includes(n), n));
  assert.strictEqual(new Set(names.map((n) => n.toLowerCase())).size, names.length, 'no duplicates');
});

test('register validation: required, wrong type for category, duplicates, unprinted labels', () => {
  const base = { Name: 'X', CategoryId: 'CAT-001', TypeId: typeId, LocationId: 'LOC-002', DepartmentId: 'DEP-001', Condition: 'New' };
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000003', asset: Object.assign({}, base, { DepartmentId: '' }) }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000003', asset: Object.assign({}, base, { CategoryId: 'CAT-002' }) }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000001', asset: base }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000500', asset: base }).error.code, 'INVALID');
});

test('managers see only their locations; finance sees values', () => {
  const m = env.call('t-mgr2', 'lookup', { code: 'FL-000001' }).data;
  assert.strictEqual(m.status, 'registered');
  assert.strictEqual(m.asset.Cost, undefined);
  const a = env.call('t-osama', 'lookup', { code: 'FL-000001' }).data;
  assert('Cost' in a.asset);
  env.call('t-osama', 'save', { table: 'Users', record: { Email: 'hamad@foodlabs.com.kw', Name: 'Hamad', Role: 'Manager', Locations: 'LOC-001', Active: true } });
  assert.strictEqual(env.call('t-mgr2', 'lookup', { code: 'FL-000001' }).data.status, 'elsewhere');
  assert.strictEqual(env.call('t-mgr2', 'photo', { code: 'FL-000001', fileId: 'file-1' }).error.code, 'FORBIDDEN');
  const ph = env.call('t-count', 'photo', { code: 'FL-000001', fileId: 'file-1' });
  assert(ph.ok && ph.data.dataUrl.startsWith('data:image/jpeg;base64,'));
});

const legacyRows = [
  { LineId: 'OLD-EQP1', Source: 'Old register', Name: 'Ovens (2 pcs)', Cost: 1000, LifeMonths: 60, AccumDeprDec2026: 600, NbvDec2026: 400, RemainingMonths: 24, PurchaseDate: '2023-01-10' },
  { LineId: 'NEW-001', Source: 'New register', Name: 'Shop fit-out', Cost: 5000, LifeMonths: 60, AccumDeprDec2026: 1000, NbvDec2026: 4000, RemainingMonths: 48, PurchaseDate: '2025-01-05' },
  { LineId: 'NEW-002', Source: 'New register', Name: 'Missing mixer', Cost: 300, LifeMonths: 60, AccumDeprDec2026: 100, NbvDec2026: 200, RemainingMonths: 40, PurchaseDate: '2024-05-01' }
];

test('legacy import: accounting only, rejects bad numbers and duplicate ids', () => {
  assert.strictEqual(env.call('t-count', 'importLegacy', { rows: legacyRows }).error.code, 'FORBIDDEN');
  assert.strictEqual(env.call('t-osama', 'importLegacy', { rows: [legacyRows[0], legacyRows[0]] }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'importLegacy', { rows: [Object.assign({}, legacyRows[0], { Cost: 'abc' })] }).error.code, 'INVALID');
  const r = env.call('t-osama', 'importLegacy', { rows: legacyRows });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.count, 3);
  // re-import before matching replaces cleanly
  assert.strictEqual(env.call('t-osama', 'importLegacy', { rows: legacyRows }).data.count, 3);
  assert.strictEqual(env.sheets.LegacyLines.data.length, 4);
});

test('matching splits one line across two counted assets and must add up', () => {
  const bad = env.call('t-osama', 'match', { lineId: 'OLD-EQP1', allocations: [{ code: 'FL-000001', cost: 500, accum: 300 }, { code: 'FL-000002', cost: 400, accum: 300 }] });
  assert.strictEqual(bad.error.code, 'INVALID');
  const r = env.call('t-osama', 'match', { lineId: 'OLD-EQP1', allocations: [{ code: 'FL-000001', cost: 500, accum: 300 }, { code: 'FL-000002', cost: 500, accum: 300 }] });
  assert(r.ok, JSON.stringify(r));
  const a1 = r.data.assets.find((a) => a.AssetCode === 'FL-000001');
  assert.strictEqual(a1.Status, 'Active');
  assert.strictEqual(Number(a1.Cost), 500);
  assert.strictEqual(Number(a1.RemainingMonths), 24);
  assert.strictEqual(r.data.legacy.find((l) => l.LineId === 'OLD-EQP1').MatchStatus, 'Matched');
  assert.strictEqual(env.call('t-osama', 'importLegacy', { rows: legacyRows }).error.code, 'INVALID', 'no re-import after matching starts');
});

test('undo match puts assets back under review', () => {
  const r = env.call('t-osama', 'unmatch', { lineId: 'OLD-EQP1' });
  assert(r.ok);
  assert.strictEqual(r.data.assets.find((a) => a.AssetCode === 'FL-000001').Status, 'Under review');
  assert.strictEqual(r.data.legacy.find((l) => l.LineId === 'OLD-EQP1').MatchStatus, 'Unmatched');
  env.call('t-osama', 'match', { lineId: 'OLD-EQP1', allocations: [{ code: 'FL-000001', cost: 500, accum: 300 }, { code: 'FL-000002', cost: 500, accum: 300 }] });
});

test('no-label asset from a fit-out line, and a line marked not found', () => {
  const r = env.call('t-osama', 'createFromLine', { lineId: 'NEW-001', asset: { CategoryId: 'CAT-006', LocationId: 'LOC-001', Name: 'Salwa fit-out' } });
  assert(r.ok, JSON.stringify(r));
  const a = r.data.assets.find((x) => x.AssetCode === 'FLX-000001');
  assert(a && a.Status === 'Active' && Number(a.Cost) === 5000);
  const lk = env.call('t-osama', 'lookup', { code: 'FLX-000001' }).data;
  assert.strictEqual(lk.status, 'registered');
  const nf = env.call('t-osama', 'markLine', { lineId: 'NEW-002', status: 'Not found', note: 'Not at Salwa or kitchen' });
  assert(nf.ok);
  assert.strictEqual(nf.data.legacy.find((l) => l.LineId === 'NEW-002').MatchStatus, 'Not found');
});

test('counted asset with no line gets values from accounting', () => {
  const base = { Name: 'New grill', CategoryId: 'CAT-001', TypeId: typeId, LocationId: 'LOC-001', DepartmentId: 'DEP-001', Condition: 'New' };
  assert(env.call('t-osama', 'register', { code: 'FL-000003', asset: base }).ok);
  assert.strictEqual(env.call('t-osama', 'setFinance', { code: 'FL-000003', values: { activate: true } }).error.code, 'INVALID');
  assert.strictEqual(env.call('t-osama', 'setFinance', { code: 'FL-000003', values: { Cost: 100, OpeningAccumDepr: 150 } }).error.code, 'INVALID');
  const r = env.call('t-osama', 'setFinance', { code: 'FL-000003', values: { Cost: 250, OpeningAccumDepr: 0, LifeMonths: 60, RemainingMonths: 60, PurchaseDate: '2026-12-01', activate: true } });
  assert(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.assets.find((x) => x.AssetCode === 'FL-000003').Status, 'Active');
});

test('reconciliation by Xero account with differences', () => {
  env.call('t-osama', 'save', { table: 'Categories', record: { CategoryId: 'CAT-001', Name: 'Kitchen equipment', AssetKind: 'Tangible', UsefulLifeMonths: 60, ResidualPct: 0, AssetAccount: '710 Kitchen equipment', AccumDeprAccount: '711 Acc dep kitchen', Active: true } });
  env.call('t-osama', 'save', { table: 'XeroBalances', isNew: true, record: { Account: '710 Kitchen equipment', Balance: 1300 } });
  env.call('t-osama', 'save', { table: 'XeroBalances', isNew: true, record: { Account: '711 Acc dep kitchen', Balance: -600 } });
  const r = env.call('t-osama', 'recon');
  assert(r.ok, JSON.stringify(r));
  const cost = r.data.rows.find((x) => x.account === '710 Kitchen equipment');
  assert.deepStrictEqual([cost.app, cost.xero, cost.difference], [1250, 1300, -50]);
  const acc = r.data.rows.find((x) => x.account === '711 Acc dep kitchen');
  assert.deepStrictEqual([acc.app, acc.xero, acc.difference], [-600, -600, 0]);
  assert.strictEqual(r.data.notFound.lines, 1);
  assert.strictEqual(env.call('t-count', 'recon').error.code, 'FORBIDDEN');
});

test('closing the count stops the count team again', () => {
  env.call('t-osama', 'setCountWindow', { open: false });
  const base = { Name: 'Y', CategoryId: 'CAT-001', TypeId: typeId, LocationId: 'LOC-001', DepartmentId: 'DEP-001', Condition: 'New' };
  assert.strictEqual(env.call('t-count', 'register', { code: 'FL-000004', asset: base }).error.code, 'FORBIDDEN');
});

test('repairs checkbox filler rows and records without an ID (0.2.1)', () => {
  const e2 = makeEnv();
  e2.ctx.setup();
  e2.addToken('t-a', 'osama@foodlabs.com.kw');
  assert(e2.call('t-a', 'me').ok);
  // Recreate the live state: checkbox formatting filled 998 empty rows with FALSE,
  // and an edit of a blank row left a record without an ID.
  const b = e2.sheets.Brands.data;
  b.push(['BRD-001', "Philly's", true, '2026-11-18', 'osama@foodlabs.com.kw']);
  b.push(['', 'Boba', true, '2026-11-19', 'osama@foodlabs.com.kw']);
  for (let i = 0; i < 997; i++) b.push(['', '', false, '', '']);
  delete e2.props.DATA_FIX;
  Object.keys(e2.cache).forEach((k) => delete e2.cache[k]);
  const boot = e2.call('t-a', 'bootstrap');
  assert(boot.ok, JSON.stringify(boot));
  assert.deepStrictEqual(boot.data.data.Brands.map((r) => [r.BrandId, r.Name]), [['BRD-001', "Philly's"], ['BRD-002', 'Boba']]);
  assert.strictEqual(e2.sheets.Brands.getLastRow(), 3);
  // A new brand goes straight under the data with the next ID.
  const add = e2.call('t-a', 'save', { table: 'Brands', isNew: true, record: { Name: 'Smashy', Active: true } });
  assert.strictEqual(add.data.record.BrandId, 'BRD-003');
  assert.strictEqual(b[3][1], 'Smashy');
  // Editing a record with no ID is refused instead of overwriting another row.
  const bad = e2.call('t-a', 'save', { table: 'Brands', isNew: false, record: { BrandId: '', Name: 'X', Active: true } });
  assert.strictEqual(bad.error.code, 'INVALID');
  assert.strictEqual(e2.call('t-a', 'list', { table: 'Brands' }).data.rows.length, 3);
  assert(e2.sheets.AuditLog.data.some((r) => r[5] === 'repair' || r.indexOf('repair') !== -1));
});

test('cost centres: same place name for two brands, and where depreciation goes', () => {
  const e3 = makeEnv();
  e3.ctx.setup();
  e3.addToken('t-a', 'osama@foodlabs.com.kw');
  const call = (a, p) => e3.call('t-a', a, p);
  const cc = call('list', { table: 'CostCenters' }).data.rows;
  assert.strictEqual(cc.length, 14);
  const id = (n) => cc.find((c) => c.Name === n).CostCenterId;
  call('save', { table: 'Brands', isNew: true, record: { Name: "Philly's" } });
  call('save', { table: 'Brands', isNew: true, record: { Name: "Smashy's" } });
  const py = call('save', { table: 'Locations', isNew: true, record: { Name: 'Yarmouk', Type: 'Branch', Brand: 'BRD-001', CostCenterId: id("Philly's - Yarmouk") } });
  const sy = call('save', { table: 'Locations', isNew: true, record: { Name: 'Yarmouk', Type: 'Branch', Brand: 'BRD-002', CostCenterId: id("Smashy's - Yarmouk") } });
  assert(py.ok && sy.ok, JSON.stringify(sy));
  const ck = call('save', { table: 'Locations', isNew: true, record: { Name: 'Central kitchen', Type: 'Central kitchen' } }).data.record;
  const juice = call('save', { table: 'Departments', isNew: true, record: { Name: 'Juice production', CostAllocation: 'Selected cost centres', CostCenters: [id('Juiced - b2b - CK')] } }).data.record;
  const cold = call('save', { table: 'Departments', isNew: true, record: { Name: 'Cold rooms', CostAllocation: 'Whole company', CostCenters: [id('Bakery - CK')] } }).data.record;
  assert.strictEqual(cold.CostCenters, '', 'whole company drops a stray list');
  assert.strictEqual(call('save', { table: 'Departments', isNew: true, record: { Name: 'Bakery', CostAllocation: 'Selected cost centres' } }).error.code, 'INVALID');
  const boot = call('bootstrap').data;
  assert.deepStrictEqual(boot.lists.Locations.map((l) => l.name), ["Philly's - Yarmouk", "Smashy's - Yarmouk", 'Central kitchen']);
  const t = { Locations: e3.ctx.readTable_('Locations'), Departments: e3.ctx.readTable_('Departments') };
  const go = (a) => JSON.parse(JSON.stringify(e3.ctx.costCentersFor_(a, t)));
  assert.deepStrictEqual(go({ LocationId: py.data.record.LocationId, DepartmentId: cold.DepartmentId }), { source: 'Location', whole: false, ids: [id("Philly's - Yarmouk")] });
  assert.deepStrictEqual(go({ LocationId: ck.LocationId, DepartmentId: juice.DepartmentId }), { source: 'Department', whole: false, ids: [id('Juiced - b2b - CK')] });
  assert.deepStrictEqual(go({ LocationId: ck.LocationId, DepartmentId: cold.DepartmentId }), { source: 'Department', whole: true, ids: [] });
  assert.deepStrictEqual(go({ LocationId: ck.LocationId, DepartmentId: cold.DepartmentId, CostCenters: id('Bakery - CK') }), { source: 'Asset', whole: false, ids: [id('Bakery - CK')] });
});

test('migration adds the cost centre sheet to an existing data sheet', () => {
  const e4 = makeEnv();
  e4.ctx.setup();
  delete e4.sheets.CostCenters;
  e4.props.DATA_FIX = '0.2.1';
  const dep = e4.sheets.Departments.data;
  dep.length = 0; // a 0.2.1 sheet: no cost centre columns yet
  dep.push(['DepartmentId', 'Name', 'Active', 'UpdatedAt', 'UpdatedBy'], ['DEP-001', 'Accounting', true, '', '']);
  Object.keys(e4.cache).forEach((k) => delete e4.cache[k]);
  e4.addToken('t-a', 'osama@foodlabs.com.kw');
  const boot = e4.call('t-a', 'bootstrap');
  assert(boot.ok, JSON.stringify(boot));
  assert.strictEqual(boot.data.lists.CostCenters.length, 14);
  assert.strictEqual(boot.data.data.Departments[0].CostAllocation, 'Whole company');
  assert.strictEqual(e4.props.DATA_FIX, '0.5.3');
});

test('keepWarm fills the table cache and installWarmTrigger replaces an old trigger', () => {
  const e5 = makeEnv();
  e5.ctx.setup();
  Object.keys(e5.cache).forEach((k) => delete e5.cache[k]);
  e5.ctx.keepWarm();
  assert(Object.keys(e5.cache).some((k) => k.startsWith('tbl_Assets')), 'tables are cached');
  const made = [];
  let deleted = 0;
  e5.ctx.ScriptApp = {
    getProjectTriggers: () => [{ getHandlerFunction: () => 'keepWarm' }, { getHandlerFunction: () => 'other' }],
    deleteTrigger: () => { deleted++; },
    newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (m) => ({ create: () => made.push([fn, m]) }) }) })
  };
  e5.ctx.installWarmTrigger();
  assert.strictEqual(deleted, 1, 'only the old warm-up trigger is removed');
  assert.deepStrictEqual(made, [['keepWarm', 5]]);
});

test('kill switch: wrong key refused and locked, right key + phrase wipes everything for good', () => {
  const e6 = makeEnv();
  e6.ctx.setup();
  e6.addToken('t-osama', 'osama@foodlabs.com.kw');
  assert(e6.call('t-osama', 'me').ok, 'works before');
  assert.strictEqual(e6.call('x', 'kill', { key: 'abc', phrase: 'DESTROY EVERYTHING' }).error.code, 'FORBIDDEN', 'refused when no key was ever made');
  e6.ctx.photoFolder_(); // a photo folder exists once the first photo is saved
  e6.ctx.createKillKey();
  const key = e6.ctx.__log[0].split(': ')[1];
  assert(key && key.length >= 90, 'long key');
  assert(!JSON.stringify(e6.props).includes(key), 'the key itself is not stored');
  assert.strictEqual(e6.call('x', 'kill', { key: 'nope', phrase: 'DESTROY EVERYTHING' }).error.code, 'FORBIDDEN');
  assert.strictEqual(e6.call('x', 'kill', { key, phrase: 'destroy' }).error.code, 'INVALID', 'phrase required');
  assert(e6.call('t-osama', 'me').ok, 'a wrong phrase destroys nothing');
  for (let i = 0; i < 4; i++) e6.call('x', 'kill', { key: 'bad' + i, phrase: 'DESTROY EVERYTHING' });
  assert.strictEqual(e6.call('x', 'kill', { key, phrase: 'DESTROY EVERYTHING' }).error.code, 'FORBIDDEN', 'five wrong tries lock it for an hour');
  assert(e6.call('t-osama', 'me').ok, 'still nothing destroyed');
  e6.props.KILL_LOCK_UNTIL = '0';
  const done = e6.call('x', 'kill', { key, phrase: 'DESTROY EVERYTHING' });
  assert(done.ok && done.data.destroyed, JSON.stringify(done));
  assert.strictEqual(Object.keys(e6.sheets).length, 1, 'one empty sheet left');
  Object.values(e6.sheets).forEach((sh) => assert.strictEqual(sh.data.length, 0, 'sheet is empty'));
  assert.strictEqual(e6.ctx.DriveApp.getFolderById('f').trashed, true, 'photo folder trashed');
  assert.strictEqual(e6.ctx.DriveApp.getFileById('mock-sheet-id').trashed, true, 'spreadsheet trashed');
  assert.deepStrictEqual(Object.keys(e6.props), ['DESTROYED'], 'every secret and setting is gone');
  assert.strictEqual(e6.call('t-osama', 'me').error.code, 'GONE', 'the app refuses everything now');
  assert.strictEqual(e6.call('x', 'kill', { key, phrase: 'DESTROY EVERYTHING' }).error.code, 'GONE');
});

test('kill switch: with the Drive API service it deletes for good, no Trash', () => {
  const e7 = makeEnv();
  e7.ctx.setup();
  e7.ctx.photoFolder_();
  const removed = [];
  e7.ctx.Drive = { Files: { remove: (id) => removed.push(id) } };
  e7.ctx.createKillKey();
  const key = e7.ctx.__log[0].split(': ')[1];
  assert(e7.call('x', 'kill', { key, phrase: 'DESTROY EVERYTHING' }).ok);
  assert(removed.includes('mock-sheet-id') && removed.includes('folder-1'), JSON.stringify(removed));
  assert.strictEqual(e7.ctx.DriveApp.getFileById('mock-sheet-id').trashed, false, 'not merely trashed');
});

test('old asset without a label: recorded now, matched to its old-register line later', () => {
  const img = 'data:image/jpeg;base64,' + Buffer.from('fakejpeg').toString('base64');
  const a = { Pending: true, Name: 'Old mixer', CategoryId: 'CAT-001', TypeId: typeId, LocationId: 'LOC-002', DepartmentId: 'DEP-001' };
  assert.strictEqual(env.call('t-count', 'createNoLabel', { asset: a, photos: [img] }).error.code, 'FORBIDDEN');
  assert.strictEqual(env.call('t-osama', 'createNoLabel', { asset: a, photos: [] }).error.code, 'INVALID', 'a photo is required');
  const r = env.call('t-osama', 'createNoLabel', { asset: a, photos: [img] });
  assert(r.ok, JSON.stringify(r));
  assert(/^FLX-\d{6}$/.test(r.data.code), r.data.code);
  const rec = r.data.snapshot.assets.find((x) => x.AssetCode === r.data.code);
  assert.strictEqual(rec.Status, 'Under review', 'waits in Matching');
  assert.strictEqual(rec.Cost, '', 'no money yet');
  const m = env.call('t-osama', 'match', { lineId: 'NEW-002', allocations: [{ code: r.data.code, cost: 300, accum: 100 }] });
  assert(m.ok, JSON.stringify(m));
  const done = m.data.assets.find((x) => x.AssetCode === r.data.code);
  assert.strictEqual(done.Status, 'Active');
  assert.strictEqual(Number(done.Cost), 300);
  assert.strictEqual(done.PurchaseDate, '2024-05-01');
  assert.strictEqual(env.call('t-osama', 'lookup', { code: r.data.code }).data.asset.Photos.length, 1);
});

test('edit asset: accounting corrects details, others cannot, everything is logged', () => {
  const t2 = env.call('t-osama', 'save', { table: 'Types', isNew: true, record: { Name: 'Fryer', CategoryId: 'CAT-001' } });
  assert(t2.ok, JSON.stringify(t2));
  const upd = env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: { Name: 'Rational combi', TypeId: t2.data.record.TypeId, Model: 'X1', Condition: 'Damaged' } });
  assert(upd.ok, JSON.stringify(upd));
  assert.strictEqual(upd.data.asset.Name, 'Rational combi');
  assert.strictEqual(upd.data.asset.Model, 'X1');
  assert.strictEqual(upd.data.asset.CategoryId, 'CAT-001', 'fields not sent stay as they were');
  assert.strictEqual(upd.data.asset.LocationId, 'LOC-002', 'place stays when not sent');
  const locs = env.sheets.Locations.data;
  const otherLoc = 'LOC-001';
  assert(otherLoc, 'a second location exists');
  const mv = env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: { LocationId: otherLoc } });
  assert(mv.ok, JSON.stringify(mv));
  assert.strictEqual(mv.data.asset.LocationId, otherLoc, 'location corrected');
  assert(env.sheets.AuditLog.data.some((r) => JSON.stringify(r).includes('LocationId') && JSON.stringify(r).includes(otherLoc)), 'location change is logged');
  assert.strictEqual(env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: { LocationId: '' } }).error.code, 'INVALID', 'location is required');
  assert.strictEqual(env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: { LocationId: 'LOC-999' } }).error.code, 'INVALID', 'unknown location refused');
  env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: { LocationId: 'LOC-002' } });
  assert.strictEqual(upd.data.context.canEditAsset, true);
  assert(JSON.stringify(env.sheets.AuditLog.data).includes('Rational combi'), 'the change is in the audit log');
  const img2 = 'data:image/jpeg;base64,' + Buffer.from('morejpeg').toString('base64');
  const before = env.call('t-osama', 'lookup', { code: 'FL-000001' }).data.asset.Photos.length;
  const more = env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: {}, photos: [img2, img2] });
  assert(more.ok, JSON.stringify(more));
  assert.strictEqual(more.data.asset.Photos.length, before + 2, 'photos are added, old ones stay');
  assert.strictEqual(env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: {}, photos: [img2, img2, img2, img2, img2] }).error.code, 'INVALID', 'six photos at most');
  assert.strictEqual(env.call('t-osama', 'lookup', { code: 'FL-000001' }).data.asset.Photos.length, before + 2, 'a refused add changes nothing');
  assert.strictEqual(env.call('t-osama', 'updateAsset', { code: 'FL-000001', asset: { Name: '' } }).error.code, 'INVALID', 'name is required');
  assert.strictEqual(env.call('t-osama', 'updateAsset', { code: 'FL-000555', asset: { Name: 'x' } }).error.code, 'NOT_FOUND');
  assert(env.call('t-count', 'updateAsset', { code: 'FL-000001', asset: { Name: 'Hacked' } }).error, 'count team cannot edit');
});

console.log(`\n${passed} tests passed`);
