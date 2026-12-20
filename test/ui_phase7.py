"""Phase 6 end-to-end check: suggested matches."""
import base64, json, subprocess, sys, time, os, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_test_common import fake_token, GSI_STUB, QR_STUB, SCAN_STUB

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, '..', 'app')
SHOTS = os.path.join(HERE, 'shots')
os.makedirs(SHOTS, exist_ok=True)
PORT_B, PORT_S = '8800', '8801'

backend = subprocess.Popen(['node', os.path.join(HERE, 'mock-server.js')], env=dict(os.environ, PORT=PORT_B))
static = subprocess.Popen([sys.executable, '-m', 'http.server', PORT_S], cwd=APP, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.2)

PEOPLE = {'osama': ('osama@foodlabs.com.kw', 'Osama Osman'), 'rima': ('rima@foodlabs.com.kw', 'Rima Branch'),
          'sam': ('sam@foodlabs.com.kw', 'Sam Kitchen'), 'ali': ('ali@foodlabs.com.kw', 'Ali Tech'), 'acc': ('acc@foodlabs.com.kw', 'Asma Accounts')}
TOK = {k: fake_token(*v) for k, v in PEOPLE.items()}

def call(who, action, payload=None):
    req = urllib.request.Request('http://localhost:%s/exec' % PORT_B, data=json.dumps({'token': TOK[who], 'action': action, 'payload': payload or {}}).encode(), method='POST')
    out = json.loads(urllib.request.urlopen(req).read())
    assert out['ok'], (action, out)
    return out['data']

errors = []
try:
    call('osama', 'me')
    call('osama', 'save', {'table': 'Settings', 'isNew': False, 'record': {'Key': 'CutoverDate', 'Value': '2026-01-01'}})
    call('osama', 'save', {'table': 'Brands', 'isNew': True, 'record': {'Name': "Philly's"}})
    ccs = {c['Name']: c['CostCenterId'] for c in call('osama', 'list', {'table': 'CostCenters'})['rows']}
    L1 = call('osama', 'save', {'table': 'Locations', 'isNew': True, 'record': {'Name': 'Salwa', 'Type': 'Branch', 'Brand': 'BRD-001', 'CostCenterId': ccs["Philly's - Salwa"]}})['record']['LocationId']
    L2 = call('osama', 'save', {'table': 'Locations', 'isNew': True, 'record': {'Name': 'Head Office', 'Type': 'Office'}})['record']['LocationId']
    call('osama', 'save', {'table': 'Departments', 'isNew': True, 'record': {'Name': 'Accounting'}})
    for k, role, locs in [('rima', 'Manager', [L1]), ('sam', 'Manager', [L2]), ('ali', 'Technician', []), ('acc', 'Accounting', [])]:
        call('osama', 'save', {'table': 'Users', 'isNew': True, 'record': {'Email': PEOPLE[k][0], 'Name': PEOPLE[k][1], 'Role': role, 'Locations': locs, 'Active': True}})
    cat = call('osama', 'list', {'table': 'Categories'})['rows'][0]
    call('osama', 'save', {'table': 'Categories', 'isNew': False, 'record': dict(cat, UsefulLifeMonths=60, AssetAccount='1200', DeprExpenseAccount='6100', AccumDeprAccount='1250')})
    typ = call('osama', 'save', {'table': 'Types', 'isNew': True, 'record': {'Name': 'Fryer', 'CategoryId': cat['CategoryId']}})['record']['TypeId']
    call('osama', 'createLabelBatch', {'quantity': 10})
    for code, loc, name in [('FL-000001', L1, 'Fryer double'), ('FL-000002', L2, 'Fryer single'), ('FL-000003', L1, 'Mixer')]:
        call('osama', 'register', {'code': code, 'asset': {'Name': name, 'CategoryId': cat['CategoryId'], 'TypeId': typ, 'LocationId': loc, 'DepartmentId': 'DEP-001', 'Condition': 'Used'}})
    rows = [{'LineId': 'OLD-1', 'Source': 'Old register', 'Name': 'DOUBLE FRYER - SALWA', 'Cost': 800, 'LifeMonths': 60, 'AccumDeprDec2026': 300, 'NbvDec2026': 500, 'RemainingMonths': 30, 'PurchaseDate': '2024-01-10', 'LocationSuggested': "Philly's Salwa", 'LocationRaw': 'Salwa'},
            {'LineId': 'OLD-2', 'Source': 'Old register', 'Name': 'Sofa', 'Cost': 100, 'LifeMonths': 60, 'AccumDeprDec2026': 30, 'NbvDec2026': 70, 'RemainingMonths': 30, 'PurchaseDate': '2024-01-10', 'LocationSuggested': 'Head office', 'LocationRaw': 'HOF'}]
    call('osama', 'importLegacy', {'rows': rows})
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
        ctx.add_init_script('window.__TOKEN = %s;' % json.dumps(TOK['osama']))
        ctx.route('**/gsi/client', lambda r: r.fulfill(status=200, content_type='text/javascript', body=GSI_STUB))
        ctx.route('**/config.js*', lambda r: r.fulfill(status=200, content_type='text/javascript',
            body="window.FAS_CONFIG={clientId:'x',backendUrl:'http://localhost:%s/exec'};" % PORT_B))
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        pg.goto('http://localhost:%s/index.html#/matching' % PORT_S)
        pg.click('#fake-google')
        pg.wait_for_selector('button.pick.line')
        pg.locator('button.pick.line:has-text("DOUBLE FRYER")').click()
        pg.wait_for_selector('h4:has-text("Suggested counted assets")')
        first = pg.locator('h4:has-text("Suggested counted assets") ~ .row-between').first.inner_text()
        assert 'FL-000001' in first and 'same place' in first, first
        pg.screenshot(path=f'{SHOTS}/p7-01-suggest.png', full_page=True)
        pg.locator('h4:has-text("Suggested counted assets") ~ .row-between').first.locator('button:has-text("Tick")').click()
        pg.wait_for_selector('h4:has-text("Link 1 counted asset")')
        pg.locator('button.pick.line:has-text("Sofa")').click()
        pg.wait_for_selector('h3:has-text("Sofa")')
        assert pg.locator('h4:has-text("Suggested counted assets")').count() == 0, 'no suggestion for an unrelated line'
        browser.close()
    assert not errors, errors
    print('UI phase 7 passed')
finally:
    backend.terminate(); static.terminate()
