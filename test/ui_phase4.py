"""Phase 4 end-to-end check: monthly depreciation, sales split, approval, Xero journal, disposals."""
import base64, json, subprocess, sys, time, os, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_test_common import fake_token, GSI_STUB, QR_STUB, SCAN_STUB

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, '..', 'app')
SHOTS = os.path.join(HERE, 'shots')
os.makedirs(SHOTS, exist_ok=True)
PORT_B, PORT_S = '8794', '8795'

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
        call('acc', 'setFinance', {'code': code, 'values': {'Cost': 1201, 'PurchaseDate': '2026-01-10', 'LifeMonths': 12, 'activate': True}})

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

        def page_for(who, viewport):
            ctx = browser.new_context(viewport=viewport, accept_downloads=True)
            ctx.add_init_script('window.__TOKEN = %s;' % json.dumps(TOK[who]))
            ctx.route('**/gsi/client', lambda r: r.fulfill(status=200, content_type='text/javascript', body=GSI_STUB))
            ctx.route('**/qrcode.min.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=QR_STUB))
            ctx.route('**/html5-qrcode.min.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=SCAN_STUB))
            ctx.route('**/config.js*', lambda r: r.fulfill(status=200, content_type='text/javascript',
                body="window.FAS_CONFIG={clientId:'x',backendUrl:'http://localhost:%s/exec'};" % PORT_B))
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            pg.on('dialog', lambda d: d.accept())
            pg.goto('http://localhost:%s/index.html' % PORT_S)
            pg.click('#fake-google')
            pg.wait_for_selector('text=Welcome, ' + PEOPLE[who][1])
            return pg

        desk = {'width': 1280, 'height': 900}
        phone = {'width': 390, 'height': 844}

        # 1. Accounting: January is open; nothing starts before February, so it can be approved at zero
        acc = page_for('acc', desk)
        acc.click('nav >> text=Depreciation')
        acc.wait_for_selector('h2:has-text("Depreciation")')
        acc.wait_for_selector('text=Sales of 2026-01')
        acc.screenshot(path=f'{SHOTS}/p4-01-january.png', full_page=True)
        acc.click('button:has-text("Approve 2026-01")')
        acc.wait_for_selector('text=Approved by acc@foodlabs.com.kw')
        assert acc.is_visible('button:has-text("Export Xero journal")')

        # 2. February: the head-office oven needs sales before the month can be approved
        acc.goto('http://localhost:%s/index.html#/accounting/2026-02' % PORT_S)
        acc.wait_for_selector('text=Enter the sales of this month for')
        assert acc.is_disabled('button:has-text("Approve 2026-02")')
        acc.fill('input[aria-label="Sales of Boba - Salmiya"]', '3000')
        acc.fill('input[aria-label="Sales of Philly\'s - Salwa"]', '1000')
        acc.click('button:has-text("Save sales")')
        acc.wait_for_selector('#toast.show >> text=Sales saved')
        acc.wait_for_selector('td:has-text("Boba - Salmiya")')
        assert not acc.is_visible('text=Enter the sales of this month for')
        acc.screenshot(path=f'{SHOTS}/p4-02-february.png', full_page=True)
        acc.click('button:has-text("Approve 2026-02")')
        acc.wait_for_selector('text=Approved by acc@foodlabs.com.kw')

        # 3. Xero journal download
        with acc.expect_download() as dl:
            acc.click('button:has-text("Export Xero journal")')
        path = dl.value.path()
        text = open(path, encoding='utf-8-sig').read()
        assert text.startswith('*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount,TrackingName1,TrackingOption1'), text[:80]
        assert '28/02/2026' in text and 'Cost Centre' in text and '1250' in text, text
        print(text)

        # 4. Reports download
        with acc.expect_download() as dl2:
            acc.click('button:has-text("Asset register")')
        assert 'Combi oven 1' in open(dl2.value.path(), encoding='utf-8-sig').read()

        # 5. Manager asks to dispose of an asset; accounting records it
        rima = page_for('rima', phone)
        rima.goto('http://localhost:%s/index.html#/scan/FL-000001' % PORT_S)
        rima.wait_for_selector('.assetcard >> text=Combi oven 1')
        assert not rima.is_visible('text=Depreciation')
        rima.click('text=Request disposal')
        rima.select_option('.dialog .field:has(label:has-text("Why")) select', 'Damaged')
        rima.fill('.dialog .field:has(label:has-text("Notes")) input', 'Fell off the shelf')
        rima.click('.dialog >> text=Send to accounting')
        rima.wait_for_selector('text=Disposal waiting for accounting: Damaged')
        rima.screenshot(path=f'{SHOTS}/p4-03-disposal-request.png', full_page=True)

        acc.goto('http://localhost:%s/index.html#/home' % PORT_S)
        acc.wait_for_selector('text=Disposals waiting for you')
        acc.click('nav >> text=Disposals')
        acc.wait_for_selector('text=Waiting for accounting')
        acc.click('button:has-text("Approve")')
        import datetime
        acc.fill('.dialog input[type=date]', datetime.date.today().isoformat())
        acc.click('.dialog >> text=Record disposal')
        acc.wait_for_selector('#toast.show >> text=Disposal recorded')
        acc.wait_for_selector('text=book value')
        acc.screenshot(path=f'{SHOTS}/p4-04-disposals.png', full_page=True)
        acc.goto('http://localhost:%s/index.html#/scan/FL-000001' % PORT_S)
        acc.wait_for_selector('.assetcard >> text=Disposed')

        # 6. Admin changes the remaining life of the other asset; accounting cannot
        acc.goto('http://localhost:%s/index.html#/scan/FL-000002' % PORT_S)
        acc.wait_for_selector('text=a month from')
        assert not acc.is_visible('text=Change remaining life')
        adm = page_for('osama', desk)
        adm.goto('http://localhost:%s/index.html#/scan/FL-000002' % PORT_S)
        adm.wait_for_selector('text=Change remaining life')
        adm.click('text=Change remaining life')
        adm.fill('.dialog .field:has(label:has-text("Months left")) input', '20')
        adm.fill('.dialog .field:has(label:has-text("Reason")) input', 'Serviced')
        adm.click('.dialog footer button.primary')
        adm.wait_for_selector('#toast.show >> text=Changed from 2026-03')
        adm.screenshot(path=f'{SHOTS}/p4-05-life.png', full_page=True)
        # reopen is an admin action
        adm.goto('http://localhost:%s/index.html#/accounting/2026-02' % PORT_S)
        adm.wait_for_selector('button:has-text("Reopen 2026-02")')
        browser.close()
    real = [e for e in errors if 'favicon' not in e]
    print('console errors:', real)
    assert not real, real
    print('Phase 4 UI test passed')
finally:
    backend.terminate(); static.terminate()
