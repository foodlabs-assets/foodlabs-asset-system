"""Phase 5 end-to-end check: dashboard Overview."""
import base64, json, subprocess, sys, time, os, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_test_common import fake_token, GSI_STUB, QR_STUB, SCAN_STUB

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, '..', 'app')
SHOTS = os.path.join(HERE, 'shots')
os.makedirs(SHOTS, exist_ok=True)
PORT_B, PORT_S = '8796', '8797'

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
    call('osama', 'save', {'table': 'Categories', 'isNew': False, 'record': dict(cat, AssetAccount='1200', DeprExpenseAccount='6100', AccumDeprAccount='1250')})
    typ = call('osama', 'save', {'table': 'Types', 'isNew': True, 'record': {'Name': 'Oven', 'CategoryId': cat['CategoryId']}})['record']['TypeId']
    call('osama', 'createLabelBatch', {'quantity': 10})
    for code, loc in [('FL-000001', L1), ('FL-000002', L2)]:
        call('osama', 'register', {'code': code, 'asset': {'Name': 'Combi oven ' + code[-1], 'CategoryId': cat['CategoryId'], 'TypeId': typ, 'LocationId': loc, 'DepartmentId': 'DEP-001', 'Condition': 'Used'}})
        call('acc', 'setFinance', {'code': code, 'values': {'Cost': 1201, 'PurchaseDate': '2025-06-10', 'LifeMonths': 12, 'activate': True}})

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

        def page_for(who, viewport, url):
            ctx = browser.new_context(viewport=viewport)
            ctx.add_init_script('window.__TOKEN = %s;' % json.dumps(TOK[who]))
            ctx.route('**/gsi/client', lambda r: r.fulfill(status=200, content_type='text/javascript', body=GSI_STUB))
            ctx.route('**/config.js*', lambda r: r.fulfill(status=200, content_type='text/javascript',
                body="window.FAS_CONFIG={clientId:'x',backendUrl:'http://localhost:%s/exec'};" % PORT_B))
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            pg.goto('http://localhost:%s/%s' % (PORT_S, url))
            return pg

        d = page_for('osama', {'width': 1280, 'height': 900}, 'dashboard.html')
        d.click('#fake-google')
        d.wait_for_selector('.kpi')
        assert d.locator('.barrow').count() == 2
        d.screenshot(path=f'{SHOTS}/p5-01-overview.png', full_page=True)
        for by in ['category', 'brand', 'department']:
            d.click('.seg button[data-by=%s]' % by)
            d.wait_for_selector('.seg button.on[data-by=%s]' % by)
        d.select_option('select[aria-label=Location]', index=1)
        d.wait_for_selector('.kpi')
        with d.expect_download() as dl:
            d.click('.tablebox button:has-text("Export")')
        assert open(dl.value.path(), encoding='utf-8-sig').read().startswith('Name,Assets,Cost,Net book value')
        shots = {'depreciation': 'Depreciation', 'locations': 'Locations', 'maintenance': 'Maintenance', 'count': 'Stock count', 'transfers': 'Transfers', 'quality': 'Data quality'}
        for i, (route, title) in enumerate(shots.items()):
            d.click('nav >> text="%s"' % title)
            d.wait_for_selector('h2:has-text("%s")' % title)
            d.wait_for_selector('.kpi, .qbox, .filters')
            d.screenshot(path=f'{SHOTS}/p5-0{i+2}-{route}.png', full_page=True)
        d.click('nav >> text=Locations')
        d.wait_for_selector('h2:has-text("Locations")')
        d.select_option('select[aria-label=Location]', index=1)
        d.wait_for_selector('.dt')
        assert d.locator('.dt tbody tr').count() >= 1
        # open the full file of an asset from the table, then go back
        d.click('.dt a.assetlink >> nth=0')
        d.wait_for_selector('.filehead h2')
        d.wait_for_selector('.factgrid')
        d.wait_for_selector('.photoslot img', state='attached')
        assert d.locator('.photoslot img').count() >= 1, 'asset photo shows on the file'
        d.locator('.photoslot img').first.dispatch_event('click')  # the mock photo is not a real image, so it has no size
        d.wait_for_selector('.lightbox img', state='attached')
        d.click('.lightbox')
        assert d.locator('.lightbox').count() == 0
        assert d.locator('text=Value and depreciation').count() == 1
        assert d.locator('text=Maintenance (').count() == 1
        assert d.locator('text=Every change').count() == 1
        d.screenshot(path=f'{SHOTS}/p5-10-asset-file.png', full_page=True)
        with d.expect_download() as dl2:
            d.click('.filehead button:has-text("Export")')
        assert 'asset-file-' in dl2.value.suggested_filename
        d.click('.filehead button:has-text("Back")')
        d.wait_for_selector('h2:has-text("Locations")')

        # every number opens the list behind it
        d.click('nav >> text=Overview')
        d.wait_for_selector('.kpi.click')
        d.click('.kpi.click >> nth=0')
        d.wait_for_selector('.filehead h2:has-text("Assets in use")')
        assert d.locator('.dt tbody tr').count() >= 1
        assert d.locator('a.assetlink').count() >= 1
        d.screenshot(path=f'{SHOTS}/p5-11-drill-list.png', full_page=True)
        d.click('.filehead button:has-text("Back")')
        d.wait_for_selector('.barrow.click')
        d.click('.barrow.click >> nth=0')
        d.wait_for_selector('.filehead h2:has-text("Assets in use:")')
        d.click('.filehead button:has-text("Back")')
        d.click('.seg button[data-by="type"]')
        d.wait_for_selector('.seg button.on[data-by="type"]')
        d.wait_for_selector('.barrow.click')
        d.click('.barrow.click >> nth=0')
        d.wait_for_selector('.filehead h2:has-text("Assets in use:")')
        d.click('.filehead button:has-text("Back")')
        d.click('nav >> text=Depreciation')
        d.wait_for_selector('.kpi.click')
        d.click('.kpi.click >> nth=4')
        d.wait_for_selector('.filehead h2:has-text("Closing balance")')
        d.click('.filehead button:has-text("Back")')
        d.click('nav >> text=Maintenance')
        d.wait_for_selector('.kpi.click')
        d.click('.kpi.click >> nth=0')
        d.wait_for_selector('.filehead h2:has-text("Open requests")')
        d.click('.filehead button:has-text("Back")')
        d.click('nav >> text="Stock count"')
        d.wait_for_selector('.kpi.click')
        d.click('.kpi.click >> nth=2')
        d.wait_for_selector('.filehead h2:has-text("Missing now")')

        m = page_for('osama', {'width': 390, 'height': 844}, 'dashboard.html')
        m.click('#fake-google')
        m.wait_for_selector('.kpi')
        m.screenshot(path=f'{SHOTS}/p5-09-phone.png', full_page=True)

        r = page_for('rima', {'width': 1280, 'height': 900}, 'dashboard.html')
        r.click('#fake-google')
        r.wait_for_selector('text=do not have access')

        a = page_for('osama', {'width': 1280, 'height': 900}, 'index.html')
        a.click('#fake-google')
        a.wait_for_selector('nav >> text=Dashboard')
        browser.close()
    assert not errors, errors
    print('UI phase 5 passed')
finally:
    backend.terminate(); static.terminate()
