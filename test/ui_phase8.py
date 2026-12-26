"""Phase 8: searchable drop-downs, add a make, all fields visible, photo required."""
import base64, json, subprocess, sys, time, os, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_test_common import fake_token, GSI_STUB, QR_STUB, SCAN_STUB

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, '..', 'app')
SHOTS = os.path.join(HERE, 'shots')
os.makedirs(SHOTS, exist_ok=True)
PORT_B, PORT_S = '8802', '8803'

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
    for n in ['Fryer', 'Oven', 'Mixer', 'Blender', 'Grill', 'Freezer', 'Fridge', 'Juicer', 'Toaster']:
        call('osama', 'save', {'table': 'Types', 'isNew': True, 'record': {'Name': n, 'CategoryId': cat['CategoryId']}})
    call('osama', 'createLabelBatch', {'quantity': 10})
    import struct, zlib
    def png():
        raw = b'\x00' + b'\xff\x00\x00' * 4
        def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 4, 4, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw * 4)) + chunk(b'IEND', b'')
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width': 1280, 'height': 1400})
        ctx.add_init_script('window.__TOKEN = %s;' % json.dumps(TOK['osama']))
        ctx.route('**/gsi/client', lambda r: r.fulfill(status=200, content_type='text/javascript', body=GSI_STUB))
        ctx.route('**/config.js*', lambda r: r.fulfill(status=200, content_type='text/javascript',
            body="window.FAS_CONFIG={clientId:'x',backendUrl:'http://localhost:%s/exec'};" % PORT_B))
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        pg.goto('http://localhost:%s/index.html#/scan/FL-000001' % PORT_S)
        pg.click('#fake-google')
        pg.wait_for_selector('.regform')
        assert pg.locator('details.more').count() == 0
        for lab in ['Brand', 'Make', 'Model', 'Serial number', 'Notes', 'Photos']:
            assert pg.locator('.regform .field:has(label:has-text("%s"))' % lab).first.is_visible(), lab
        # category first, then the type search
        pg.select_option('.regform .field:has(label:text-is("Category")) select', label=cat['Name'])
        tb = pg.locator('.regform .field:has(label:text-is("Type")) .combo-input')
        tb.click(); tb.fill('r')
        items = pg.locator('.regform .field:has(label:text-is("Type")) .combo-item').all_inner_texts()
        starts = [t for t in items if t.lower().startswith('r')]
        assert items[:len(starts)] == starts and starts == [], items  # nothing starts with r
        assert 'Fryer' in items and 'Freezer' in items, items
        tb.fill('f')
        items = pg.locator('.regform .field:has(label:text-is("Type")) .combo-item').all_inner_texts()
        assert items[:3] == ['Freezer', 'Fridge', 'Fryer'] or items[0].lower().startswith('f'), items
        assert [t for t in items if not t.lower().startswith('f')] == [i for i in items[len([t for t in items if t.lower().startswith('f')]):]], items
        pg.locator('.regform .field:has(label:text-is("Type")) .combo-item:text-is("Fridge")').click()
        assert pg.input_value('.regform .field:has(label:text-is("Name")) input') == 'Fridge'
        pg.select_option('.regform .field:has(label:has-text("Condition")) select', 'Used')
        pg.select_option('.regform .field:has(label:text-is("Location")) select', index=1)
        pg.select_option('.regform .field:has(label:text-is("Department")) select', label='Accounting')
        # photo is required
        pg.click('text=Register FL-000001')
        pg.wait_for_selector('.regform .error >> text=Photos')
        # accounting adds a make on the spot
        pg.click('text=+ Add new make')
        pg.fill('.regform input[placeholder="New make name"]', 'Rational')
        pg.click('.regform button:text-is("Add")')
        pg.wait_for_function("(() => { const f = [...document.querySelectorAll('.regform .field')].find(x => x.querySelector('label') && x.querySelector('label').textContent.trim() === 'Make'); const s = f && f.querySelector('select'); return s && s.selectedIndex >= 0 && s.options[s.selectedIndex].text === 'Rational'; })()")
        assert pg.locator('.regform .field:has(label:text-is("Make")) select').evaluate("s => s.options[s.selectedIndex].text") == 'Rational'
        pg.set_input_files('.regform input[type=file]', files=[{'name': 'a.png', 'mimeType': 'image/png', 'buffer': png()}])
        pg.wait_for_selector('.thumb img')
        pg.screenshot(path=f'{SHOTS}/p8-01-form.png', full_page=True)
        pg.click('text=Register FL-000001')
        pg.wait_for_selector('.notice >> text=FL-000001 registered')
        a = call('osama', 'lookup', {'code': 'FL-000001'})['asset']
        assert a['MakeId'] and len(a['Photos']) == 1
        # accounting edits the asset from its page
        pg.goto('http://localhost:%s/index.html#/scan/FL-000001' % PORT_S)
        pg.reload(); pg.wait_for_selector('button:text-is("Edit asset")')
        pg.click('button:text-is("Edit asset")')
        pg.wait_for_selector('.modal input[value="Fridge"], [role=dialog] input[value="Fridge"], input[value="Fridge"]')
        nm = pg.locator('input[value="Fridge"]').first
        nm.fill('Walk-in fridge')
        dlg = pg.locator('.dialog')
        before_loc = call('osama', 'lookup', {'code': 'FL-000001'})['asset']['LocationId']
        ls = dlg.locator('.field:has-text("Location") select').first
        opts = ls.locator('option').evaluate_all('o => o.map(x => x.value).filter(Boolean)')
        newloc = [o for o in opts if o != before_loc][0]
        ls.select_option(newloc)
        pg.set_input_files('input[type=file]', files=[{'name': 'b.png', 'mimeType': 'image/png', 'buffer': png()}])
        pg.wait_for_selector('.thumb img')
        pg.click('button:text-is("Save")')
        pg.wait_for_selector('text=Walk-in fridge')
        assert len(call('osama', 'lookup', {'code': 'FL-000001'})['asset']['Photos']) == 2
        assert call('osama', 'lookup', {'code': 'FL-000001'})['asset']['Name'] == 'Walk-in fridge'
        assert call('osama', 'lookup', {'code': 'FL-000001'})['asset']['LocationId'] == newloc, 'branch changed from Edit asset'
        browser.close()
    assert not errors, errors
    print('UI phase 8 passed')
finally:
    backend.terminate(); static.terminate()
