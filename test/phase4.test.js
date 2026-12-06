// Phase 4: depreciation, month close, disposals, Xero journal, reports.
const assert = require('assert');
const { makeEnv } = require('./mockenv');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

const env = makeEnv();
env.ctx.setup();
const tokens = { admin: 'osama@foodlabs.com.kw', acc: 'acc@foodlabs.com.kw', rima: 'rima@foodlabs.com.kw', mgt: 'mgt@foodlabs.com.kw' };
Object.keys(tokens).forEach((k) => env.addToken('t-' + k, tokens[k]));
const as = (who) => (action, payload) => env.call('t-' + who, action, payload);
const admin = as('admin'), acc = as('acc'), rima = as('rima'), mgt = as('mgt');
const ok = (r) => { assert(r.ok, JSON.stringify(r)); return r.data; };
env.ctx.today_ = () => '2027-03-20';

let L1, L2, DEP, TYP;
const CC = {}; // name -> id
test('set up: branch with its cost centre, central kitchen, accounts on the category, people', () => {
  ok(admin('me'));
  ok(admin('save', { table: 'Brands', isNew: true, record: { Name: "Philly's" } }));
  ok(admin('list', { table: 'CostCenters' })).rows.forEach((c) => { CC[c.Name] = c.CostCenterId; });
  L1 = ok(admin('save', { table: 'Locations', isNew: true, record: { Name: 'Salwa', Type: 'Branch', Brand: 'BRD-001', CostCenterId: CC["Philly's - Salwa"] } })).record.LocationId;
  L2 = ok(admin('save', { table: 'Locations', isNew: true, record: { Name: 'Head Office', Type: 'Office' } })).record.LocationId;
  DEP = ok(admin('save', { table: 'Departments', isNew: true, record: { Name: 'Accounting' } })).record.DepartmentId;
  [['acc', 'Accounting', []], ['rima', 'Manager', [L1]], ['mgt', 'Management', []]]
    .forEach(([k, role, locs]) => ok(admin('save', { table: 'Users', isNew: true, record: { Email: tokens[k], Name: k, Role: role, Locations: locs, Active: true } })));
  ok(admin('save', { table: 'Categories', isNew: false, record: { CategoryId: 'CAT-001', Name: ok(admin('list', { table: 'Categories' })).rows[0].Name, AssetKind: 'Tangible', AssetAccount: '1200', DeprExpenseAccount: '6100', AccumDeprAccount: '1250', Active: true } }));
  TYP = ok(admin('save', { table: 'Types', isNew: true, record: { Name: 'Oven', CategoryId: 'CAT-001' } })).record.TypeId;
  ok(admin('createLabelBatch', { quantity: 10 }));
  const mk = (code, loc, fin) => {
    ok(admin('register', { code, asset: { Name: 'Asset ' + code, CategoryId: 'CAT-001', TypeId: TYP, LocationId: loc, DepartmentId: DEP, Condition: 'Used' } }));
    ok(acc('setFinance', { code, values: Object.assign({ activate: true }, fin) }));
  };
  // A1: new in Jan 2027, branch. Starts Feb: (1201-1)/12 = 100 a month.
  mk('FL-000001', L1, { Cost: 1201, PurchaseDate: '2027-01-15', LifeMonths: 12 });
  // A2: old register: opening balance and 6 months left, head office (whole company).
  mk('FL-000002', L2, { Cost: 1000, PurchaseDate: '2025-06-01', LifeMonths: 36, OpeningAccumDepr: 400, RemainingMonths: 6 });
  // A3: old, no opening balance: worked out from the purchase date, head office.
  mk('FL-000003', L2, { Cost: 1201, PurchaseDate: '2026-07-10', LifeMonths: 24 });
});

test('schedules: new assets start the month after purchase; old ones at the cut-over', () => {
  const a = ok(acc('lookup', { code: 'FL-000001' })).asset;
  assert.deepStrictEqual([a.depr.start, a.depr.months, a.depr.monthly], ['2027-02', 12, 100]);
  const b = ok(acc('lookup', { code: 'FL-000002' })).asset;
  assert.deepStrictEqual([b.depr.start, b.depr.months, b.depr.monthly], ['2027-01', 6, 99.833]);
  const c = ok(acc('lookup', { code: 'FL-000003' })).asset;
  // Aug-Dec 2026 = 5 months of 50 already taken; 19 left.
  assert.deepStrictEqual([c.depr.start, c.depr.months, c.depr.monthly], ['2027-01', 19, 50]);
  assert(!('depr' in ok(rima('lookup', { code: 'FL-000001' })).asset), 'managers never see money');
});

test('January: the head-office assets need sales; nothing can be approved without them', () => {
  assert.strictEqual(rima('depreciation', {}).error.code, 'FORBIDDEN');
  assert.strictEqual(mgt('depreciation', {}).error.code, 'FORBIDDEN');
  const v = ok(acc('depreciation', {}));
  assert.strictEqual(v.period, '2027-01');
  assert.strictEqual(v.status, 'Draft');
  assert.strictEqual(v.total, 149.833);
  assert(v.blockers[0].indexOf('sales') !== -1);
  assert.strictEqual(v.canApprove, false);
  assert.strictEqual(acc('approveRun', { period: '2027-01' }).error.code, 'INVALID');
});

test('sales are typed in by hand; the shared depreciation is split by them, to the thousandth', () => {
  assert.strictEqual(acc('saveSales', { period: '2027-01', entries: [{ CostCenterId: 'CC-999', Sales: 1 }] }).error.code, 'INVALID');
  assert.strictEqual(acc('saveSales', { period: '2027-01', entries: [{ CostCenterId: CC['Boba - Salmiya'], Sales: -5 }] }).error.code, 'INVALID');
  const v = ok(acc('saveSales', { period: '2027-01', entries: [
    { CostCenterId: CC['Boba - Salmiya'], Sales: 3000 }, { CostCenterId: CC["Philly's - Salwa"], Sales: 1000 }, { CostCenterId: CC['Bakery - CK'], Sales: 1 }] }));
  assert.strictEqual(v.blockers.length, 0);
  assert.strictEqual(v.canApprove, true);
  const sum = v.alloc.reduce((s, r) => s + Math.round(r.Amount * 1000), 0);
  assert.strictEqual(sum, 149833, 'allocation adds up exactly');
  const by = Object.fromEntries(v.alloc.map((r) => [r.CostCenter, r.Amount]));
  assert.strictEqual(Object.keys(by).length, 3);
  assert(by['Boba - Salmiya'] > by["Philly's - Salwa"] && by["Philly's - Salwa"] > by['Bakery - CK']);
  assert.strictEqual(ok(acc('depreciation', { period: '2027-01' })).sales[CC['Boba - Salmiya']], 3000);
});

test('approving January locks it; months close in order; sales are frozen', () => {
  assert.strictEqual(acc('approveRun', { period: '2027-02' }).error.code, 'INVALID');
  const v = ok(acc('approveRun', { period: '2027-01' }));
  assert.strictEqual(v.status, 'Approved');
  assert.strictEqual(v.total, 149.833);
  assert.strictEqual(v.nextPeriod, '2027-02');
  assert.strictEqual(acc('approveRun', { period: '2027-01' }).error.code, 'INVALID');
  assert.strictEqual(acc('saveSales', { period: '2027-01', entries: [{ CostCenterId: CC['Bakery - CK'], Sales: 5 }] }).error.code, 'INVALID');
  assert.strictEqual(env.sheets.DeprRuns.data.length, 2);
  assert.strictEqual(env.sheets.DeprLines.data.length, 3);
});

test('February: the new asset starts; the branch asset goes straight to its own cost centre', () => {
  ok(acc('saveSales', { period: '2027-02', entries: [{ CostCenterId: CC['Boba - Salmiya'], Sales: 10 }, { CostCenterId: CC['Bakery - CK'], Sales: 10 }] }));
  const v = ok(acc('depreciation', { period: '2027-02' }));
  assert.strictEqual(v.total, 249.834);
  const salwa = v.alloc.find((r) => r.CostCenter === "Philly's - Salwa");
  assert.strictEqual(salwa.Amount, 100);
  assert.strictEqual(v.alloc.reduce((s, r) => s + Math.round(r.Amount * 1000), 0), 249834);
});

test('xero journal: one summed entry, debits per cost centre with tracking, credit per accumulated account, balanced', () => {
  const j = ok(acc('journal', { period: '2027-01' }));
  assert.strictEqual(j.balance, 0);
  assert.strictEqual(j.filename, 'Xero journal 2027-01.csv');
  const debits = j.lines.filter((l) => l.Amount > 0), credits = j.lines.filter((l) => l.Amount < 0);
  assert(debits.every((l) => l.AccountCode === '6100' && l.TrackingName1 === 'Cost Centre' && l.TrackingOption1));
  assert.strictEqual(credits.length, 1);
  assert.deepStrictEqual([credits[0].AccountCode, credits[0].Amount, credits[0].TrackingOption1], ['1250', -149.833, '']);
  assert.strictEqual(j.lines[0].Date, '2027-01-31');
  assert.strictEqual(acc('journal', { period: '2027-02' }).error.code, 'INVALID', 'only an approved month');
});

test('reopening is for the admin, newest month only', () => {
  assert.strictEqual(acc('reopenRun', { period: '2027-01' }).error.code, 'FORBIDDEN');
  ok(acc('approveRun', { period: '2027-02' }));
  assert.strictEqual(admin('reopenRun', { period: '2027-01' }).error.code, 'INVALID');
  const v = ok(admin('reopenRun', { period: '2027-02' }));
  assert.strictEqual(v.status, 'Draft');
  assert.strictEqual(v.canReopen, false);
  assert.strictEqual(ok(admin('depreciation', { period: '2027-01' })).canReopen, true);
  assert.strictEqual(env.sheets.DeprLines.data.filter((r) => r[0] === '2027-02').length, 0);
  ok(acc('approveRun', { period: '2027-02' }));
});

test('remaining life: only an admin; it applies from the first month not approved', () => {
  assert.strictEqual(acc('lifeChange', { code: 'FL-000001', remaining: 20, reason: 'Used more' }).error.code, 'FORBIDDEN');
  assert.strictEqual(admin('lifeChange', { code: 'FL-000001', remaining: 20, reason: '' }).error.code, 'INVALID');
  assert.strictEqual(admin('lifeChange', { code: 'FL-000001', remaining: 0, reason: 'x y z' }).error.code, 'INVALID');
  const r = ok(admin('lifeChange', { code: 'FL-000001', remaining: 20, reason: 'Serviced, lasts longer' }));
  assert.strictEqual(r.effective, '2027-03');
  // After Feb (100 taken): (1201 - 1 - 100) / 20 = 55 a month from March.
  assert.deepStrictEqual([r.asset.depr.start, r.asset.depr.months, r.asset.depr.monthly], ['2027-03', 20, 55]);
  const feb = ok(acc('depreciation', { period: '2027-02' }));
  assert.strictEqual(feb.lines.find((l) => l.AssetCode === 'FL-000001').Amount, 100, 'closed months do not change');
  const mar = ok(acc('depreciation', { period: '2027-03' }));
  assert.strictEqual(mar.lines.find((l) => l.AssetCode === 'FL-000001').Amount, 55);
});

let DSP;
test('disposal: a manager asks, accounting decides; stops depreciation from the next month', () => {
  assert.strictEqual(rima('requestDisposal', { code: 'FL-000002', reason: 'Sold' }).error.code, 'FORBIDDEN', 'not her location');
  assert.strictEqual(rima('requestDisposal', { code: 'FL-000001', reason: 'Because' }).error.code, 'INVALID');
  const d = ok(rima('requestDisposal', { code: 'FL-000001', reason: 'Damaged', notes: 'Fell' })).disposal;
  DSP = d.DisposalId;
  assert(!('Nbv' in d), 'managers never see money');
  assert.strictEqual(rima('requestDisposal', { code: 'FL-000001', reason: 'Damaged' }).error.code, 'INVALID', 'one open request');
  assert.strictEqual(ok(acc('depreciation', {})).period, '2027-03');
  assert.strictEqual(rima('decideDisposal', { id: DSP, decision: 'Approve', values: { date: '2027-03-10' } }).error.code, 'FORBIDDEN');
  assert.strictEqual(acc('decideDisposal', { id: DSP, decision: 'Approve', values: { date: '2027-01-10' } }).error.code, 'INVALID', 'before the last approved month');
  assert.strictEqual(acc('decideDisposal', { id: DSP, decision: 'Approve', values: { date: '2027-04-10' } }).error.code, 'INVALID', 'future');
  assert.strictEqual(acc('decideDisposal', { id: DSP, decision: 'Approve', values: { date: '2027-03-10', proceeds: 50 } }).error.code, 'INVALID', 'proceeds only when sold');
  const w = ok(admin('bootstrap')).work;
  assert.strictEqual(w.disposals.length, 1);
  const done = ok(acc('decideDisposal', { id: DSP, decision: 'Approve', values: { date: '2027-03-10' } })).disposal;
  // March is included: Feb 100 + Mar 55 = 155 accumulated, book value 1046.
  assert.deepStrictEqual([done.AccumDepr, done.Nbv, done.GainLoss, done.Status], [155, 1046, -1046, 'Done']);
  assert.strictEqual(ok(acc('lookup', { code: 'FL-000001' })).asset.Status, 'Disposed');
  const apr = ok(acc('depreciation', { period: '2027-03' }));
  assert(apr.lines.some((l) => l.AssetCode === 'FL-000001'), 'depreciated in the month it left');
  ok(acc('saveSales', { period: '2027-03', entries: [{ CostCenterId: CC['Boba - Salmiya'], Sales: 1 }] }));
  ok(acc('approveRun', { period: '2027-03' }));
  ok(acc('saveSales', { period: '2027-04', entries: [{ CostCenterId: CC['Boba - Salmiya'], Sales: 1 }] }));
  assert(!ok(acc('depreciation', { period: '2027-04' })).lines.some((l) => l.AssetCode === 'FL-000001'), 'not after');
});

test('disposal by accounting directly, with proceeds; the gain goes in the journal once accounts are set', () => {
  const r = ok(acc('disposeNow', { code: 'FL-000003', reason: 'Sold', values: { date: '2027-03-15', proceeds: 900, note: 'Sold to Ahmad' } })).disposal;
  // Jan, Feb, Mar: 3 x 50 on top of 250 opening = 400; book value 801.
  assert.deepStrictEqual([r.AccumDepr, r.Nbv, r.Proceeds, r.GainLoss], [400, 801, 900, 99]);
  assert.strictEqual(acc('journal', { period: '2027-03' }).error.code, 'INVALID', 'needs the gain and proceeds accounts');
  ok(admin('save', { table: 'Settings', isNew: false, record: { Key: 'DisposalGainLossAccount', Value: '9100' } }));
  ok(admin('save', { table: 'Settings', isNew: false, record: { Key: 'DisposalProceedsAccount', Value: '1300' } }));
  const j = ok(acc('journal', { period: '2027-03' }));
  assert.strictEqual(j.balance, 0);
  const gain = j.lines.find((l) => l.AccountCode === '9100' && /FL-000003/.test(l.Description));
  assert.strictEqual(gain.Amount, -99);
  const loss = j.lines.find((l) => l.AccountCode === '9100' && /FL-000001/.test(l.Description));
  assert.strictEqual(loss.Amount, 1046);
  const list = ok(acc('disposals')).disposals;
  assert.strictEqual(list.length, 2);
  assert.strictEqual(ok(rima('disposals')).disposals.length, 1);
  assert(!('Nbv' in ok(rima('disposals')).disposals[0]));
});

test('rejecting a disposal needs a reason and leaves the asset alone', () => {
  ok(admin('register', { code: 'FL-000004', asset: { Name: 'Fridge', CategoryId: 'CAT-001', TypeId: TYP, LocationId: L1, DepartmentId: DEP, Condition: 'Used' } }));
  ok(acc('setFinance', { code: 'FL-000004', values: { Cost: 300, PurchaseDate: '2027-01-02', LifeMonths: 24, activate: true } }));
  const d = ok(rima('requestDisposal', { code: 'FL-000004', reason: 'Lost' })).disposal;
  assert.strictEqual(acc('decideDisposal', { id: d.DisposalId, decision: 'Reject', values: {} }).error.code, 'INVALID');
  ok(acc('decideDisposal', { id: d.DisposalId, decision: 'Reject', values: { note: 'Still in the kitchen' } }));
  assert.strictEqual(ok(acc('lookup', { code: 'FL-000004' })).asset.Status, 'Active');
  assert.strictEqual(acc('decideDisposal', { id: d.DisposalId, decision: 'Approve', values: { date: '2027-03-10' } }).error.code, 'INVALID', 'already decided');
});

test('reports: asset register at a month, fully depreciated flag, opening check against the purchase date', () => {
  const r = ok(acc('registerReport', { period: '2027-03' }));
  const a2 = r.rows.find((x) => x.AssetCode === 'FL-000002');
  assert.deepStrictEqual([a2.Cost, a2.AccumDepr, a2.Nbv], [1000, 699.5, 300.5]);
  assert.strictEqual(r.rows.find((x) => x.AssetCode === 'FL-000001').Status, 'Disposed');
  assert.strictEqual(r.totals.cost, r.rows.reduce((s, x) => s + x.Cost, 0));
  const pre = ok(acc('registerReport', {}));
  assert.strictEqual(pre.period, '2027-03', 'defaults to the last approved month');
  const chk = ok(acc('openingCheck'));
  const row2 = chk.rows.find((x) => x.AssetCode === 'FL-000002');
  // 2025-06 purchase, 36 months: 18 months taken to Dec 2026 = 18/36 of 999 = 499.5 against 400 booked.
  assert.deepStrictEqual([row2.Booked, row2.Recalculated, row2.Flag], [400, 499.5, true]);
  assert.strictEqual(chk.rows.find((x) => x.AssetCode === 'FL-000003').Flag, false);
  assert.strictEqual(rima('registerReport', {}).error.code, 'FORBIDDEN');
});
function round(n) { return Math.round(n * 1000) / 1000; }

test('a fully depreciated asset stays on the register at the salvage value and stops costing', () => {
  // FL-000002 has 6 months from Jan: Jan-Jun. After June: accumulated = 999, book value 1.
  for (const m of ['2027-04', '2027-05', '2027-06']) {
    ok(acc('saveSales', { period: m, entries: [{ CostCenterId: CC['Boba - Salmiya'], Sales: 1 }] }));
    ok(acc('approveRun', { period: m }));
  }
  const r = ok(acc('registerReport', { period: '2027-06' }));
  const a2 = r.rows.find((x) => x.AssetCode === 'FL-000002');
  assert.deepStrictEqual([a2.AccumDepr, a2.Nbv, a2.FullyDepreciated], [999, 1, true]);
  ok(acc('saveSales', { period: '2027-07', entries: [{ CostCenterId: CC['Boba - Salmiya'], Sales: 1 }] }));
  assert(!ok(acc('depreciation', { period: '2027-07' })).lines.some((l) => l.AssetCode === 'FL-000002'));
});

test('missing data is listed, not guessed', () => {
  ok(admin('register', { code: 'FL-000005', asset: { Name: 'No life', CategoryId: 'CAT-001', TypeId: TYP, LocationId: L1, DepartmentId: DEP, Condition: 'Used' } }));
  ok(acc('setFinance', { code: 'FL-000005', values: { Cost: 100, PurchaseDate: '2027-01-02', activate: true } }));
  const v = ok(acc('depreciation', { period: '2027-07' }));
  assert(v.issues.some((i) => i.code === 'FL-000005' && /useful life/.test(i.issue)));
});

console.log('\n' + passed + ' tests passed');
