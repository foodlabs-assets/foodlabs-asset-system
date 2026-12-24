"""Phase 6 end-to-end check: add an asset without a label."""
import base64, json, subprocess, sys, time, os, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_test_common import fake_token, GSI_STUB, QR_STUB, SCAN_STUB

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, '..', 'app')
SHOTS = os.path.join(HERE, 'shots')
os.makedirs(SHOTS, exist_ok=True)
PORT_B, PORT_S = '8798', '8799'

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
    call('osama', 'save', {'table': 'Types', 'isNew': True, 'record': {'Name': 'CCTV Camera', 'CategoryId': cat['CategoryId']}})
    # no legacy import on purpose: the form must work without the old register
    #call('osama', 'importLegacy', {'rows': [{'LineId': 'L-1', 'Name': 'Old fit-out', 'Cost': 1000, 'AccumDeprDec2026': 100, 'NbvDec2026': 900, 'PurchaseDate': '2024-01-01', 'LifeMonths': 60, 'RemainingMonths': 40}]})
    call('osama', 'save', {'table': 'Settings', 'isNew': False, 'record': {'Key': 'CutoverDate', 'Value': '2027-01-01'}})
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
        pg.wait_for_selector('button:has-text("Add without label")')
        pg.click('button:has-text("Add without label")')
        pg.wait_for_selector('.dialog')
        dlg = pg.locator('.dialog')
        dlg.locator('input[type=text]').first.fill('Kitchen camera 2')
        sels = dlg.locator('select')
        sels.nth(1).select_option(index=1)
        assert sels.nth(2).locator('option').count() >= 2, 'types follow the category'
        sels.nth(2).select_option(index=1)
        sels.nth(3).select_option(index=1); sels.nth(4).select_option(index=1)
        dlg.locator('input[type=date]').fill('2027-03-10')
        dlg.locator('input[type=number]').first.fill('600')
        pg.screenshot(path=f'{SHOTS}/p6-01-form.png', full_page=True)
        dlg.locator('button:has-text("Save")').click()
        pg.wait_for_selector('text=Recorded as FLX-000001')
        # an old asset: recorded now with a photo, waits in Matching
        import struct, zlib
        raw = b'\x00' + b'\xff\x00\x00' * 4
        def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 4, 4, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw * 4)) + chunk(b'IEND', b'')
        pg.click('button:has-text("Add without label")')
        pg.wait_for_selector('.dialog')
        dlg = pg.locator('.dialog')
        dlg.locator('select').first.select_option('old')
        assert not dlg.locator('input[type=date]').is_visible(), 'no money fields for an old asset'
        dlg.locator('input[type=text]').first.fill('Old camera')
        sels = dlg.locator('select')
        sels.nth(1).select_option(index=1); sels.nth(2).select_option(index=1)
        sels.nth(3).select_option(index=1); sels.nth(4).select_option(index=1)
        dlg.locator('button:has-text("Save")').click()
        dlg.locator('.error >> text=photo').wait_for()
        dlg.locator('input[type=file]').set_input_files(files=[{'name': 'o.png', 'mimeType': 'image/png', 'buffer': png}])
        dlg.locator('.thumb img').wait_for()
        dlg.locator('button:has-text("Save")').click()
        pg.wait_for_selector('text=Recorded as FLX-000002')
        pg.goto('http://localhost:%s/index.html#/scan' % PORT_S)
        pg.wait_for_selector('input[type=text], input[type=search]')
        browser.close()
    rows = call('osama', 'search', {'q': 'Kitchen camera'})
    assert 'FLX-000001' in json.dumps(rows)
    old = call('osama', 'lookup', {'code': 'FLX-000002'})['asset']
    assert old['Status'] == 'Under review' and old['Cost'] == '' and len(old['Photos']) == 1
    assert not errors, errors
    print('UI phase 6 passed')
finally:
    backend.terminate(); static.terminate()
