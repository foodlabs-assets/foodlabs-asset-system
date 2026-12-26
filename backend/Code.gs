/**
 * Foodlabs Asset System — backend (Google Apps Script, bound to the data spreadsheet).
 *
 * The Google Sheet is only a data log. Every read and write goes through doPost,
 * which verifies the caller's Google ID token, looks the caller up in the Users
 * sheet and checks the role before touching any data.
 *
 * Deploy as a web app: Execute as = Me, Who has access = Anyone.
 * Access is enforced here, not by the deployment setting, because the front end
 * runs on another origin and cannot send Google cookies.
 */

var APP_VERSION = '0.6.2';
var TZ = 'Asia/Kuwait';

var ROLES = ['Admin', 'Accounting', 'Management', 'Manager', 'Technician', 'CountTeam'];

/** Roles allowed to open the admin page. Only Admin may grant the Admin role. */
var ADMIN_ROLES = ['Admin', 'Accounting'];

var COST_ALLOCATIONS = ['Whole company', 'Selected cost centres'];
var LOCATION_TYPES = ['Branch', 'Central kitchen', 'Office', 'Department', 'Warehouse'];
var ASSET_KINDS = ['Tangible', 'Intangible'];
var CONDITIONS = ['New', 'Used', 'Damaged'];
var ASSET_STATUSES = ['Under review', 'Active', 'In maintenance', 'Missing', 'Disposed'];
var FINANCE_ROLES = ['Admin', 'Accounting', 'Management'];
var MATCH_STATUSES = ['Unmatched', 'Matched', 'Not found'];
var MR_STATUSES = ['Open', 'In progress', 'Work done', 'Closed', 'Cancelled'];
var MR_OUTCOMES = ['Repaired', 'No fault found', 'Needs replacement', 'Could not repair'];
var MR_PRIORITIES = ['Normal', 'Urgent'];
var PREVENTIVE = 'Preventive';
var TR_STATUSES = ['Awaiting receipt', 'Received', 'Cancelled'];
var COUNT_STATUSES = ['Open', 'Finished', 'Cancelled'];
var DISPOSAL_REASONS = ['Sold', 'Damaged', 'Lost', 'Scrapped'];
var DISPOSAL_STATUSES = ['Requested', 'Done', 'Rejected'];

/**
 * Table definitions. Field types drive both server validation and the generic
 * admin forms in the front end, so a new column is added here only.
 *   text | number | bool | select (options) | ref (one id from a table) | refs (several ids)
 */
var SCHEMA = {
  Users: {
    title: 'Users', key: 'Email', admin: true,
    fields: [
      { name: 'Email', label: 'Google email', type: 'text', required: true, keyField: true },
      { name: 'Name', label: 'Name', type: 'text', required: true },
      { name: 'Role', label: 'Role', type: 'select', options: ROLES, required: true },
      { name: 'Locations', label: 'Assigned locations', type: 'refs', table: 'Locations' },
      { name: 'MaintenanceBackup', label: 'Gets maintenance requests when there is no technician', type: 'bool',
        help: 'For example the area manager and the operations manager. They can record the work or pass it to a technician.' },
      { name: 'DashboardAccess', label: 'Dashboard access', type: 'bool' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  Locations: {
    title: 'Locations', key: 'LocationId', prefix: 'LOC', admin: true,
    fields: [
      { name: 'LocationId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true, unique: true, uniqueWith: 'Brand' },
      { name: 'Type', label: 'Type', type: 'select', options: LOCATION_TYPES, required: true },
      { name: 'Brand', label: 'Brand', type: 'ref', table: 'Brands' },
      { name: 'CostCenterId', label: 'Cost centre', type: 'ref', table: 'CostCenters',
        help: 'For a branch: all its depreciation goes here. Leave empty for the central kitchen and offices; the department decides.' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  Departments: {
    title: 'Departments', key: 'DepartmentId', prefix: 'DEP', admin: true,
    fields: [
      { name: 'DepartmentId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true, unique: true },
      { name: 'CostAllocation', label: 'Depreciation goes to', type: 'select', options: COST_ALLOCATIONS,
        required: true, defaultValue: 'Whole company',
        help: 'Used where the location has no cost centre of its own (central kitchen, offices). Shared amounts are split by each cost centre\'s sales.' },
      { name: 'CostCenters', label: 'Cost centres', type: 'refs', table: 'CostCenters',
        help: 'Only for "Selected cost centres".' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  Brands: {
    title: 'Brands', key: 'BrandId', prefix: 'BRD', admin: true,
    fields: [
      { name: 'BrandId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true, unique: true },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  CostCenters: {
    title: 'Cost centres', key: 'CostCenterId', prefix: 'CC', admin: true,
    fields: [
      { name: 'CostCenterId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name in Xero', type: 'text', required: true, unique: true,
        help: 'Exactly as the tracking option is written in Xero.' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  Categories: {
    title: 'Categories', key: 'CategoryId', prefix: 'CAT', admin: true,
    fields: [
      { name: 'CategoryId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true, unique: true },
      { name: 'AssetKind', label: 'Asset kind', type: 'select', options: ASSET_KINDS, required: true },
      { name: 'UsefulLifeMonths', label: 'Useful life (months)', type: 'number', min: 1 },
      { name: 'ResidualPct', label: 'Residual value (%)', type: 'number', min: 0, max: 100 },
      { name: 'AssetAccount', label: 'Asset account', type: 'text' },
      { name: 'DeprExpenseAccount', label: 'Depreciation expense account', type: 'text' },
      { name: 'AccumDeprAccount', label: 'Accumulated depreciation account', type: 'text' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  Types: {
    title: 'Asset types', key: 'TypeId', prefix: 'TYP', admin: true,
    fields: [
      { name: 'TypeId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true },
      { name: 'CategoryId', label: 'Category', type: 'ref', table: 'Categories', required: true },
      { name: 'ServiceEveryMonths', label: 'Periodic maintenance every (months)', type: 'number', min: 0, max: 60,
        help: 'Leave empty for none. A preventive maintenance request is opened automatically when it falls due.' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  Settings: {
    title: 'Settings', key: 'Key', admin: true,
    fields: [
      { name: 'Key', label: 'Setting', type: 'text', keyField: true, readOnly: true },
      { name: 'Value', label: 'Value', type: 'text' },
      { name: 'Description', label: 'Description', type: 'text', readOnly: true }
    ]
  },
  Makes: {
    title: 'Makes', key: 'MakeId', prefix: 'MK', admin: true,
    fields: [
      { name: 'MakeId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true, unique: true },
      { name: 'Status', label: 'Status', type: 'select', options: ['Approved', 'Pending review'], required: true, defaultValue: 'Approved' },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  LabelTemplates: {
    title: 'Label sizes', key: 'TemplateId', prefix: 'LT', admin: true,
    fields: [
      { name: 'TemplateId', label: 'ID', type: 'text', keyField: true, readOnly: true },
      { name: 'Name', label: 'Name', type: 'text', required: true, unique: true },
      { name: 'WidthMm', label: 'Width (mm)', type: 'number', required: true, min: 15, max: 150 },
      { name: 'HeightMm', label: 'Height (mm)', type: 'number', required: true, min: 10, max: 150 },
      { name: 'Active', label: 'Active', type: 'bool', defaultValue: true }
    ]
  },
  XeroBalances: {
    title: 'Xero balances', key: 'Account', admin: true,
    fields: [
      { name: 'Account', label: 'Xero account', type: 'text', required: true, keyField: true },
      { name: 'Balance', label: 'Balance at 31 Dec 2026', type: 'number', required: true },
      { name: 'Notes', label: 'Notes', type: 'text' }
    ]
  },
  LabelBatches: {
    title: 'Label batches', key: 'BatchId', prefix: 'LB', system: false,
    fields: [
      { name: 'BatchId', label: 'Batch', type: 'text', keyField: true },
      { name: 'FromNo', label: 'From', type: 'number' },
      { name: 'ToNo', label: 'To', type: 'number' },
      { name: 'Quantity', label: 'Quantity', type: 'number' },
      { name: 'Notes', label: 'Notes', type: 'text' }
    ]
  },
  Assets: {
    title: 'Assets', key: 'AssetCode',
    fields: [
      { name: 'AssetCode', label: 'Asset code', type: 'text', keyField: true },
      { name: 'Name', label: 'Name', type: 'text', required: true },
      { name: 'CategoryId', label: 'Category', type: 'ref', table: 'Categories', required: true },
      { name: 'TypeId', label: 'Type', type: 'ref', table: 'Types', required: true },
      { name: 'LocationId', label: 'Location', type: 'ref', table: 'Locations', required: true },
      { name: 'DepartmentId', label: 'Department', type: 'ref', table: 'Departments', required: true },
      { name: 'BrandId', label: 'Brand', type: 'ref', table: 'Brands' },
      { name: 'MakeId', label: 'Make', type: 'ref', table: 'Makes' },
      { name: 'Model', label: 'Model', type: 'text' },
      { name: 'SerialNo', label: 'Serial number', type: 'text' },
      { name: 'Condition', label: 'Condition', type: 'select', options: CONDITIONS, required: true },
      { name: 'Status', label: 'Status', type: 'select', options: ASSET_STATUSES },
      { name: 'Notes', label: 'Notes', type: 'text' },
      { name: 'Photos', label: 'Photos', type: 'text' },
      { name: 'RegisteredAt', label: 'Registered at', type: 'text' },
      { name: 'RegisteredBy', label: 'Registered by', type: 'text' },
      { name: 'LastCountAt', label: 'Last counted', type: 'text' },
      { name: 'LastCountBy', label: 'Last counted by', type: 'text' },
      { name: 'WarrantyEnd', label: 'Warranty ends', type: 'text' },
      { name: 'WarrantyProvider', label: 'Warranty by', type: 'text' },
      { name: 'MissingSince', label: 'Missing since', type: 'text' },
      { name: 'MissingCount', label: 'Missing in count', type: 'text' },
      { name: 'LegacyLineIds', label: 'Old register lines', type: 'text', finance: true },
      { name: 'PurchaseDate', label: 'Purchase date', type: 'text', finance: true },
      { name: 'Cost', label: 'Cost', type: 'number', finance: true },
      { name: 'OpeningAccumDepr', label: 'Accumulated depreciation at 31 Dec 2026', type: 'number', finance: true },
      { name: 'LifeMonths', label: 'Useful life (months)', type: 'number', finance: true },
      { name: 'RemainingMonths', label: 'Remaining months at 1 Jan 2027', type: 'number', finance: true },
      { name: 'Supplier', label: 'Supplier', type: 'text', finance: true },
      { name: 'InvoiceNo', label: 'Invoice number', type: 'text', finance: true },
      { name: 'CostCenters', label: 'Cost centres (exception)', type: 'refs', table: 'CostCenters', finance: true },
      { name: 'MatchedAt', label: 'Matched at', type: 'text', finance: true },
      { name: 'MatchedBy', label: 'Matched by', type: 'text', finance: true },
      { name: 'DeprStart', label: 'Depreciation schedule starts (YYYY-MM)', type: 'text', finance: true },
      { name: 'DeprFrom', label: 'Accumulated depreciation when the schedule starts', type: 'number', finance: true },
      { name: 'DeprMonths', label: 'Months left on the schedule', type: 'number', finance: true },
      { name: 'DisposedAt', label: 'Disposed on', type: 'text', finance: true }
    ]
  },
  LegacyLines: {
    title: 'Old register lines', key: 'LineId', finance: true,
    fields: [
      { name: 'LineId' }, { name: 'Source' }, { name: 'OldAssetId' }, { name: 'Name' }, { name: 'GroupCode' },
      { name: 'GroupName' }, { name: 'LocationRaw' }, { name: 'LocationSuggested' }, { name: 'PurchaseDate' },
      { name: 'Cost', type: 'number' }, { name: 'LifeMonths', type: 'number' }, { name: 'MonthlyDepr', type: 'number' },
      { name: 'NbvSep2026', type: 'number' }, { name: 'DeprOctDec2026', type: 'number' },
      { name: 'AccumDeprDec2026', type: 'number' }, { name: 'NbvDec2026', type: 'number' },
      { name: 'RemainingMonths', type: 'number' }, { name: 'Flags' },
      { name: 'MatchStatus' }, { name: 'MatchedAssets' }, { name: 'MatchNote' }
    ]
  },
  SalesMonthly: {
    title: 'Monthly sales', key: 'SalesKey', system: true,
    fields: [{ name: 'SalesKey' }, { name: 'Period' }, { name: 'CostCenterId' }, { name: 'Sales', type: 'number' },
      { name: 'EnteredAt' }, { name: 'EnteredBy' }]
  },
  DeprRuns: {
    title: 'Depreciation runs', key: 'Period', system: true,
    fields: [{ name: 'Period' }, { name: 'Status' }, { name: 'ApprovedAt' }, { name: 'ApprovedBy' },
      { name: 'Total', type: 'number' }, { name: 'AssetCount', type: 'number' }]
  },
  DeprLines: {
    title: 'Depreciation per asset', key: 'Period', system: true,
    fields: [{ name: 'Period' }, { name: 'AssetCode' }, { name: 'Amount', type: 'number' },
      { name: 'ExpenseAccount' }, { name: 'AccumAccount' }]
  },
  DeprAlloc: {
    title: 'Depreciation per cost centre', key: 'Period', system: true,
    fields: [{ name: 'Period' }, { name: 'CostCenterId' }, { name: 'ExpenseAccount' }, { name: 'Amount', type: 'number' }]
  },
  Disposals: {
    title: 'Disposals', key: 'DisposalId', prefix: 'DSP',
    fields: [
      { name: 'DisposalId', label: 'Disposal', type: 'text', keyField: true },
      { name: 'AssetCode', label: 'Asset', type: 'text' },
      { name: 'Reason', label: 'Reason', type: 'select', options: DISPOSAL_REASONS },
      { name: 'Notes', label: 'Notes', type: 'text' },
      { name: 'Status', label: 'Status', type: 'select', options: DISPOSAL_STATUSES },
      { name: 'RequestedAt', label: 'Requested at', type: 'text' },
      { name: 'RequestedBy', label: 'Requested by', type: 'text' },
      { name: 'DisposalDate', label: 'Disposal date', type: 'text', finance: true },
      { name: 'Proceeds', label: 'Sale proceeds', type: 'number', finance: true },
      { name: 'Cost', label: 'Cost', type: 'number', finance: true },
      { name: 'AccumDepr', label: 'Accumulated depreciation', type: 'number', finance: true },
      { name: 'Nbv', label: 'Book value', type: 'number', finance: true },
      { name: 'GainLoss', label: 'Gain or loss', type: 'number', finance: true },
      { name: 'DecidedAt', label: 'Decided at', type: 'text' },
      { name: 'DecidedBy', label: 'Decided by', type: 'text' },
      { name: 'DecisionNote', label: 'Decision note', type: 'text' }
    ]
  },
  NotificationTypes: {
    title: 'E-mail alerts', key: 'Event', admin: true, noAdd: true,
    fields: [
      { name: 'Event', label: 'Alert', type: 'text', keyField: true, readOnly: true },
      { name: 'Description', label: 'When and to whom', type: 'text', readOnly: true },
      { name: 'Email', label: 'Also send by e-mail', type: 'bool' }
    ]
  },
  Maintenance: {
    title: 'Maintenance requests', key: 'RequestId', prefix: 'MR',
    fields: [
      { name: 'RequestId', label: 'Request', type: 'text', keyField: true },
      { name: 'AssetCode', label: 'Asset', type: 'text' },
      { name: 'LocationId', label: 'Location', type: 'ref', table: 'Locations' },
      { name: 'Type', label: 'Type', type: 'text' },
      { name: 'Priority', label: 'Priority', type: 'select', options: MR_PRIORITIES },
      { name: 'Description', label: 'Description', type: 'text' },
      { name: 'Photos', label: 'Photos', type: 'text' },
      { name: 'Technician', label: 'Technician', type: 'text' },
      { name: 'Status', label: 'Status', type: 'select', options: MR_STATUSES },
      { name: 'RequestedAt', label: 'Requested at', type: 'text' },
      { name: 'RequestedBy', label: 'Requested by', type: 'text' },
      { name: 'WorkNotes', label: 'Work done', type: 'text' },
      { name: 'Outcome', label: 'Outcome', type: 'select', options: MR_OUTCOMES },
      { name: 'WorkDoneAt', label: 'Work done at', type: 'text' },
      { name: 'WorkDoneBy', label: 'Work done by', type: 'text' },
      { name: 'Supplier', label: 'Supplier', type: 'text', finance: true },
      { name: 'InvoiceNo', label: 'Invoice number', type: 'text', finance: true },
      { name: 'Cost', label: 'Cost', type: 'number', finance: true },
      { name: 'InvoiceFiles', label: 'Invoice files', type: 'text', finance: true },
      { name: 'ClosedAt', label: 'Closed at', type: 'text' },
      { name: 'ClosedBy', label: 'Closed by', type: 'text' },
      { name: 'Notes', label: 'Notes', type: 'text' }
    ]
  },
  Transfers: {
    title: 'Transfers', key: 'TransferId', prefix: 'TR',
    fields: [
      { name: 'TransferId', label: 'Transfer', type: 'text', keyField: true },
      { name: 'AssetCode', label: 'Asset', type: 'text' },
      { name: 'FromLocationId', label: 'From', type: 'ref', table: 'Locations' },
      { name: 'ToLocationId', label: 'To', type: 'ref', table: 'Locations' },
      { name: 'ToDepartmentId', label: 'To department', type: 'ref', table: 'Departments' },
      { name: 'Reason', label: 'Reason', type: 'text' },
      { name: 'Status', label: 'Status', type: 'select', options: TR_STATUSES },
      { name: 'RequestedAt', label: 'Requested at', type: 'text' },
      { name: 'RequestedBy', label: 'Requested by', type: 'text' },
      { name: 'ReceivedAt', label: 'Received at', type: 'text' },
      { name: 'ReceivedBy', label: 'Received by', type: 'text' },
      { name: 'Notes', label: 'Notes', type: 'text' }
    ]
  },
  Counts: {
    title: 'Stock counts', key: 'CountId', prefix: 'CNT',
    fields: [
      { name: 'CountId', label: 'Count', type: 'text', keyField: true },
      { name: 'LocationId', label: 'Location', type: 'ref', table: 'Locations' },
      { name: 'Status', label: 'Status', type: 'select', options: COUNT_STATUSES },
      { name: 'StartedAt', label: 'Started at', type: 'text' },
      { name: 'StartedBy', label: 'Started by', type: 'text' },
      { name: 'FinishedAt', label: 'Finished at', type: 'text' },
      { name: 'FinishedBy', label: 'Finished by', type: 'text' },
      { name: 'Expected', label: 'Expected', type: 'number' },
      { name: 'Found', label: 'Found here', type: 'text' },
      { name: 'Elsewhere', label: 'Found but recorded elsewhere', type: 'text' },
      { name: 'Unknown', label: 'Unknown codes', type: 'text' },
      { name: 'Missing', label: 'Missing', type: 'text' },
      { name: 'Notes', label: 'Notes', type: 'text' }
    ]
  },
  Notifications: {
    title: 'Notifications', key: 'NoticeId', prefix: 'N', system: true,
    fields: [
      { name: 'NoticeId' }, { name: 'User' }, { name: 'Text' }, { name: 'Link' },
      { name: 'CreatedAt' }, { name: 'ReadAt' }
    ]
  },
  AuditLog: {
    title: 'Audit log', system: true,
    fields: [
      { name: 'Timestamp' }, { name: 'User' }, { name: 'Table' }, { name: 'RecordId' },
      { name: 'Action' }, { name: 'Field' }, { name: 'OldValue' }, { name: 'NewValue' }
    ]
  }
};

/** Columns added to every non-system table. */
var STAMP_COLUMNS = ['UpdatedAt', 'UpdatedBy'];

var DEFAULT_SETTINGS = [
  ['CutoverDate', '2027-01-01', 'System start date; opening balances are as at the day before'],
  ['LabelPrefix', 'FL', 'Prefix printed before the running asset number'],
  ['CountReminderMonths', '3', 'Months without a finished count before a location\'s managers are reminded (empty = no reminders)'],
  ['WarrantyAlertDays', '30', 'Days before a warranty ends to alert accounting, the location\'s managers and maintenance (empty = no alerts)'],
  ['CountTeamOpen', 'FALSE', 'TRUE while the count team may register assets on blank labels'],
  ['PhotoFolderId', '', 'Drive folder for asset photos (filled automatically)'],
  ['AppUrl', 'https://foodlabs-assets.github.io/foodlabs-asset-system/', 'Link to the app used in e-mails'],
  ['MaintenanceTypes', 'Breakdown, Preventive, Other', 'Choices for the type of a maintenance request, separated by commas'],
  ['SalvageValue', '1', 'Value left on every asset after depreciation, in KWD'],
  ['XeroTrackingName', 'Cost Centre', 'Name of the tracking category in Xero (journal file)'],
  ['XeroTaxRate', 'Tax Exempt', 'Tax rate written on every line of the Xero journal file'],
  ['DisposalGainLossAccount', '', 'Xero account for the gain or loss on disposals'],
  ['DisposalProceedsAccount', '', 'Xero account that receives the sale proceeds of disposals']
];

/** Cost centres as they are written in Xero, seeded once; edit or add more in admin. */
var SEED_COST_CENTERS = [
  'Boba - Salmiya', 'Boba - Sharq', 'Boba - Avenues', 'Boba - Qurain',
  "Philly's - Yarmouk", "Philly's - Salwa", "Philly's - The Lake", "Philly's - Hawally",
  "Smashy's - Yarmouk", 'Juiced - CK', 'Juiced - Coop - CK', 'Juiced - b2b - CK',
  'Tiramisu Creamery - CK', 'Bakery - CK'
];

/** Every alert shows on the in-app bell; the important ones also go by e-mail (editable in admin). */
var SEED_NOTIFICATION_TYPES = [
  ['MaintenanceNew', 'New maintenance request: to the technician, or to the area and operations managers when there is none', true],
  ['MaintenanceAssigned', 'Request passed to another technician: to that technician', true],
  ['MaintenanceWorkDone', 'Work done, waiting for the invoice: to accounting and the requester', false],
  ['MaintenanceClosed', 'Request closed: to the requester', false],
  ['MaintenanceCancelled', 'Request cancelled: to the technician', false],
  ['TransferSent', 'Asset on its way, waiting for receipt: to the receiving location and admin', true],
  ['TransferReceived', 'Asset received: to whoever asked for the transfer', false],
  ['CountGaps', 'Count finished with missing assets or assets from other locations: to admin and accounting', true],
  ['MissingFound', 'A missing asset was found again: to admin and accounting', false],
  ['CountReminder', 'No stock count for the set number of months: to the location\'s managers, repeated every two weeks until counted', true],
  ['WarrantyEnding', 'A warranty ends soon: to accounting, the location\'s managers and the technician (or the area and operations managers)', true],
  ['DisposalRequested', 'A manager asks to dispose of an asset: to accounting', true],
  ['DisposalDecided', 'Disposal done or rejected: to the requester', false]
];

var SEED_LABEL_TEMPLATES = [['50 x 25 mm', 50, 25], ['60 x 40 mm', 60, 40]];

/** Approved category list, seeded once; useful lives and accounts are filled later in admin. */
var SEED_CATEGORIES = [
  ['Kitchen equipment', 'Tangible'],
  ['Furniture and fixtures', 'Tangible'],
  ['IT and electronics', 'Tangible'],
  ['Vehicles', 'Tangible'],
  ['Electrical and air conditioning', 'Tangible'],
  ['Leasehold improvements', 'Intangible'],
  ['Software and intangibles', 'Intangible']
];

// ---------------------------------------------------------------------------
// One-time setup (run from the editor by the owner)
// ---------------------------------------------------------------------------

/**
 * Creates the sheets, headers and default settings. Safe to run again: it only
 * adds what is missing. Pass the OAuth client ID the first time.
 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CLIENT_ID')) {
    props.setProperty('CLIENT_ID', '496334927044-7u4a914om1dbv4qb7j6bfr0rmr0kggdi.apps.googleusercontent.com');
  }
  if (!props.getProperty('BOOTSTRAP_ADMIN')) {
    props.setProperty('BOOTSTRAP_ADMIN', String(Session.getEffectiveUser().getEmail() || '').toLowerCase());
  }
  if (!props.getProperty('SHEET_ID') && !SpreadsheetApp.getActive()) {
    var created = SpreadsheetApp.create('Foodlabs Asset System — Data');
    props.setProperty('SHEET_ID', created.getId());
  }
  var ss = book_();
  Object.keys(SCHEMA).forEach(function (name) { ensureSheet_(ss, name); });

  var settings = readTable_('Settings');
  DEFAULT_SETTINGS.forEach(function (s) {
    if (!settings.some(function (r) { return r.Key === s[0]; })) {
      appendRow_('Settings', { Key: s[0], Value: s[1], Description: s[2], UpdatedAt: now_(), UpdatedBy: 'setup' });
    }
  });

  if (readTable_('LabelTemplates').length === 0) {
    SEED_LABEL_TEMPLATES.forEach(function (t, i) {
      appendRow_('LabelTemplates', { TemplateId: 'LT-' + pad_(i + 1, 3), Name: t[0], WidthMm: t[1], HeightMm: t[2],
        Active: true, UpdatedAt: now_(), UpdatedBy: 'setup' });
    });
  }

  seedCostCenters_();
  seedNotificationTypes_();
  seedMakes_();

  if (readTable_('Categories').length === 0) {
    SEED_CATEGORIES.forEach(function (c, i) {
      appendRow_('Categories', {
        CategoryId: 'CAT-' + pad_(i + 1, 3), Name: c[0], AssetKind: c[1], Active: true,
        UpdatedAt: now_(), UpdatedBy: 'setup'
      });
    });
  }

  repairSheets_();
  PropertiesService.getScriptProperties().setProperty('DATA_FIX', DATA_FIX_VERSION);
  formatBook_(ss);
  return 'Setup done. Data sheet: ' + ss.getUrl() + ' · Bootstrap admin: ' + props.getProperty('BOOTSTRAP_ADMIN');
}

function seedNotificationTypes_() {
  var rows = readTableFromSheet_('NotificationTypes');
  SEED_NOTIFICATION_TYPES.forEach(function (t) {
    if (findBy_(rows, 'Event', t[0])) return;
    appendRow_('NotificationTypes', { Event: t[0], Description: t[1], Email: t[2], UpdatedAt: now_(), UpdatedBy: 'setup' });
  });
}

function seedCostCenters_() {
  if (readTableFromSheet_('CostCenters').length) return;
  SEED_COST_CENTERS.forEach(function (n, i) {
    appendRow_('CostCenters', { CostCenterId: 'CC-' + pad_(i + 1, 3), Name: n, Active: true, UpdatedAt: now_(), UpdatedBy: 'setup' });
  });
}

/** The data spreadsheet: the one in SHEET_ID (standalone script), else the bound one. */
var BOOK_ = null;
function book_() {
  if (BOOK_) return BOOK_;
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  BOOK_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
  return BOOK_;
}

function ensureSheet_(ss, name) {
  var headers = headersFor_(name);
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else {
    var current = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    headers.forEach(function (h) {
      if (current.indexOf(h) === -1) {
        sh.getRange(1, sh.getLastColumn() + 1).setValue(h).setFontWeight('bold');
      }
    });
  }
  // Warn anyone who tries to edit by hand: the sheet is a log, the app writes it.
  if (sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) {
    sh.protect().setDescription('Written by the Foodlabs Asset System app').setWarningOnly(true);
  }
  return sh;
}

/** Run from the editor to re-apply the look of the data sheet without touching data. */
function formatSheets() {
  formatBook_(book_());
  return 'Formatted';
}

var SHEET_ORDER = ['Assets', 'Maintenance', 'Transfers', 'Counts', 'Disposals', 'DeprRuns', 'DeprAlloc', 'DeprLines', 'SalesMonthly', 'LegacyLines', 'LabelBatches', 'Users', 'Locations', 'Departments', 'Brands', 'CostCenters',
  'Categories', 'Types', 'Makes', 'LabelTemplates', 'XeroBalances', 'Settings', 'NotificationTypes', 'Notifications', 'AuditLog'];
var BRAND_GREEN = '#0f5e4b';

function formatBook_(ss) {
  // Remove the empty default tab a new spreadsheet comes with (any language).
  ss.getSheets().forEach(function (sh) {
    if (!SCHEMA[sh.getName()] && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  SHEET_ORDER.forEach(function (name, i) {
    var sh = ss.getSheetByName(name);
    if (!sh) return;
    ss.setActiveSheet(sh);
    ss.moveActiveSheet(i + 1);
    formatSheet_(sh, name);
  });
  ss.setActiveSheet(ss.getSheetByName(SHEET_ORDER[0]));
}

function formatSheet_(sh, name) {
  var def = SCHEMA[name];
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var cols = headers.length;
  var rows = Math.max(sh.getMaxRows(), 2);
  var fieldBy = {};
  def.fields.forEach(function (f) { fieldBy[f.name] = f; });

  sh.setTabColor(name === 'AuditLog' ? '#8a9690' : name === 'Settings' ? '#c58a00' : BRAND_GREEN);
  sh.getRange(1, 1, rows, cols).setFontFamily('Arial').setFontSize(10).setVerticalAlignment('middle');
  sh.getRange(1, 1, 1, cols)
    .setBackground(BRAND_GREEN).setFontColor('#ffffff').setFontWeight('bold')
    .setHorizontalAlignment('left').setWrap(false);
  sh.setRowHeight(1, 32);
  sh.setFrozenRows(1);
  if (cols > 1 && def.key) sh.setFrozenColumns(1);

  // Header tooltips with the friendly label shown in the app.
  sh.getRange(1, 1, 1, cols).setNotes([headers.map(function (h) {
    var f = fieldBy[h];
    return f && f.label ? f.label : (h === 'UpdatedAt' ? 'Last change (Kuwait time)' : h === 'UpdatedBy' ? 'Last changed by' : '');
  })]);

  headers.forEach(function (h, i) {
    var f = fieldBy[h] || {};
    var col = i + 1;
    var body = sh.getRange(2, col, rows - 1, 1);
    var width = 150;
    if (f.keyField) width = h === 'Email' ? 240 : 110;
    else if (f.type === 'bool') width = 110;
    else if (f.type === 'number') width = 130;
    else if (f.type === 'select' || f.type === 'ref') width = 150;
    else if (f.type === 'refs') width = 200;
    else if (h === 'Name' || h === 'Description' || h === 'NewValue' || h === 'OldValue') width = 240;
    else if (h === 'UpdatedAt' || h === 'Timestamp') width = 160;
    else if (h === 'UpdatedBy' || h === 'User') width = 220;
    sh.setColumnWidth(col, width);
    if (f.type === 'bool') {
      body.setHorizontalAlignment('center');
      body.setDataValidation(null);
      var dataRows = lastDataRow_(sh) - 1;
      if (dataRows > 0) sh.getRange(2, col, dataRows, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
    } else if (f.type === 'number') {
      body.setHorizontalAlignment('right').setNumberFormat('#,##0.###');
    } else {
      body.setNumberFormat('@');
    }
    if (h === 'UpdatedAt' || h === 'UpdatedBy' || h === 'Timestamp') body.setFontColor('#5d6b65');
  });

  var bandings = sh.getBandings();
  bandings.forEach(function (b) { b.remove(); });
  sh.getRange(1, 1, rows, cols)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor(BRAND_GREEN)
    .setFirstRowColor('#ffffff')
    .setSecondRowColor('#f3f6f4');
}

function headersFor_(name) {
  var def = SCHEMA[name];
  var cols = def.fields.map(function (f) { return f.name; });
  return def.system ? cols : cols.concat(STAMP_COLUMNS);
}

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------

/**
 * Keeps the table cache full, so the first person to open the app after a quiet spell does not wait for the sheet.
 * Runs from a 5-minute trigger (installWarmTrigger). Safe to run any time; it only reads.
 */
function keepWarm() {
  MEMO_ = {};
  Object.keys(SCHEMA).forEach(function (name) {
    try { readTable_(name); } catch (e) { /* a sheet that does not exist yet is skipped */ }
  });
  MEMO_ = {};
}

/** Run once from the editor (Run button). Adds the 5-minute trigger, replacing an older one. */
function installWarmTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'keepWarm') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(5).create();
  keepWarm();
  return 'Warm-up trigger installed: runs every 5 minutes.';
}

/** Run from the editor to switch the warm-up off. */
function removeWarmTrigger() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'keepWarm') { ScriptApp.deleteTrigger(t); n++; }
  });
  return 'Removed ' + n + ' warm-up trigger(s).';
}

// ----- Kill switch: wipes the sheet and the photos for good. Needs the secret key, not a Google sign-in.

var KILL_PHRASE = 'DESTROY EVERYTHING';

function sha256Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text).map(function (b) {
    return ('0' + ((b < 0 ? b + 256 : b)).toString(16)).slice(-2);
  }).join('');
}

/**
 * Run once from the editor. Makes a new secret key, keeps only its hash, and shows the key once in the log.
 * Copy it somewhere safe (for example the other e-mail account). Running it again replaces the old key.
 */
function createKillKey() {
  var raw = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
  var key = raw.replace(/-/g, '');
  var props = PropertiesService.getScriptProperties();
  props.setProperty('KILL_HASH', sha256Hex_(key));
  props.setProperty('KILL_FAILS', '0');
  props.setProperty('KILL_LOCK_UNTIL', '0');
  Logger.log('KILL KEY (shown once, copy it now): ' + key);
  return 'Kill key created. Open the Execution log and copy the key; it is not stored anywhere in readable form.';
}

function kill_(p) {
  var props = PropertiesService.getScriptProperties();
  var hash = props.getProperty('KILL_HASH');
  var now = Date.now();
  if (!hash) throw appError_('FORBIDDEN', 'Not allowed.');
  if (now < Number(props.getProperty('KILL_LOCK_UNTIL') || 0)) throw appError_('FORBIDDEN', 'Too many wrong attempts. Try again later.');
  var key = String(p.key || '').trim();
  if (!key || sha256Hex_(key) !== hash) {
    var fails = Number(props.getProperty('KILL_FAILS') || 0) + 1;
    props.setProperty('KILL_FAILS', String(fails));
    if (fails >= 5) { props.setProperty('KILL_LOCK_UNTIL', String(now + 60 * 60 * 1000)); props.setProperty('KILL_FAILS', '0'); }
    throw appError_('FORBIDDEN', 'Not allowed.');
  }
  if (String(p.phrase || '').trim() !== KILL_PHRASE) throw appError_('INVALID', 'Type the confirmation phrase exactly: ' + KILL_PHRASE);
  destroyAll_();
  return { destroyed: true };
}

function destroyAll_() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('DESTROYED', '1'); // from now on every request is refused
  var errors = [];
  function attempt(fn) { try { fn(); } catch (e) { errors.push(String(e && e.message || e)); } }
  attempt(function () { ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); }); });
  var folderId = null;
  attempt(function () { folderId = setting_('PhotoFolderId'); });
  // Permanent delete needs the Drive API service (Services + in the editor). Without it the item goes to the Trash.
  function eraseFile(id, isFolder) {
    if (typeof Drive !== 'undefined' && Drive.Files && Drive.Files.remove) {
      try { Drive.Files.remove(id); return; } catch (e) { errors.push('permanent delete failed: ' + String(e && e.message || e)); }
    }
    (isFolder ? DriveApp.getFolderById(id) : DriveApp.getFileById(id)).setTrashed(true);
  }
  attempt(function () { if (folderId) eraseFile(folderId, true); });
  var ss = null;
  attempt(function () { ss = book_(); });
  if (ss) {
    attempt(function () {
      var all = ss.getSheets();
      all.forEach(function (sh) { try { sh.clear(); } catch (e) { errors.push(String(e && e.message || e)); } });
      for (var i = all.length - 1; i >= 1; i--) { try { ss.deleteSheet(all[i]); } catch (e) { errors.push(String(e && e.message || e)); } }
      all[0].setName('Destroyed');
    });
    attempt(function () { eraseFile(ss.getId()); });
  }
  attempt(function () {
    var keep = props.getProperty('DESTROYED');
    props.deleteAllProperties();
    props.setProperty('DESTROYED', keep);
  });
  attempt(function () { CacheService.getScriptCache().removeAll(Object.keys(SCHEMA).map(function (n) { return 'tbl_' + n + '_n'; })); });
  return errors;
}

function doGet() {
  return json_({ ok: true, app: 'Foodlabs Asset System', version: APP_VERSION });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = { ok: true, data: handle_(req) };
  } catch (err) {
    out = { ok: false, error: { code: err.code || 'ERROR', message: err.code ? err.message : 'Something went wrong. Try again.' } };
    if (!err.code) console.error(err && err.stack || err);
  }
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Routes one request. Exposed separately from doPost for tests. */
function handle_(req) {
  MEMO_ = {};
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('DESTROYED') === '1') throw appError_('GONE', 'This system has been shut down.');
  if (req.action === 'kill') return kill_(req.payload || {});
  var identity = verifyToken_(req.token);
  ensureDataFixed_();
  var user = resolveUser_(identity);
  var p = req.payload || {};
  switch (req.action) {
    case 'me': return { user: publicUser_(user), version: APP_VERSION };
    case 'meta': return meta_(user);
    case 'bootstrap': return bootstrap_(user);
    case 'lookup': return lookupAsset_(user, p.code);
    case 'addMake': return addMake_(user, p.name);
    case 'updateAsset': return updateAsset_(user, p.code, p.asset || {}, p.photos || []);
    case 'register': return registerAsset_(user, p.code, p.asset, p.photos || [], p.newMake);
    case 'photo': return photo_(user, p.code, p.fileId);
    case 'createLabelBatch': return createLabelBatch_(user, p.quantity, p.notes);
    case 'setCountWindow': return setCountWindow_(user, p.open === true);
    case 'importLegacy': return importLegacy_(user, p.rows || []);
    case 'match': return matchAssets_(user, p.lineId, p.allocations || []);
    case 'unmatch': return unmatchLine_(user, p.lineId);
    case 'markLine': return markLine_(user, p.lineId, p.status, p.note);
    case 'createFromLine': return createFromLine_(user, p.lineId, p.asset || {});
    case 'createNoLabel': return createNoLabel_(user, p.asset || {}, p.photos || []);
    case 'setFinance': return setFinance_(user, p.code, p.values || {});
    case 'recon': return recon_(user);
    case 'list': return listTable_(user, p.table);
    case 'save': return saveRecord_(user, p.table, p.record, p.isNew === true);
    case 'audit': return auditFor_(user, p.table, p.id);
    case 'search': return search_(user, p.q);
    case 'work': return work_(user);
    case 'requestMaintenance': return requestMaintenance_(user, p.code, p.request || {}, p.photos || []);
    case 'maintenance': return maintenanceDetail_(user, p.id);
    case 'updateMaintenance': return updateMaintenance_(user, p.id, p.step, p.values || {}, p.files || []);
    case 'file': return file_(user, p.id, p.fileId);
    case 'requestTransfer': return requestTransfer_(user, p.code, p.toLocationId, p.toDepartmentId, p.reason);
    case 'receiveTransfer': return receiveTransfer_(user, p.id, p.code);
    case 'cancelTransfer': return cancelTransfer_(user, p.id);
    case 'startCount': return startCount_(user, p.locationId);
    case 'countScans': return countScans_(user, p.id, p.codes || [], p.finish === true);
    case 'cancelCount': return cancelCount_(user, p.id);
    case 'count': return countDetail_(user, p.id);
    case 'notices': return notices_(user);
    case 'readNotices': return readNotices_(user, p.ids || []);
    case 'markFound': return markFound_(user, p.code);
    case 'setWarranty': return setWarranty_(user, p.code, p.end, p.provider);
    case 'depreciation': return deprView_(user, p.period);
    case 'saveSales': return saveSales_(user, p.period, p.entries || []);
    case 'approveRun': return approveRun_(user, p.period);
    case 'reopenRun': return reopenRun_(user, p.period);
    case 'journal': return journal_(user, p.period);
    case 'lifeChange': return lifeChange_(user, p.code, p.remaining, p.reason);
    case 'requestDisposal': return requestDisposal_(user, p.code, p.reason, p.notes);
    case 'disposals': return disposals_(user);
    case 'decideDisposal': return decideDisposal_(user, p.id, p.decision, p.values || {});
    case 'disposeNow': return disposeNow_(user, p.code, p.reason, p.values || {});
    case 'registerReport': return registerReport_(user, p.period);
    case 'openingCheck': return openingCheck_(user);
    case 'dashOverview': return dashOverview_(user, p);
    case 'dashDepr': return dashDepr_(user, p);
    case 'dashLocation': return dashLocation_(user, p);
    case 'dashMaintenance': return dashMaintenance_(user, p);
    case 'dashCount': return dashCount_(user);
    case 'dashTransfers': return dashTransfers_(user);
    case 'dashQuality': return dashQuality_(user);
    case 'dashAsset': return dashAsset_(user, p);
    case 'dashPhoto': return dashPhoto_(user, p);
    case 'dashList': return dashList_(user, p);
    default: throw appError_('BAD_REQUEST', 'Unknown action.');
  }
}

// ---------------------------------------------------------------------------
// Authentication and authorisation
// ---------------------------------------------------------------------------

function verifyToken_(token) {
  if (!token || typeof token !== 'string') throw appError_('AUTH', 'Sign in required.');
  var cache = CacheService.getScriptCache();
  var key = 'tok_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw appError_('AUTH', 'Your session expired. Sign in again.');
  var info = JSON.parse(res.getContentText());

  var clientId = PropertiesService.getScriptProperties().getProperty('CLIENT_ID');
  var nowSec = Math.floor(Date.now() / 1000);
  var exp = Number(info.exp || 0);
  var issuerOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  var verified = info.email_verified === true || info.email_verified === 'true';
  if (!clientId || info.aud !== clientId || !issuerOk || !verified || !info.email || exp <= nowSec) {
    throw appError_('AUTH', 'Your session expired. Sign in again.');
  }
  var identity = { email: String(info.email).toLowerCase(), name: info.name || '' };
  cache.put(key, JSON.stringify(identity), Math.max(1, Math.min(21600, exp - nowSec - 30)));
  return identity;
}

function resolveUser_(identity) {
  var users = readTable_('Users');
  var u = findBy_(users, 'Email', identity.email);
  if (!u) {
    var bootstrap = PropertiesService.getScriptProperties().getProperty('BOOTSTRAP_ADMIN');
    if (users.length === 0 && bootstrap && bootstrap.toLowerCase() === identity.email) {
      u = { Email: identity.email, Name: identity.name || identity.email, Role: 'Admin', Locations: '',
            DashboardAccess: true, Active: true, UpdatedAt: now_(), UpdatedBy: 'bootstrap' };
      withLock_(function () { appendRow_('Users', u); });
      audit_(identity.email, 'Users', identity.email, 'create', '', '', 'bootstrap admin');
    } else {
      throw appError_('FORBIDDEN', 'Your account has no access to this app. Ask the system admin to add you.');
    }
  }
  if (!truthy_(u.Active)) throw appError_('FORBIDDEN', 'Your access is switched off. Ask the system admin.');
  return u;
}

function publicUser_(u) {
  var ids = splitIds_(u.Locations);
  var names = {};
  if (ids.length) {
    var brandNames = {};
    readTable_('Brands').forEach(function (b) { brandNames[b.BrandId] = b.Name; });
    readTable_('Locations').forEach(function (l) { names[l.LocationId] = locationLabel_(l, brandNames); });
  }
  return {
    email: u.Email, name: u.Name, role: u.Role,
    locations: ids,
    locationNames: ids.map(function (id) { return names[id] || id; }),
    dashboardAccess: truthy_(u.DashboardAccess),
    canAdmin: ADMIN_ROLES.indexOf(u.Role) !== -1,
    isFinance: FINANCE_ROLES.indexOf(u.Role) !== -1,
    canRegister: canRegister_(u)
  };
}

function requireAdmin_(user) {
  if (ADMIN_ROLES.indexOf(user.Role) === -1) throw appError_('FORBIDDEN', 'Only admin and accounting can do this.');
}

// ---------------------------------------------------------------------------
// Admin data API
// ---------------------------------------------------------------------------

function meta_(user) {
  var tables = {};
  if (ADMIN_ROLES.indexOf(user.Role) !== -1) {
    Object.keys(SCHEMA).forEach(function (name) {
      var def = SCHEMA[name];
      if (!def.admin) return;
      tables[name] = { title: def.title, key: def.key, prefix: def.prefix || '', fields: def.fields, noAdd: !!def.noAdd };
    });
  }
  return { user: publicUser_(user), tables: tables, roles: ROLES, version: APP_VERSION };
}

/** Everything the app needs after sign-in, in one round trip. */
function bootstrap_(user) {
  var meta = meta_(user);
  var data = {};
  Object.keys(meta.tables).forEach(function (name) {
    var def = SCHEMA[name];
    data[name] = readTable_(name).map(function (r) { return pick_(r, def); });
  });
  meta.data = data;
  meta.lists = lists_();
  meta.work = work_(user);
  meta.notices = notices_(user);
  meta.settings = { countTeamOpen: countOpen_(), labelPrefix: labelPrefix_() };
  if (ADMIN_ROLES.indexOf(user.Role) !== -1) {
    meta.labelBatches = readTable_('LabelBatches').map(function (r) { return pick_(r, SCHEMA.LabelBatches); });
    meta.assets = readTable_('Assets').map(function (r) { return assetView_(r, true); });
    meta.legacy = readTable_('LegacyLines').map(function (r) { return pick_(r, SCHEMA.LegacyLines); });
  }
  return meta;
}

/** Pick lists everyone needs for forms and for showing names instead of ids. */
function lists_() {
  function simple(table, extra) {
    var def = SCHEMA[table];
    return readTable_(table).filter(function (r) { return truthy_(r.Active); }).map(function (r) {
      var o = { id: String(r[def.key]), name: String(r.Name) };
      (extra || []).forEach(function (k) { o[k] = r[k]; });
      return o;
    });
  }
  var brandNames = {};
  readTable_('Brands').forEach(function (b) { brandNames[b.BrandId] = b.Name; });
  var locations = simple('Locations', ['Type', 'Brand', 'CostCenterId']).map(function (l) {
    l.baseName = l.name;
    l.name = locationLabel_(l, brandNames);
    return l;
  });
  return {
    Categories: simple('Categories', ['AssetKind', 'UsefulLifeMonths']),
    Types: simple('Types', ['CategoryId']),
    Locations: locations,
    Departments: simple('Departments', ['CostAllocation', 'CostCenters']),
    CostCenters: simple('CostCenters'),
    Technicians: readTable_('Users').filter(function (u) { return u.Role === 'Technician' && truthy_(u.Active); })
      .map(function (u) { return { id: String(u.Email), name: String(u.Name || u.Email) }; }),
    MaintenanceTypes: String(setting_('MaintenanceTypes') || 'Breakdown, Other').split(',')
      .map(function (x) { return x.trim(); }).filter(String),
    Brands: simple('Brands'),
    Makes: simple('Makes', ['Status']),
    LabelTemplates: simple('LabelTemplates', ['WidthMm', 'HeightMm'])
  };
}

/** "Philly's - Yarmouk": the brand in front, so two brands can share a place name. */
function locationLabel_(loc, brandNames) {
  var name = String(loc.Name !== undefined ? loc.Name : loc.name);
  var b = brandNames[loc.Brand];
  return b ? b + ' - ' + name : name;
}

/**
 * Where an asset's depreciation goes, in order: the asset's own exception,
 * the location's cost centre (branches), the department's rule (central
 * kitchen, offices). Shared amounts are later split by each centre's sales.
 * Returns { source, whole, ids }.
 */
function costCentersFor_(asset, t) {
  var own = splitIds_(asset.CostCenters);
  if (own.length) return { source: 'Asset', whole: false, ids: own };
  var loc = findBy_(t.Locations, 'LocationId', asset.LocationId);
  if (loc && loc.CostCenterId) return { source: 'Location', whole: false, ids: [String(loc.CostCenterId)] };
  var dep = findBy_(t.Departments, 'DepartmentId', asset.DepartmentId);
  if (dep && dep.CostAllocation === 'Selected cost centres' && splitIds_(dep.CostCenters).length) {
    return { source: 'Department', whole: false, ids: splitIds_(dep.CostCenters) };
  }
  return { source: dep ? 'Department' : 'Default', whole: true, ids: [] };
}

function listTable_(user, table) {
  requireAdmin_(user);
  var def = adminDef_(table);
  return { table: table, rows: readTable_(table).map(function (r) { return pick_(r, def); }) };
}

function saveRecord_(user, table, record, isNew) {
  requireAdmin_(user);
  var def = adminDef_(table);
  if (!record || typeof record !== 'object') throw appError_('INVALID', 'Nothing to save.');
  if ((table === 'Settings' || def.noAdd) && isNew) throw appError_('INVALID', 'This list cannot be added to from the app.');

  return withLock_(function () {
    var rows = readTableFromSheet_(table); // fresh read inside the lock, never the cache
    var keyName = def.key;
    var clean = validate_(def, record, rows, isNew);

    if (table === 'Users') guardUserChange_(user, clean, rows, isNew);
    if (table === 'Settings') guardSettingChange_(user, clean, rows);

    if (isNew) {
      if (def.prefix) clean[keyName] = nextId_(rows, keyName, def.prefix);
      if (!clean[keyName]) throw appError_('INVALID', 'Missing ' + keyName + '.');
      if (findBy_(rows, keyName, clean[keyName])) throw appError_('INVALID', 'That record already exists.');
      clean.UpdatedAt = now_();
      clean.UpdatedBy = user.Email;
      appendRow_(table, clean);
      audit_(user.Email, table, clean[keyName], 'create', '', '', JSON.stringify(pick_(clean, def)));
      return { record: pick_(clean, def) };
    }

    if (blankCell_(record[keyName]) || String(record[keyName]).trim() === '') {
      throw appError_('INVALID', 'This record has no ID. Refresh and try again.');
    }
    var existing = findBy_(rows, keyName, record[keyName]);
    if (!existing) throw appError_('NOT_FOUND', 'That record no longer exists. Refresh and try again.');
    var updated = {};
    var changes = [];
    def.fields.forEach(function (f) {
      if (f.readOnly || f.keyField) { updated[f.name] = existing[f.name]; return; }
      var oldV = normForCompare_(existing[f.name]);
      var newV = normForCompare_(clean[f.name]);
      updated[f.name] = clean[f.name];
      if (oldV !== newV) changes.push([f.name, oldV, newV]);
    });
    if (table === 'Settings') updated.Value = clean.Value;
    if (changes.length === 0) return { record: pick_(existing, def), unchanged: true };
    updated.UpdatedAt = now_();
    updated.UpdatedBy = user.Email;
    updateRow_(table, existing.__row, updated);
    changes.forEach(function (c) { audit_(user.Email, table, existing[keyName], 'update', c[0], c[1], c[2]); });
    return { record: pick_(updated, def) };
  });
}

/** Settings that shape every depreciation schedule cannot move once a month has been approved, and only Admin sets the cutover. */
function guardSettingChange_(actor, clean, rows) {
  var key = String(clean.Key || '');
  if (key !== 'CutoverDate' && key !== 'SalvageValue') return;
  var cur = findBy_(rows, 'Key', key);
  if (cur && String(cur.Value) === String(clean.Value)) return;
  if (key === 'CutoverDate' && actor.Role !== 'Admin') throw appError_('FORBIDDEN', 'Only a system admin can change the cutover date.');
  if (runsApproved_().length) throw appError_('INVALID', 'This cannot change once a month has been approved. Reopen the approved months first.');
}

function guardUserChange_(actor, clean, rows, isNew) {
  var target = isNew ? null : findBy_(rows, 'Email', clean.Email);
  var grantsAdmin = clean.Role === 'Admin';
  var touchesAdmin = target && target.Role === 'Admin';
  if ((grantsAdmin || touchesAdmin) && actor.Role !== 'Admin') {
    throw appError_('FORBIDDEN', 'Only a system admin can grant or change the Admin role.');
  }
  if (target && target.Email === actor.Email && actor.Role === 'Admin' &&
      (clean.Role !== 'Admin' || !truthy_(clean.Active))) {
    var otherAdmins = rows.filter(function (r) {
      return r.Email !== actor.Email && r.Role === 'Admin' && truthy_(r.Active);
    });
    if (otherAdmins.length === 0) throw appError_('INVALID', 'You are the only active admin. Add another admin first.');
  }
}

function auditFor_(user, table, id) {
  requireAdmin_(user);
  adminDef_(table);
  var rows = readTable_('AuditLog').filter(function (r) {
    return r.Table === table && String(r.RecordId) === String(id);
  });
  return { rows: rows.slice(-200).reverse().map(function (r) { return pick_(r, SCHEMA.AuditLog); }) };
}

function adminDef_(table) {
  var def = SCHEMA[table];
  if (!def || !def.admin) throw appError_('BAD_REQUEST', 'Unknown table.');
  return def;
}

// ---------------------------------------------------------------------------
// Assets, labels and the initial count
// ---------------------------------------------------------------------------

function labelPrefix_() { return String(setting_('LabelPrefix') || 'FL').trim().toUpperCase(); }
function countOpen_() { return truthy_(String(setting_('CountTeamOpen') || '').toUpperCase()); }
function setting_(key) {
  var row = findBy_(readTable_('Settings'), 'Key', key);
  return row ? row.Value : '';
}
function isFinance_(user) { return FINANCE_ROLES.indexOf(user.Role) !== -1; }
function canRegister_(user) {
  return ADMIN_ROLES.indexOf(user.Role) !== -1 || (user.Role === 'CountTeam' && countOpen_());
}

/** Codes look like FL-000123 for labelled assets and FLX-000123 for assets with no label. */
function parseCode_(code) {
  var c = String(code || '').trim().toUpperCase();
  var p = labelPrefix_();
  var m = c.match(new RegExp('^' + p + '(X?)-(\\d{6})$'));
  if (!m) return null;
  return { code: c, noLabel: m[1] === 'X', number: Number(m[2]) };
}

function isIssued_(num) {
  return readTable_('LabelBatches').some(function (b) { return num >= Number(b.FromNo) && num <= Number(b.ToNo); });
}

/** What the caller may see of an asset. Values and accounts only for finance roles. */
function assetView_(r, finance) {
  var out = {};
  SCHEMA.Assets.fields.forEach(function (f) {
    if (f.finance && !finance) return;
    out[f.name] = r[f.name] === undefined ? '' : r[f.name];
  });
  out.Photos = splitIds_(r.Photos);
  out.UpdatedAt = r.UpdatedAt || '';
  if (finance) out.depr = deprInfo_(r);
  return out;
}

function canSeeAsset_(user, asset) {
  if (isFinance_(user) || user.Role === 'CountTeam') return true;
  if (user.Role === 'Technician') return true;
  var mine = splitIds_(user.Locations);
  if (mine.indexOf(String(asset.LocationId)) !== -1) return true;
  // The receiving manager sees an asset on its way to them.
  return readTable_('Transfers').some(function (t) {
    return t.AssetCode === asset.AssetCode && t.Status === 'Awaiting receipt' && mine.indexOf(String(t.ToLocationId)) !== -1;
  });
}

function lookupAsset_(user, code) {
  var parsed = parseCode_(code);
  if (!parsed) return { status: 'invalid', code: String(code || '') };
  var asset = findBy_(readTable_('Assets'), 'AssetCode', parsed.code);
  if (asset) {
    if (!canSeeAsset_(user, asset)) return { status: 'elsewhere', code: parsed.code };
    return { status: 'registered', code: parsed.code, asset: assetView_(asset, isFinance_(user)),
      context: assetContext_(user, asset) };
  }
  if (parsed.noLabel || !isIssued_(parsed.number)) return { status: 'not_issued', code: parsed.code };
  return { status: 'unregistered', code: parsed.code, canRegister: canRegister_(user) };
}

function registerAsset_(user, code, input, photos, newMake) {
  if (!canRegister_(user)) {
    throw appError_('FORBIDDEN', user.Role === 'CountTeam'
      ? 'The count is closed. Ask accounting to open it.' : 'You cannot register assets.');
  }
  var parsed = parseCode_(code);
  if (!parsed || parsed.noLabel) throw appError_('INVALID', 'That is not a Foodlabs label.');
  if (!isIssued_(parsed.number)) throw appError_('INVALID', 'That label number was never printed.');
  if (!input || typeof input !== 'object') throw appError_('INVALID', 'Nothing to save.');
  if (!photos.length) throw appError_('INVALID', 'Add at least one photo of the asset.');
  if (photos.length > 4) throw appError_('INVALID', 'Up to 4 photos per asset.');

  return withLock_(function () {
    var rows = readTableFromSheet_('Assets');
    if (findBy_(rows, 'AssetCode', parsed.code)) throw appError_('INVALID', 'This label is already registered.');

    var rec = {};
    ['Name', 'CategoryId', 'TypeId', 'LocationId', 'DepartmentId', 'BrandId', 'MakeId', 'Model', 'SerialNo', 'Condition', 'Notes']
      .forEach(function (k) {
        var f = fieldOf_('Assets', k);
        rec[k] = coerce_(f, input[k]);
        if (f.required && rec[k] === '') throw appError_('INVALID', f.label + ' is required.');
      });
    if (newMake && !rec.MakeId) {
      if (!isFinance_(user)) throw appError_('FORBIDDEN', 'Only accounting can add a new make. Pick one from the list.');
      rec.MakeId = ensureMake_(user, newMake);
    }
    checkRefs_('Assets', rec);
    var type = findBy_(readTable_('Types'), 'TypeId', rec.TypeId);
    if (type && String(type.CategoryId) !== String(rec.CategoryId)) throw appError_('INVALID', 'That type belongs to another category.');

    rec.AssetCode = parsed.code;
    rec.Status = 'Under review';
    rec.RegisteredAt = now_();
    rec.RegisteredBy = user.Email;
    rec.Photos = savePhotos_(parsed.code, photos).join(',');
    rec.UpdatedAt = rec.RegisteredAt;
    rec.UpdatedBy = user.Email;
    appendRow_('Assets', rec);
    audit_(user.Email, 'Assets', parsed.code, 'create', '', '', 'registered at ' + rec.LocationId);
    return { asset: assetView_(rec, isFinance_(user)) };
  });
}

/** Accounting and Admin correct the descriptive details of an asset. Place, status and money have their own steps. */
function updateAsset_(user, code, input, photos) {
  requireAccounting_(user);
  var parsed = parseCode_(code);
  if (!parsed) throw appError_('INVALID', 'That is not an asset code.');
  return withLock_(function () {
    var a = findBy_(readTableFromSheet_('Assets'), 'AssetCode', parsed.code);
    if (!a) throw appError_('NOT_FOUND', 'Asset not found.');
    var rec = {};
    ['Name', 'CategoryId', 'TypeId', 'BrandId', 'MakeId', 'Model', 'SerialNo', 'Condition', 'Notes', 'LocationId', 'DepartmentId'].forEach(function (k) {
      if (input[k] === undefined) { rec[k] = a[k] === undefined ? '' : a[k]; return; }
      var f = fieldOf_('Assets', k);
      rec[k] = coerce_(f, input[k]);
      if (f.required && rec[k] === '') throw appError_('INVALID', f.label + ' is required.');
    });
    checkRefs_('Assets', rec);
    var type = findBy_(readTable_('Types'), 'TypeId', rec.TypeId);
    if (type && String(type.CategoryId) !== String(rec.CategoryId)) throw appError_('INVALID', 'That type belongs to another category.');
    if (String(rec.CategoryId) !== String(a.CategoryId) && a.Cost !== '' && Number(a.Cost) > 0 && runsApproved_().length) {
      throw appError_('INVALID', 'The category cannot change after a depreciation month was approved. Ask an admin to reopen the last month first.');
    }
    var upd = {}, changes = [];
    Object.keys(rec).forEach(function (k) {
      if (normForCompare_(a[k]) !== normForCompare_(rec[k])) { upd[k] = rec[k]; changes.push([k, a[k], rec[k]]); }
    });
    var existing = splitIds_(a.Photos);
    photos = photos || [];
    if (photos.length) {
      if (existing.length + photos.length > 6) throw appError_('INVALID', 'An asset can hold up to 6 photos. It has ' + existing.length + ' now.');
      upd.Photos = existing.concat(savePhotos_(a.AssetCode, photos, existing.length)).join(',');
      changes.push(['Photos', existing.length + ' photo(s)', (existing.length + photos.length) + ' photo(s)']);
    }
    if (!changes.length) return { asset: assetView_(a, true), context: assetContext_(user, a) };
    upd.UpdatedAt = now_(); upd.UpdatedBy = user.Email;
    updateRow_('Assets', a.__row, upd);
    changes.forEach(function (c) { audit_(user.Email, 'Assets', a.AssetCode, 'update', c[0], normForCompare_(c[1]), normForCompare_(c[2])); });
    var fresh = findBy_(readTableFromSheet_('Assets'), 'AssetCode', a.AssetCode);
    return { asset: assetView_(fresh, true), context: assetContext_(user, fresh) };
  });
}

function ensureMake_(user, name) {
  var clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  if (clean.length > 80) throw appError_('INVALID', 'Make name is too long.');
  var makes = readTableFromSheet_('Makes');
  var hit = findBy_(makes, 'Name', clean);
  if (hit) return hit.MakeId;
  var id = nextId_(makes, 'MakeId', 'MK');
  appendRow_('Makes', { MakeId: id, Name: coerce_({ type: 'text', label: 'Make' }, clean), Status: 'Approved',
    Active: true, UpdatedAt: now_(), UpdatedBy: user.Email });
  audit_(user.Email, 'Makes', id, 'create', '', '', clean);
  return id;
}

/** Accounting adds a make on the spot, from the registration form. */
function addMake_(user, name) {
  requireAccounting_(user);
  return withLock_(function () {
    var clean = String(name || '').trim().replace(/\s+/g, ' ');
    if (!clean) throw appError_('INVALID', 'Write the make name.');
    var id = ensureMake_(user, clean);
    var hit = findBy_(readTableFromSheet_('Makes'), 'MakeId', id);
    return { make: { id: id, name: hit ? hit.Name : clean } };
  });
}

/** Makes that the old register names clearly. Added once, on the first request after a deploy. */
var SEED_MAKES = ['Apple', 'Black+Decker', 'Brema', 'Breville', 'Brewista', 'Cooktek', 'Coreco', 'Cuisinart', 'Dell', 'Dexon', 'Domo', 'Gelmatic', 'HP',
  'Kenwood', 'Kent', 'Kuvings', 'Lenovo', 'LG', 'Mastercool', 'Panasonic', 'Philips', 'Ricoh', 'Russell Hobbs', 'Sage', 'Samsung',
  'Toddy', 'Vitamix', 'Vivo', 'Wansa', 'WMF', 'Xiaomi', 'Zebra', 'Zumex'];
function seedMakes_() {
  var rows = readTableFromSheet_('Makes');
  var have = {};
  rows.forEach(function (r) { have[String(r.Name).toLowerCase()] = true; });
  SEED_MAKES.forEach(function (n) {
    if (have[n.toLowerCase()]) return;
    var id = nextId_(rows, 'MakeId', 'MK');
    var rec = { MakeId: id, Name: n, Status: 'Approved', Active: true, UpdatedAt: now_(), UpdatedBy: 'setup' };
    appendRow_('Makes', rec);
    rows.push(rec);
  });
}

function fieldOf_(table, name) {
  return SCHEMA[table].fields.filter(function (f) { return f.name === name; })[0];
}

function checkRefs_(table, rec) {
  SCHEMA[table].fields.forEach(function (f) {
    if (f.type !== 'ref' || !rec[f.name]) return;
    var refDef = SCHEMA[f.table];
    if (!findBy_(readTable_(f.table), refDef.key, rec[f.name])) throw appError_('INVALID', f.label + ': unknown value.');
  });
}

// ----- Photos: kept private in the owner's Drive, served through the backend only

function photoFolder_() {
  var id = setting_('PhotoFolderId');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate below */ } }
  var folder = DriveApp.createFolder('Foodlabs Asset System — Photos');
  var row = findBy_(readTableFromSheet_('Settings'), 'Key', 'PhotoFolderId');
  if (row) updateRow_('Settings', row.__row, { Value: folder.getId(), UpdatedAt: now_(), UpdatedBy: 'system' });
  return folder;
}

function savePhotos_(code, photos, offset) {
  if (!photos.length) return [];
  if (photos.length > 6) throw appError_('INVALID', 'Up to 6 photos at a time.');
  var folder = photoFolder_();
  return photos.map(function (p, i) {
    var m = String(p || '').match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
    if (!m) throw appError_('INVALID', 'Photos must be JPEG, PNG or WebP images.');
    var bytes = Utilities.base64Decode(m[2]);
    if (bytes.length > 2500000) throw appError_('INVALID', 'A photo is too large.');
    var blob = Utilities.newBlob(bytes, 'image/' + m[1], code + '-' + (i + 1 + (offset || 0)) + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]));
    return folder.createFile(blob).getId();
  });
}

function photo_(user, code, fileId) {
  var asset = findBy_(readTable_('Assets'), 'AssetCode', String(code || '').toUpperCase());
  if (!asset || !canSeeAsset_(user, asset)) throw appError_('FORBIDDEN', 'You cannot see this asset.');
  if (splitIds_(asset.Photos).indexOf(String(fileId)) === -1) throw appError_('NOT_FOUND', 'Photo not found.');
  var file = DriveApp.getFileById(fileId);
  var blob = file.getBlob();
  return { dataUrl: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

// ----- Label stock

function createLabelBatch_(user, quantity, notes) {
  requireAdmin_(user);
  var q = Math.floor(Number(quantity));
  if (!(q >= 1 && q <= 2000)) throw appError_('INVALID', 'Print between 1 and 2000 labels at a time.');
  return withLock_(function () {
    var batches = readTableFromSheet_('LabelBatches');
    var last = batches.reduce(function (m, b) { return Math.max(m, Number(b.ToNo) || 0); }, 0);
    if (last + q > 999999) throw appError_('INVALID', 'Label numbers would run past 999999.');
    var batch = { BatchId: nextId_(batches, 'BatchId', 'LB'), FromNo: last + 1, ToNo: last + q, Quantity: q,
      Notes: coerce_({ type: 'text', label: 'Notes' }, notes || ''), UpdatedAt: now_(), UpdatedBy: user.Email };
    appendRow_('LabelBatches', batch);
    audit_(user.Email, 'LabelBatches', batch.BatchId, 'create', '', '', batch.FromNo + '-' + batch.ToNo);
    return { batch: pick_(batch, SCHEMA.LabelBatches), prefix: labelPrefix_() };
  });
}

function setCountWindow_(user, open) {
  requireAdmin_(user);
  return withLock_(function () {
    var row = findBy_(readTableFromSheet_('Settings'), 'Key', 'CountTeamOpen');
    var old = row.Value;
    updateRow_('Settings', row.__row, { Value: open ? 'TRUE' : 'FALSE', UpdatedAt: now_(), UpdatedBy: user.Email });
    audit_(user.Email, 'Settings', 'CountTeamOpen', 'update', 'Value', old, open ? 'TRUE' : 'FALSE');
    return { countTeamOpen: open };
  });
}

// ---------------------------------------------------------------------------
// Old register: import, matching, reconciliation (accounting only)
// ---------------------------------------------------------------------------

function requireAccounting_(user) {
  if (ADMIN_ROLES.indexOf(user.Role) === -1) throw appError_('FORBIDDEN', 'Only admin and accounting can do this.');
}

var LEGACY_NUMBERS = ['Cost', 'LifeMonths', 'MonthlyDepr', 'NbvSep2026', 'DeprOctDec2026', 'AccumDeprDec2026', 'NbvDec2026', 'RemainingMonths'];

function importLegacy_(user, rows) {
  requireAccounting_(user);
  if (!rows.length) throw appError_('INVALID', 'The file has no lines.');
  if (rows.length > 5000) throw appError_('INVALID', 'Too many lines in one file.');
  return withLock_(function () {
    var existing = readTableFromSheet_('LegacyLines');
    if (existing.some(function (r) { return r.MatchStatus && r.MatchStatus !== 'Unmatched'; })) {
      throw appError_('INVALID', 'Matching has started. The old register cannot be replaced now.');
    }
    var ids = {};
    var clean = rows.map(function (r, i) {
      var o = {};
      SCHEMA.LegacyLines.fields.forEach(function (f) {
        var v = r[f.name];
        if (LEGACY_NUMBERS.indexOf(f.name) !== -1) {
          o[f.name] = v === '' || v === null || v === undefined ? '' : Number(v);
          if (o[f.name] !== '' && !isFinite(o[f.name])) throw appError_('INVALID', 'Line ' + (i + 2) + ': ' + f.name + ' is not a number.');
        } else {
          o[f.name] = coerce_({ type: 'text', label: f.name }, v === undefined ? '' : v);
        }
      });
      if (!o.LineId) throw appError_('INVALID', 'Line ' + (i + 2) + ' has no LineId.');
      if (ids[o.LineId]) throw appError_('INVALID', 'LineId ' + o.LineId + ' appears twice.');
      ids[o.LineId] = true;
      o.MatchStatus = 'Unmatched'; o.MatchedAssets = ''; o.MatchNote = '';
      return o;
    });
    var sh = sheet_('LegacyLines');
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
    var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    sh.getRange(2, 1, clean.length, headers.length).setValues(clean.map(function (o) {
      return headers.map(function (h) { return o[h] === undefined ? '' : o[h]; });
    }));
    invalidate_('LegacyLines');
    audit_(user.Email, 'LegacyLines', '*', 'import', '', '', clean.length + ' lines');
    return { count: clean.length, legacy: clean };
  });
}

/**
 * Links one old-register line to one or more counted assets. Each allocation names an asset
 * and its share of cost and accumulated depreciation; shares must add up to the line.
 */
function matchAssets_(user, lineId, allocations) {
  requireAccounting_(user);
  if (!allocations.length) throw appError_('INVALID', 'Choose at least one asset.');
  return withLock_(function () {
    var lines = readTableFromSheet_('LegacyLines');
    var line = findBy_(lines, 'LineId', lineId);
    if (!line) throw appError_('NOT_FOUND', 'That old-register line was not found.');
    if (line.MatchStatus === 'Matched') throw appError_('INVALID', 'That line is already matched. Undo it first.');
    var assets = readTableFromSheet_('Assets');
    var lineCost = Number(line.Cost) || 0, lineAccum = Number(line.AccumDeprDec2026) || 0;
    var sumCost = 0, sumAccum = 0;
    var targets = allocations.map(function (a) {
      var asset = findBy_(assets, 'AssetCode', a.code);
      if (!asset) throw appError_('NOT_FOUND', 'Asset ' + a.code + ' was not found.');
      if (asset.Status !== 'Under review') throw appError_('INVALID', 'Asset ' + a.code + ' is already matched.');
      var cost = round3_(Number(a.cost)), accum = round3_(Number(a.accum));
      if (!isFinite(cost) || !isFinite(accum) || cost < 0 || accum < 0 || accum > cost + 0.0005) {
        throw appError_('INVALID', 'Check the amounts for ' + a.code + '.');
      }
      sumCost += cost; sumAccum += accum;
      return { asset: asset, cost: cost, accum: accum };
    });
    if (Math.abs(sumCost - lineCost) > 0.0015 || Math.abs(sumAccum - lineAccum) > 0.0015) {
      throw appError_('INVALID', 'The shares must add up to the line: cost ' + lineCost.toFixed(3) + ', accumulated ' + lineAccum.toFixed(3) + '.');
    }
    var stamp = now_();
    targets.forEach(function (t) {
      var upd = {
        LegacyLineIds: line.LineId, PurchaseDate: line.PurchaseDate, Cost: t.cost, OpeningAccumDepr: t.accum,
        LifeMonths: line.LifeMonths, RemainingMonths: line.RemainingMonths, Status: 'Active',
        MatchedAt: stamp, MatchedBy: user.Email, UpdatedAt: stamp, UpdatedBy: user.Email
      };
      updateRow_('Assets', t.asset.__row, upd);
      audit_(user.Email, 'Assets', t.asset.AssetCode, 'match', 'LegacyLineIds', '', line.LineId + ' cost ' + t.cost + ' accum ' + t.accum);
    });
    updateRow_('LegacyLines', line.__row, { MatchStatus: 'Matched', MatchedAssets: targets.map(function (t) { return t.asset.AssetCode; }).join(',') });
    audit_(user.Email, 'LegacyLines', line.LineId, 'match', 'MatchedAssets', '', targets.map(function (t) { return t.asset.AssetCode; }).join(','));
    return financeSnapshot_();
  });
}

function unmatchLine_(user, lineId) {
  requireAccounting_(user);
  return withLock_(function () {
    var lines = readTableFromSheet_('LegacyLines');
    var line = findBy_(lines, 'LineId', lineId);
    if (!line) throw appError_('NOT_FOUND', 'That old-register line was not found.');
    var assets = readTableFromSheet_('Assets');
    splitIds_(line.MatchedAssets).forEach(function (code) {
      var a = findBy_(assets, 'AssetCode', code);
      if (!a) return;
      var noLabel = parseCode_(code) && parseCode_(code).noLabel;
      updateRow_('Assets', a.__row, {
        LegacyLineIds: '', PurchaseDate: '', Cost: '', OpeningAccumDepr: '', LifeMonths: '', RemainingMonths: '',
        Status: noLabel ? 'Disposed' : 'Under review', MatchedAt: '', MatchedBy: '', UpdatedAt: now_(), UpdatedBy: user.Email
      });
      audit_(user.Email, 'Assets', code, 'unmatch', 'LegacyLineIds', line.LineId, '');
    });
    updateRow_('LegacyLines', line.__row, { MatchStatus: 'Unmatched', MatchedAssets: '', MatchNote: '' });
    audit_(user.Email, 'LegacyLines', line.LineId, 'unmatch', 'MatchStatus', line.MatchStatus, 'Unmatched');
    return financeSnapshot_();
  });
}

function markLine_(user, lineId, status, note) {
  requireAccounting_(user);
  if (status !== 'Not found' && status !== 'Unmatched') throw appError_('INVALID', 'Unknown status.');
  return withLock_(function () {
    var line = findBy_(readTableFromSheet_('LegacyLines'), 'LineId', lineId);
    if (!line) throw appError_('NOT_FOUND', 'That old-register line was not found.');
    if (line.MatchStatus === 'Matched') throw appError_('INVALID', 'Undo the match first.');
    var n = coerce_({ type: 'text', label: 'Note' }, note || '');
    updateRow_('LegacyLines', line.__row, { MatchStatus: status, MatchNote: n });
    audit_(user.Email, 'LegacyLines', lineId, 'update', 'MatchStatus', line.MatchStatus, status + (n ? ' — ' + n : ''));
    return financeSnapshot_();
  });
}

/** Records an asset with no label (fit-out, software, rights) straight from an old-register line. */
function createFromLine_(user, lineId, input) {
  requireAccounting_(user);
  return withLock_(function () {
    var line = findBy_(readTableFromSheet_('LegacyLines'), 'LineId', lineId);
    if (!line) throw appError_('NOT_FOUND', 'That old-register line was not found.');
    if (line.MatchStatus === 'Matched') throw appError_('INVALID', 'That line is already matched.');
    var cat = findBy_(readTable_('Categories'), 'CategoryId', input.CategoryId);
    if (!cat) throw appError_('INVALID', 'Choose a category.');
    if (!findBy_(readTable_('Locations'), 'LocationId', input.LocationId)) throw appError_('INVALID', 'Choose a location.');
    var assets = readTableFromSheet_('Assets');
    var p = labelPrefix_() + 'X-';
    var max = 0;
    assets.forEach(function (a) { var m = String(a.AssetCode).match(new RegExp('^' + p + '(\\d{6})$')); if (m) max = Math.max(max, Number(m[1])); });
    var code = p + pad_(max + 1, 6);
    var stamp = now_();
    var rec = {
      AssetCode: code, Name: coerce_({ type: 'text', label: 'Name' }, input.Name || line.Name), CategoryId: cat.CategoryId,
      TypeId: input.TypeId || '', LocationId: input.LocationId, DepartmentId: input.DepartmentId || '', BrandId: input.BrandId || '',
      Condition: 'Used', Status: 'Active', Notes: 'No label · from ' + line.LineId, RegisteredAt: stamp, RegisteredBy: user.Email,
      LegacyLineIds: line.LineId, PurchaseDate: line.PurchaseDate, Cost: line.Cost, OpeningAccumDepr: line.AccumDeprDec2026,
      LifeMonths: line.LifeMonths, RemainingMonths: line.RemainingMonths, MatchedAt: stamp, MatchedBy: user.Email,
      UpdatedAt: stamp, UpdatedBy: user.Email
    };
    appendRow_('Assets', rec);
    updateRow_('LegacyLines', line.__row, { MatchStatus: 'Matched', MatchedAssets: code });
    audit_(user.Email, 'Assets', code, 'create', '', '', 'no-label asset from ' + line.LineId);
    return financeSnapshot_();
  });
}

/**
 * Accounting records a new asset that cannot carry a label (a fixed camera, a built-in sink).
 * Gets a code FLX-…, depreciates from the month after purchase, is not part of a stock count.
 * Assets bought before the cut-over come from the old register, not from here.
 */
function createNoLabel_(user, input, photos) {
  requireAccounting_(user);
  if (!input || typeof input !== 'object') throw appError_('INVALID', 'Nothing to save.');
  return withLock_(function () {
    var rec = {};
    ['Name', 'CategoryId', 'TypeId', 'LocationId', 'DepartmentId', 'BrandId', 'Supplier', 'InvoiceNo', 'Notes'].forEach(function (k) {
      var f = fieldOf_('Assets', k);
      rec[k] = coerce_(f, input[k]);
      if (f.required && rec[k] === '') throw appError_('INVALID', f.label + ' is required.');
    });
    if (rec.Name === '') throw appError_('INVALID', 'Name is required.');
    checkRefs_('Assets', rec);
    var cat = findBy_(readTable_('Categories'), 'CategoryId', rec.CategoryId);
    if (!cat) throw appError_('INVALID', 'Choose a category.');
    if (!rec.LocationId) throw appError_('INVALID', 'Choose a location.');
    var type = rec.TypeId ? findBy_(readTable_('Types'), 'TypeId', rec.TypeId) : null;
    if (type && String(type.CategoryId) !== String(rec.CategoryId)) throw appError_('INVALID', 'That type belongs to another category.');
    // An old asset that is in the old register but not yet matched: recorded now, linked to its line later in Matching.
    var pending = input.Pending === true || input.Pending === 'true';
    var date = '', cost = 0, life = '';
    if (pending) {
      photos = photos || [];
      if (!photos.length) throw appError_('INVALID', 'Add at least one photo of the asset.');
      if (photos.length > 6) throw appError_('INVALID', 'Up to 6 photos.');
    } else {
      date = String(input.PurchaseDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw appError_('INVALID', 'Enter the purchase date as YYYY-MM-DD.');
      cost = Number(input.Cost);
      if (!(cost > 0)) throw appError_('INVALID', 'Enter the cost.');
      life = input.LifeMonths === '' || input.LifeMonths === undefined || input.LifeMonths === null ? Number(cat.UsefulLifeMonths) : Number(input.LifeMonths);
      if (!(life >= 1) || Math.floor(life) !== life) throw appError_('INVALID', 'Enter the useful life in months, or set it on the category.');
      var pdIdx = monthIdx_(date.slice(0, 7));
      if (isNaN(pdIdx)) throw appError_('INVALID', 'The purchase date is not valid.');
      if (pdIdx < monthIdx_(cutoverMonth_())) {
        throw appError_('INVALID', 'Assets bought before ' + cutoverMonth_() + ' come from the old register. Use Matching.');
      }
      var runs = runsApproved_();
      if (runs.length && pdIdx + 1 <= monthIdx_(runs[runs.length - 1].Period)) {
        throw appError_('INVALID', 'Depreciation of ' + monthStr_(pdIdx + 1) + ' is already approved. Reopen the month first, or use a later purchase date.');
      }
    }
    var assets = readTableFromSheet_('Assets');
    var pre = labelPrefix_() + 'X-';
    var max = 0;
    assets.forEach(function (a) { var m = String(a.AssetCode).match(new RegExp('^' + pre + '(\\d{6})$')); if (m) max = Math.max(max, Number(m[1])); });
    var code = pre + pad_(max + 1, 6);
    var stamp = now_();
    rec.AssetCode = code;
    rec.Condition = pending ? 'Used' : 'New';
    rec.Notes = ('No label' + (pending ? ' · waiting to match the old register' : '') + (rec.Notes ? ' · ' + rec.Notes : ''));
    rec.RegisteredAt = stamp; rec.RegisteredBy = user.Email;
    rec.UpdatedAt = stamp; rec.UpdatedBy = user.Email;
    if (pending) {
      rec.Status = 'Under review';
      rec.Photos = savePhotos_(code, photos).join(',');
    } else {
      rec.Status = 'Active';
      rec.MatchedAt = stamp; rec.MatchedBy = user.Email;
      rec.PurchaseDate = date; rec.Cost = round3_(cost); rec.LifeMonths = life;
    }
    appendRow_('Assets', rec);
    audit_(user.Email, 'Assets', code, 'create', '', '', pending ? 'no-label asset, old register, waiting to match' : 'no-label asset, new purchase');
    return { code: code, snapshot: financeSnapshot_() };
  });
}

/** Accounting fills or corrects the money side of an asset (e.g. a counted asset with no old line). */
function setFinance_(user, code, values) {
  requireAccounting_(user);
  return withLock_(function () {
    var assets = readTableFromSheet_('Assets');
    var a = findBy_(assets, 'AssetCode', String(code || '').toUpperCase());
    if (!a) throw appError_('NOT_FOUND', 'Asset not found.');
    var upd = {}, changes = [];
    ['PurchaseDate', 'Cost', 'OpeningAccumDepr', 'LifeMonths', 'RemainingMonths', 'Supplier', 'InvoiceNo', 'CostCenters'].forEach(function (k) {
      if (values[k] === undefined) return;
      var f = fieldOf_('Assets', k);
      var v = coerce_(f, values[k]);
      if (k === 'CostCenters') {
        var known = readTable_('CostCenters').map(function (c) { return String(c.CostCenterId); });
        splitIds_(v).forEach(function (id) { if (known.indexOf(id) === -1) throw appError_('INVALID', 'Unknown cost centre ' + id + '.'); });
      }
      if (k === 'PurchaseDate' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw appError_('INVALID', 'Purchase date must be YYYY-MM-DD.');
      if (normForCompare_(a[k]) !== normForCompare_(v)) { upd[k] = v; changes.push([k, a[k], v]); }
    });
    var cost = upd.Cost !== undefined ? upd.Cost : a.Cost;
    var accum = upd.OpeningAccumDepr !== undefined ? upd.OpeningAccumDepr : a.OpeningAccumDepr;
    if (cost !== '' && accum !== '' && Number(accum) > Number(cost) + 0.0005) throw appError_('INVALID', 'Accumulated depreciation cannot exceed cost.');
    if (values.activate === true) {
      if (cost === '' || Number(cost) <= 0) throw appError_('INVALID', 'Enter the cost before confirming.');
      if (a.Status === 'Under review') { upd.Status = 'Active'; changes.push(['Status', a.Status, 'Active']); upd.MatchedAt = now_(); upd.MatchedBy = user.Email; }
    }
    if (!changes.length) return financeSnapshot_();
    upd.UpdatedAt = now_(); upd.UpdatedBy = user.Email;
    updateRow_('Assets', a.__row, upd);
    changes.forEach(function (c) { audit_(user.Email, 'Assets', a.AssetCode, 'update', c[0], normForCompare_(c[1]), normForCompare_(c[2])); });
    return financeSnapshot_();
  });
}

function financeSnapshot_() {
  return {
    assets: readTableFromSheet_('Assets').map(function (r) { return assetView_(r, true); }),
    legacy: readTableFromSheet_('LegacyLines').map(function (r) { return pick_(r, SCHEMA.LegacyLines); })
  };
}

/** App totals by Xero account against the balances accounting enters from Xero. */
function recon_(user) {
  requireAccounting_(user);
  var cats = readTable_('Categories');
  var catBy = {};
  cats.forEach(function (c) { catBy[c.CategoryId] = c; });
  var totals = {};
  function add(acct, kind, amount, code) {
    var key = acct || (kind === 'cost' ? '(category has no asset account)' : '(category has no accumulated depreciation account)');
    var t = totals[key] || (totals[key] = { account: key, cost: 0, accum: 0, assets: 0, kinds: {} });
    t[kind] += amount; t.kinds[kind] = true; if (kind === 'cost') t.assets += 1;
  }
  var underReview = 0;
  readTable_('Assets').forEach(function (a) {
    if (a.Status === 'Disposed') return;
    if (a.Status === 'Under review') { underReview += 1; return; }
    var c = catBy[a.CategoryId] || {};
    add(c.AssetAccount, 'cost', Number(a.Cost) || 0, a.AssetCode);
    add(c.AccumDeprAccount, 'accum', Number(a.OpeningAccumDepr) || 0, a.AssetCode);
  });
  var xero = {};
  readTable_('XeroBalances').forEach(function (x) { xero[x.Account] = Number(x.Balance) || 0; });
  var accounts = Object.keys(totals).concat(Object.keys(xero).filter(function (k) { return !totals[k]; }));
  var rows = accounts.sort().map(function (k) {
    var t = totals[k] || { cost: 0, accum: 0, assets: 0, kinds: {} };
    var app = round3_(t.kinds.accum && !t.kinds.cost ? -t.accum : t.cost - (t.kinds.cost && t.kinds.accum ? t.accum : 0));
    var hasX = Object.prototype.hasOwnProperty.call(xero, k);
    return { account: k, app: app, xero: hasX ? round3_(xero[k]) : null, difference: hasX ? round3_(app - xero[k]) : null, assets: t.assets };
  });
  var legacy = readTable_('LegacyLines');
  function sumLines(status) {
    return legacy.filter(function (l) { return l.MatchStatus === status; }).reduce(function (s, l) {
      s.lines += 1; s.cost += Number(l.Cost) || 0; s.accum += Number(l.AccumDeprDec2026) || 0; s.nbv += Number(l.NbvDec2026) || 0; return s;
    }, { lines: 0, cost: 0, accum: 0, nbv: 0 });
  }
  return { rows: rows, unmatched: sumLines('Unmatched'), notFound: sumLines('Not found'), underReview: underReview,
    note: 'Accumulated depreciation is shown as a negative balance, as in Xero.' };
}

function round3_(n) { return Math.round(Number(n) * 1000) / 1000; }

// ===========================================================================
// Phase 3: operations — maintenance, transfers, stock counts, notifications
// ===========================================================================

function isAdmin_(user) { return ADMIN_ROLES.indexOf(user.Role) !== -1; }
function myLocations_(user) { return splitIds_(user.Locations); }
function locName_(id) {
  var brandNames = {};
  readTable_('Brands').forEach(function (b) { brandNames[b.BrandId] = b.Name; });
  var l = findBy_(readTable_('Locations'), 'LocationId', id);
  return l ? locationLabel_(l, brandNames) : String(id || '');
}
function assetByCode_(code) {
  return findBy_(readTable_('Assets'), 'AssetCode', String(code || '').trim().toUpperCase());
}
function userName_(email) {
  var u = findBy_(readTable_('Users'), 'Email', email);
  return u ? String(u.Name || u.Email) : String(email || '');
}
/** Managers act on assets of their own locations; admin and accounting on all. */
function canActOnAsset_(user, asset) {
  if (isAdmin_(user)) return true;
  return user.Role === 'Manager' && myLocations_(user).indexOf(String(asset.LocationId)) !== -1;
}
function longText_(label, v, max) {
  v = String(v === undefined || v === null ? '' : v).trim();
  if (v.length > (max || 1000)) throw appError_('INVALID', label + ' is too long.');
  if (/^[=+\-@]/.test(v)) v = "'" + v;
  return v;
}
function addCode_(list, code) {
  var arr = splitIds_(list);
  if (arr.indexOf(code) === -1) arr.push(code);
  return arr.join(',');
}

// ----- Notifications (in-app bell; e-mail comes with the scheduled jobs)

function notify_(emails, text, link, event) {
  var seen = {};
  var mail = event ? emailOn_(event) : false;
  (Array.isArray(emails) ? emails : [emails]).forEach(function (e) {
    e = String(e || '').toLowerCase();
    if (!e || seen[e]) return;
    seen[e] = true;
    var rows = readTableFromSheet_('Notifications');
    appendRow_('Notifications', { NoticeId: nextId_(rows, 'NoticeId', 'N'), User: e, Text: String(text).slice(0, 300),
      Link: link || '', CreatedAt: now_(), ReadAt: '' });
    if (mail) sendMail_(e, text, link);
  });
}
function emailOn_(event) {
  var row = findBy_(readTable_('NotificationTypes'), 'Event', event);
  return !!row && truthy_(row.Email);
}
/** E-mail for the alerts switched on in admin. A failure (quota, permission) never stops the action itself. */
function sendMail_(to, text, link) {
  try {
    var url = String(setting_('AppUrl') || 'https://foodlabs-assets.github.io/foodlabs-asset-system/') + (link || '');
    MailApp.sendEmail({
      to: to,
      subject: 'Foodlabs Assets: ' + String(text).slice(0, 90),
      body: text + '\n\nOpen in the app: ' + url + '\n\nThis is an automatic message from the Foodlabs asset system.',
      htmlBody: '<p style="font-family:Arial,sans-serif;font-size:14px">' + htmlEsc_(text) + '</p>' +
        '<p><a href="' + htmlEsc_(url) + '" style="background:#0f5e4b;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none;font-family:Arial,sans-serif;font-size:14px">Open in the app</a></p>' +
        '<p style="font-family:Arial,sans-serif;font-size:12px;color:#777">Automatic message from the Foodlabs asset system.</p>',
      name: 'Foodlabs Assets'
    });
  } catch (err) {
    console.error('Mail to ' + to + ' failed: ' + (err && err.message || err));
  }
}
function htmlEsc_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}
function usersWithRole_(roles) {
  return readTable_('Users').filter(function (u) { return roles.indexOf(u.Role) !== -1 && truthy_(u.Active); })
    .map(function (u) { return u.Email; });
}
function managersOf_(locationId) {
  return readTable_('Users').filter(function (u) {
    return u.Role === 'Manager' && truthy_(u.Active) && splitIds_(u.Locations).indexOf(String(locationId)) !== -1;
  }).map(function (u) { return u.Email; });
}
function notices_(user) {
  var mine = readTable_('Notifications').filter(function (n) { return String(n.User).toLowerCase() === user.Email; });
  var unread = mine.filter(function (n) { return !n.ReadAt; }).length;
  return { unread: unread, items: mine.slice(-30).reverse().map(function (n) {
    return { id: n.NoticeId, text: n.Text, link: n.Link, at: n.CreatedAt, read: !!n.ReadAt };
  }) };
}
function readNotices_(user, ids) {
  return withLock_(function () {
    var rows = readTableFromSheet_('Notifications');
    var all = ids === 'all' || (Array.isArray(ids) && ids.length === 0);
    var hit = rows.filter(function (n) {
      return String(n.User).toLowerCase() === user.Email && !n.ReadAt && (all || ids.indexOf(n.NoticeId) !== -1);
    }).map(function (n) { return n.__row; });
    setColumns_('Notifications', hit, { ReadAt: now_() });
    return notices_(user);
  });
}

// ----- Search: code, name, serial number, request or transfer number

function search_(user, q) {
  q = String(q || '').trim().slice(0, 100);
  if (q.length < 2) return { assets: [], requests: [], transfers: [] };
  var lq = q.toLowerCase();
  var fin = isFinance_(user);
  var assets = readTable_('Assets').filter(function (a) {
    return canSeeAsset_(user, a) && [a.AssetCode, a.Name, a.SerialNo, a.Model].some(function (v) {
      return String(v || '').toLowerCase().indexOf(lq) !== -1;
    });
  }).slice(0, 30).map(function (a) {
    return { code: a.AssetCode, name: a.Name, location: locName_(a.LocationId), status: a.Status, serial: a.SerialNo };
  });
  var requests = readTable_('Maintenance').filter(function (r) {
    return String(r.RequestId).toLowerCase() === lq && canSeeRequest_(user, r);
  }).map(function (r) { return maintenanceView_(r, fin); });
  var transfers = readTable_('Transfers').filter(function (t) {
    return String(t.TransferId).toLowerCase() === lq && canSeeTransfer_(user, t);
  }).map(transferView_);
  return { assets: assets, requests: requests, transfers: transfers };
}

// ----- What is waiting for this user (home page)

function work_(user) {
  var fin = isFinance_(user);
  var mine = myLocations_(user);
  var reqs = readTable_('Maintenance');
  var trs = readTable_('Transfers');
  var out = { maintenance: [], transfers: [], counts: [], missing: [] };
  var open = ['Open', 'In progress', 'Work done'];
  reqs.forEach(function (r) {
    if (open.indexOf(r.Status) === -1) return;
    var take = false;
    if (user.Role === 'Technician') take = String(r.Technician).toLowerCase() === user.Email && r.Status !== 'Work done';
    else if (isAdmin_(user)) take = true;
    else if (isBackup_(user)) take = true;
    else if (user.Role === 'Manager') take = mine.indexOf(String(r.LocationId)) !== -1;
    else if (user.Role === 'Management') take = true;
    if (take) out.maintenance.push(maintenanceView_(r, fin));
  });
  trs.forEach(function (t) {
    if (t.Status !== 'Awaiting receipt') return;
    if (canSeeTransfer_(user, t)) out.transfers.push(transferView_(t));
  });
  readTable_('Counts').forEach(function (c) {
    if (c.Status !== 'Open') return;
    if (isAdmin_(user) || c.StartedBy === user.Email || mine.indexOf(String(c.LocationId)) !== -1) out.counts.push(countView_(c, false));
  });
  readTable_('Assets').forEach(function (a) {
    if (a.Status !== 'Missing') return;
    if (isFinance_(user) || isAdmin_(user) || mine.indexOf(String(a.LocationId)) !== -1) {
      out.missing.push({ code: a.AssetCode, name: a.Name, location: locName_(a.LocationId), since: a.MissingSince || '', count: a.MissingCount || '' });
    }
  });
  if (isAdmin_(user)) out.disposals = readTable_('Disposals').filter(function (d) { return d.Status === 'Requested'; }).map(function (d) { return disposalView_(d, true); });
  out.maintenance.reverse(); out.transfers.reverse();
  return out;
}

/** Open maintenance and pending transfer for the asset card. */
function assetContext_(user, asset) {
  var fin = isFinance_(user);
  var reqs = readTable_('Maintenance').filter(function (r) { return r.AssetCode === asset.AssetCode; });
  var openReq = reqs.filter(function (r) { return ['Open', 'In progress', 'Work done'].indexOf(r.Status) !== -1; })
    .map(function (r) { return maintenanceView_(r, fin); });
  var tr = readTable_('Transfers').filter(function (t) { return t.AssetCode === asset.AssetCode && t.Status === 'Awaiting receipt'; })[0];
  var mine = myLocations_(user);
  var ctx = {
    openRequests: openReq,
    history: reqs.filter(function (r) { return r.Status === 'Closed'; }).slice(-10).reverse().map(function (r) { return maintenanceView_(r, fin); }),
    transfer: tr ? transferView_(tr) : null,
    canRequestMaintenance: asset.Status !== 'Disposed' && asset.Status !== 'Missing' && canActOnAsset_(user, asset),
    canEditWarranty: user.Role === 'Accounting' || user.Role === 'Admin',
    canEditAsset: user.Role === 'Accounting' || user.Role === 'Admin',
    canRequestDisposal: ['Active', 'In maintenance', 'Missing'].indexOf(asset.Status) !== -1 && canActOnAsset_(user, asset) && !isAdmin_(user)
      && !readTable_('Disposals').some(function (d) { return d.AssetCode === asset.AssetCode && d.Status === 'Requested'; }),
    canDispose: ['Active', 'In maintenance', 'Missing'].indexOf(asset.Status) !== -1 && isAdmin_(user),
    canChangeLife: user.Role === 'Admin' && ['Disposed', 'Under review'].indexOf(asset.Status) === -1,
    openDisposal: (function () { var d = readTable_('Disposals').filter(function (x) { return x.AssetCode === asset.AssetCode && x.Status === 'Requested'; })[0]; return d ? disposalView_(d, fin) : null; })(),
    canMarkFound: asset.Status === 'Missing' && (canActOnAsset_(user, asset) || user.Role === 'CountTeam'),
    canTransfer: !tr && (asset.Status === 'Active' || asset.Status === 'In maintenance') && canActOnAsset_(user, asset),
    canReceive: !!tr && (isAdmin_(user) || mine.indexOf(String(tr.ToLocationId)) !== -1),
    canCancelTransfer: !!tr && (isAdmin_(user) || tr.RequestedBy === user.Email),
    nextService: nextServiceDue_(asset),
    maintenanceCost: fin ? round3_(reqs.reduce(function (s, r) { return s + (r.Status === 'Closed' ? Number(r.Cost) || 0 : 0); }, 0)) : null
  };
  return ctx;
}

// ----- Maintenance

function canSeeRequest_(user, r) {
  if (isFinance_(user) || isBackup_(user)) return true;
  if (user.Role === 'Technician') return String(r.Technician).toLowerCase() === user.Email;
  if (r.RequestedBy === user.Email) return true;
  return myLocations_(user).indexOf(String(r.LocationId)) !== -1;
}
function maintenanceView_(r, finance) {
  var out = {};
  SCHEMA.Maintenance.fields.forEach(function (f) {
    if (f.finance && !finance) return;
    out[f.name] = r[f.name] === undefined ? '' : r[f.name];
  });
  out.Photos = splitIds_(r.Photos);
  if (finance) out.InvoiceFiles = splitIds_(r.InvoiceFiles);
  var a = assetByCode_(r.AssetCode);
  out.AssetName = a ? a.Name : '';
  out.LocationName = locName_(r.LocationId);
  out.TechnicianName = r.Technician ? userName_(r.Technician) : '';
  out.RequestedByName = userName_(r.RequestedBy);
  return out;
}
/** The company technician: the active user with the Technician role (the first, if there are several). */
function defaultTechnician_() {
  var t = readTable_('Users').filter(function (u) { return u.Role === 'Technician' && truthy_(u.Active); })[0];
  return t ? String(t.Email).toLowerCase() : '';
}
/** People who take requests when there is no technician (area manager, operations manager). */
function maintenanceBackups_() {
  return readTable_('Users').filter(function (u) { return truthy_(u.MaintenanceBackup) && truthy_(u.Active); })
    .map(function (u) { return String(u.Email).toLowerCase(); });
}
function isBackup_(user) { return truthy_(user.MaintenanceBackup); }
function checkTechnician_(email) {
  email = String(email || '').trim().toLowerCase();
  if (!email) return '';
  var u = findBy_(readTable_('Users'), 'Email', email);
  if (!u || u.Role !== 'Technician' || !truthy_(u.Active)) throw appError_('INVALID', 'Pick a technician from the list.');
  return email;
}
function savePrivateFiles_(prefix, files, allowPdf) {
  if (!files.length) return [];
  if (files.length > 4) throw appError_('INVALID', 'Up to 4 files at a time.');
  var folder = photoFolder_();
  return files.map(function (p, i) {
    var m = String(p || '').match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,(.+)$/);
    if (!m || (!allowPdf && m[1] === 'application/pdf')) throw appError_('INVALID', allowPdf ? 'Attach PDF or image files.' : 'Photos must be JPEG, PNG or WebP images.');
    var bytes = Utilities.base64Decode(m[2]);
    if (bytes.length > 4000000) throw appError_('INVALID', 'A file is too large (4 MB at most).');
    var ext = m[1] === 'application/pdf' ? 'pdf' : m[1] === 'image/jpeg' ? 'jpg' : m[1].split('/')[1];
    return folder.createFile(Utilities.newBlob(bytes, m[1], prefix + '-' + (i + 1) + '.' + ext)).getId();
  });
}

function requestMaintenance_(user, code, input, photos) {
  var asset = assetByCode_(code);
  if (!asset) throw appError_('NOT_FOUND', 'Asset not found.');
  if (!canActOnAsset_(user, asset)) throw appError_('FORBIDDEN', 'You can request maintenance only for assets of your locations.');
  if (asset.Status === 'Disposed') throw appError_('INVALID', 'This asset is disposed.');
  if (asset.Status === 'Missing') throw appError_('INVALID', 'This asset is marked missing. Mark it found first.');
  var types = String(setting_('MaintenanceTypes') || '').split(',').map(function (x) { return x.trim(); }).filter(String);
  var type = longText_('Type', input.Type, 60);
  if (types.length && types.indexOf(type) === -1) throw appError_('INVALID', 'Choose the type from the list.');
  var desc = longText_('Description', input.Description, 1000);
  if (!desc) throw appError_('INVALID', 'Describe the problem.');
  var priority = MR_PRIORITIES.indexOf(input.Priority) !== -1 ? input.Priority : 'Normal';
  var tech = input.Technician ? checkTechnician_(input.Technician) : defaultTechnician_();
  if (photos.length > 4) throw appError_('INVALID', 'Up to 4 photos.');
  return withLock_(function () {
    var rows = readTableFromSheet_('Maintenance');
    var id = nextId_(rows, 'RequestId', 'MR');
    var rec = { RequestId: id, AssetCode: asset.AssetCode, LocationId: asset.LocationId, Type: type, Priority: priority,
      Description: desc, Photos: savePrivateFiles_(id, photos, false).join(','), Technician: tech, Status: 'Open',
      RequestedAt: now_(), RequestedBy: user.Email, UpdatedAt: now_(), UpdatedBy: user.Email };
    appendRow_('Maintenance', rec);
    audit_(user.Email, 'Maintenance', id, 'create', '', '', asset.AssetCode + ' ' + type);
    // Preventive work does not take the asset out of service; a breakdown does.
    if (type !== PREVENTIVE) setAssetStatus_(user, asset.AssetCode, 'In maintenance', id);
    var link = '#/maintenance/' + id;
    var what = id + ': ' + asset.Name + ' at ' + locName_(asset.LocationId) + (priority === 'Urgent' ? ' (urgent)' : '');
    if (tech) notify_(tech, 'New maintenance request ' + what, link, 'MaintenanceNew');
    else {
      var backups = maintenanceBackups_();
      notify_(backups.length ? backups : usersWithRole_(['Admin']), 'New maintenance request ' + what + ' (no technician): please arrange it.', link, 'MaintenanceNew');
    }
    return { request: maintenanceView_(rec, isFinance_(user)) };
  });
}

function setAssetStatus_(user, code, status, why) {
  var rows = readTableFromSheet_('Assets');
  var a = findBy_(rows, 'AssetCode', code);
  if (!a || a.Status === status) return;
  if (a.Status === 'Disposed' || (a.Status === 'Under review' && status !== 'Under review')) return; // never reopen
  updateRow_('Assets', a.__row, { Status: status, UpdatedAt: now_(), UpdatedBy: user.Email });
  audit_(user.Email, 'Assets', code, 'update', 'Status', a.Status, status + (why ? ' (' + why + ')' : ''));
}

function maintenanceDetail_(user, id) {
  var r = findBy_(readTable_('Maintenance'), 'RequestId', String(id || '').toUpperCase());
  if (!r || !canSeeRequest_(user, r)) throw appError_('NOT_FOUND', 'Request not found.');
  return { request: maintenanceView_(r, isFinance_(user)), can: maintenanceCan_(user, r) };
}
function maintenanceCan_(user, r) {
  var isTech = user.Role === 'Technician' && String(r.Technician).toLowerCase() === user.Email;
  // With no technician on it, the backups (area and operations managers) handle the request.
  var handles = isTech || isAdmin_(user) || (isBackup_(user) && !r.Technician);
  var active = ['Open', 'In progress'].indexOf(r.Status) !== -1;
  return {
    start: handles && r.Status === 'Open',
    workDone: handles && active,
    assign: (isAdmin_(user) || isBackup_(user)) && active,
    close: user.Role === 'Accounting' || user.Role === 'Admin' ? r.Status === 'Work done' : false,
    cancel: (isAdmin_(user) || (r.RequestedBy === user.Email && r.Status === 'Open')) && active
  };
}

function updateMaintenance_(user, id, step, values, files) {
  return withLock_(function () {
    var rows = readTableFromSheet_('Maintenance');
    var r = findBy_(rows, 'RequestId', String(id || '').toUpperCase());
    if (!r || !canSeeRequest_(user, r)) throw appError_('NOT_FOUND', 'Request not found.');
    var can = maintenanceCan_(user, r);
    var upd = {};
    var link = '#/maintenance/' + r.RequestId;
    var asset = assetByCode_(r.AssetCode) || {};
    var label = r.RequestId + ' (' + (asset.Name || r.AssetCode) + ')';
    if (step === 'start') {
      if (!can.start) throw appError_('FORBIDDEN', 'You cannot start this request.');
      upd.Status = 'In progress';
    } else if (step === 'assign') {
      if (!can.assign) throw appError_('FORBIDDEN', 'Only admin or the operations managers can reassign.');
      upd.Technician = checkTechnician_(values.Technician);
      if (!upd.Technician) throw appError_('INVALID', 'Pick a technician.');
    } else if (step === 'workDone') {
      if (!can.workDone) throw appError_('FORBIDDEN', 'Only the assigned technician can record the work.');
      var notes = longText_('Work done', values.WorkNotes, 1000);
      if (!notes) throw appError_('INVALID', 'Describe the work done.');
      if (MR_OUTCOMES.indexOf(values.Outcome) === -1) throw appError_('INVALID', 'Choose the outcome.');
      upd.Status = 'Work done'; upd.WorkNotes = notes; upd.Outcome = values.Outcome;
      upd.WorkDoneAt = now_(); upd.WorkDoneBy = user.Email;
    } else if (step === 'close') {
      if (!can.close) throw appError_('FORBIDDEN', 'Accounting closes the request after the work is done.');
      var cost = values.Cost === '' || values.Cost === undefined || values.Cost === null ? '' : Number(values.Cost);
      if (cost === '' || !isFinite(cost) || cost < 0) throw appError_('INVALID', 'Enter the cost (0 if there was no charge).');
      upd.Cost = round3_(cost);
      upd.Supplier = longText_('Supplier', values.Supplier, 120);
      upd.InvoiceNo = longText_('Invoice number', values.InvoiceNo, 60);
      if (cost > 0 && !files.length && !splitIds_(r.InvoiceFiles).length) throw appError_('INVALID', 'Attach the invoice.');
      var saved = savePrivateFiles_(r.RequestId + '-invoice', files, true);
      upd.InvoiceFiles = splitIds_(r.InvoiceFiles).concat(saved).join(',');
      upd.Status = 'Closed'; upd.ClosedAt = now_(); upd.ClosedBy = user.Email;
    } else if (step === 'cancel') {
      if (!can.cancel) throw appError_('FORBIDDEN', 'You cannot cancel this request.');
      upd.Status = 'Cancelled'; upd.Notes = longText_('Reason', values.Reason, 300); upd.ClosedAt = now_(); upd.ClosedBy = user.Email;
    } else {
      throw appError_('BAD_REQUEST', 'Unknown step.');
    }
    upd.UpdatedAt = now_(); upd.UpdatedBy = user.Email;
    updateRow_('Maintenance', r.__row, upd);
    Object.keys(upd).forEach(function (k) {
      if (k === 'UpdatedAt' || k === 'UpdatedBy') return;
      audit_(user.Email, 'Maintenance', r.RequestId, 'update', k, normForCompare_(r[k]), normForCompare_(upd[k]));
    });
    // Asset status follows the request: back to Active once no request keeps it in maintenance.
    if (upd.Status === 'Work done' || upd.Status === 'Cancelled' || upd.Status === 'Closed') {
      var stillOpen = rows.some(function (x) {
        return x.AssetCode === r.AssetCode && x.RequestId !== r.RequestId && ['Open', 'In progress'].indexOf(x.Status) !== -1;
      });
      if (!stillOpen) setAssetStatus_(user, r.AssetCode, 'Active', r.RequestId);
    }
    if (step === 'assign') notify_(upd.Technician, 'Maintenance request ' + label + ' was assigned to you.', link, 'MaintenanceAssigned');
    if (step === 'workDone') {
      notify_(usersWithRole_(['Accounting']).concat([r.RequestedBy]), 'Work done on ' + label + ': ' + upd.Outcome + '. Waiting for the invoice.', link, 'MaintenanceWorkDone');
    }
    if (step === 'close') notify_(r.RequestedBy, 'Maintenance request ' + label + ' is closed.', link, 'MaintenanceClosed');
    if (step === 'cancel' && r.Technician) notify_(r.Technician, 'Maintenance request ' + label + ' was cancelled.', link, 'MaintenanceCancelled');
    var fresh = findBy_(readTableFromSheet_('Maintenance'), 'RequestId', r.RequestId);
    return { request: maintenanceView_(fresh, isFinance_(user)), can: maintenanceCan_(user, fresh) };
  });
}

/** Photos and invoices of a request, served only to people who may see it. */
function file_(user, id, fileId) {
  var r = findBy_(readTable_('Maintenance'), 'RequestId', String(id || '').toUpperCase());
  if (!r || !canSeeRequest_(user, r)) throw appError_('NOT_FOUND', 'Request not found.');
  var allowed = splitIds_(r.Photos).concat(isFinance_(user) ? splitIds_(r.InvoiceFiles) : []);
  if (allowed.indexOf(String(fileId)) === -1) throw appError_('NOT_FOUND', 'File not found.');
  var blob = DriveApp.getFileById(fileId).getBlob();
  return { dataUrl: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()), name: blob.getName() };
}

// ----- Transfers: custody moves only when the receiving location scans the asset

function canSeeTransfer_(user, t) {
  if (isFinance_(user)) return true;
  if (t.RequestedBy === user.Email) return true;
  var mine = myLocations_(user);
  return mine.indexOf(String(t.FromLocationId)) !== -1 || mine.indexOf(String(t.ToLocationId)) !== -1;
}
function transferView_(t) {
  var out = pick_(t, SCHEMA.Transfers);
  var a = assetByCode_(t.AssetCode);
  out.AssetName = a ? a.Name : '';
  out.FromName = locName_(t.FromLocationId);
  out.ToName = locName_(t.ToLocationId);
  out.RequestedByName = userName_(t.RequestedBy);
  return out;
}

function requestTransfer_(user, code, toLocationId, toDepartmentId, reason) {
  var asset = assetByCode_(code);
  if (!asset) throw appError_('NOT_FOUND', 'Asset not found.');
  if (!canActOnAsset_(user, asset)) throw appError_('FORBIDDEN', 'You can move only assets of your locations.');
  if (['Active', 'In maintenance'].indexOf(asset.Status) === -1) throw appError_('INVALID', 'Only active assets can be moved.');
  var to = findBy_(readTable_('Locations'), 'LocationId', toLocationId);
  if (!to || !truthy_(to.Active)) throw appError_('INVALID', 'Choose where the asset goes.');
  if (String(to.LocationId) === String(asset.LocationId)) throw appError_('INVALID', 'The asset is already at that location.');
  if (toDepartmentId && !findBy_(readTable_('Departments'), 'DepartmentId', toDepartmentId)) throw appError_('INVALID', 'Unknown department.');
  return withLock_(function () {
    var rows = readTableFromSheet_('Transfers');
    if (rows.some(function (t) { return t.AssetCode === asset.AssetCode && t.Status === 'Awaiting receipt'; })) {
      throw appError_('INVALID', 'This asset already has a transfer waiting for receipt.');
    }
    var id = nextId_(rows, 'TransferId', 'TR');
    var rec = { TransferId: id, AssetCode: asset.AssetCode, FromLocationId: asset.LocationId, ToLocationId: to.LocationId,
      ToDepartmentId: toDepartmentId || '', Reason: longText_('Reason', reason, 300), Status: 'Awaiting receipt',
      RequestedAt: now_(), RequestedBy: user.Email, UpdatedAt: now_(), UpdatedBy: user.Email };
    appendRow_('Transfers', rec);
    audit_(user.Email, 'Transfers', id, 'create', '', '', asset.AssetCode + ' ' + asset.LocationId + ' -> ' + to.LocationId);
    notify_(managersOf_(to.LocationId).concat(usersWithRole_(['Admin'])),
      asset.Name + ' (' + asset.AssetCode + ') is on its way to ' + locName_(to.LocationId) + '. Scan it when it arrives.', '#/scan/' + asset.AssetCode, 'TransferSent');
    return { transfer: transferView_(rec) };
  });
}

function receiveTransfer_(user, id, code) {
  return withLock_(function () {
    var rows = readTableFromSheet_('Transfers');
    var t = findBy_(rows, 'TransferId', String(id || '').toUpperCase());
    if (!t || t.Status !== 'Awaiting receipt') throw appError_('NOT_FOUND', 'No transfer waiting for receipt.');
    if (String(code || '').toUpperCase() !== t.AssetCode) throw appError_('INVALID', 'Scan the asset itself to confirm receipt.');
    if (!isAdmin_(user) && myLocations_(user).indexOf(String(t.ToLocationId)) === -1) {
      throw appError_('FORBIDDEN', 'Only the receiving location can confirm receipt.');
    }
    updateRow_('Transfers', t.__row, { Status: 'Received', ReceivedAt: now_(), ReceivedBy: user.Email, UpdatedAt: now_(), UpdatedBy: user.Email });
    var assets = readTableFromSheet_('Assets');
    var a = findBy_(assets, 'AssetCode', t.AssetCode);
    var upd = { LocationId: t.ToLocationId, UpdatedAt: now_(), UpdatedBy: user.Email };
    if (t.ToDepartmentId) upd.DepartmentId = t.ToDepartmentId;
    // The asset takes the new location's brand, or none where the location has none (central kitchen, office).
    var to = findBy_(readTable_('Locations'), 'LocationId', t.ToLocationId);
    upd.BrandId = to && to.Brand ? String(to.Brand) : '';
    // Depreciation follows the new location: an exception set for the old place no longer applies.
    if (a.CostCenters) upd.CostCenters = '';
    updateRow_('Assets', a.__row, upd);
    if (a.CostCenters) audit_(user.Email, 'Assets', t.AssetCode, 'update', 'CostCenters', a.CostCenters, '(cleared on transfer ' + t.TransferId + ')');
    audit_(user.Email, 'Transfers', t.TransferId, 'update', 'Status', 'Awaiting receipt', 'Received');
    audit_(user.Email, 'Assets', t.AssetCode, 'update', 'LocationId', a.LocationId, t.ToLocationId + ' (' + t.TransferId + ')');
    if (upd.DepartmentId && upd.DepartmentId !== a.DepartmentId) audit_(user.Email, 'Assets', t.AssetCode, 'update', 'DepartmentId', a.DepartmentId, upd.DepartmentId);
    if (upd.BrandId !== String(a.BrandId || '')) audit_(user.Email, 'Assets', t.AssetCode, 'update', 'BrandId', a.BrandId, upd.BrandId);
    notify_(t.RequestedBy, (a.Name || t.AssetCode) + ' was received at ' + locName_(t.ToLocationId) + '.', '#/scan/' + t.AssetCode, 'TransferReceived');
    var fresh = findBy_(readTableFromSheet_('Assets'), 'AssetCode', t.AssetCode);
    return { asset: assetView_(fresh, isFinance_(user)), context: assetContext_(user, fresh) };
  });
}

function cancelTransfer_(user, id) {
  return withLock_(function () {
    var rows = readTableFromSheet_('Transfers');
    var t = findBy_(rows, 'TransferId', String(id || '').toUpperCase());
    if (!t || t.Status !== 'Awaiting receipt') throw appError_('NOT_FOUND', 'No transfer waiting for receipt.');
    if (!isAdmin_(user) && t.RequestedBy !== user.Email) throw appError_('FORBIDDEN', 'Only the person who asked for it can cancel.');
    updateRow_('Transfers', t.__row, { Status: 'Cancelled', UpdatedAt: now_(), UpdatedBy: user.Email });
    audit_(user.Email, 'Transfers', t.TransferId, 'update', 'Status', 'Awaiting receipt', 'Cancelled');
    var a = assetByCode_(t.AssetCode);
    return { asset: assetView_(a, isFinance_(user)), context: assetContext_(user, a) };
  });
}

// ----- Stock count: scan a location's assets, then report found, missing and found elsewhere

function canCount_(user, locationId) {
  if (isAdmin_(user) || user.Role === 'CountTeam') return true;
  return user.Role === 'Manager' && myLocations_(user).indexOf(String(locationId)) !== -1;
}
function isTangible_(asset) {
  var cat = findBy_(readTable_('Categories'), 'CategoryId', asset.CategoryId);
  return !cat || cat.AssetKind !== 'Intangible';
}
function expectedAt_(locationId) {
  return readTable_('Assets').filter(function (a) {
    var parsed = parseCode_(a.AssetCode);
    return String(a.LocationId) === String(locationId) && a.Status !== 'Disposed' &&
      !(parsed && parsed.noLabel) && isTangible_(a);
  });
}
function countView_(c, withLists) {
  var out = { CountId: c.CountId, LocationId: c.LocationId, LocationName: locName_(c.LocationId), Status: c.Status,
    StartedAt: c.StartedAt, StartedBy: c.StartedBy, FinishedAt: c.FinishedAt, Expected: Number(c.Expected) || 0,
    found: splitIds_(c.Found).length, elsewhere: splitIds_(c.Elsewhere).length, unknown: splitIds_(c.Unknown).length,
    missing: splitIds_(c.Missing).length };
  if (withLists) {
    var all = readTable_('Assets');
    var describe = function (code) {
      var a = findBy_(all, 'AssetCode', code);
      return a ? { code: code, name: a.Name, location: locName_(a.LocationId), status: a.Status } : { code: code, name: '', location: '', status: '' };
    };
    out.lists = { found: splitIds_(c.Found).map(describe), elsewhere: splitIds_(c.Elsewhere).map(describe),
      unknown: splitIds_(c.Unknown).map(function (x) { return { code: x }; }), missing: splitIds_(c.Missing).map(describe) };
  }
  return out;
}

function startCount_(user, locationId) {
  var loc = findBy_(readTable_('Locations'), 'LocationId', locationId);
  if (!loc) throw appError_('INVALID', 'Choose a location.');
  if (!canCount_(user, locationId)) throw appError_('FORBIDDEN', 'You can count only your own locations.');
  return withLock_(function () {
    var rows = readTableFromSheet_('Counts');
    var open = rows.filter(function (c) { return c.Status === 'Open' && String(c.LocationId) === String(locationId); })[0];
    if (!open) {
      open = { CountId: nextId_(rows, 'CountId', 'CNT'), LocationId: loc.LocationId, Status: 'Open', StartedAt: now_(),
        StartedBy: user.Email, Expected: expectedAt_(loc.LocationId).length, Found: '', Elsewhere: '', Unknown: '', Missing: '',
        UpdatedAt: now_(), UpdatedBy: user.Email };
      appendRow_('Counts', open);
      audit_(user.Email, 'Counts', open.CountId, 'create', '', '', loc.LocationId);
    }
    // Everything the scanner needs to answer at once, without a round trip per scan.
    var expected = expectedAt_(loc.LocationId).map(function (a) { return { code: a.AssetCode, name: a.Name }; });
    return { count: countView_(open, false), expected: expected, scanned: splitIds_(open.Found).concat(splitIds_(open.Elsewhere), splitIds_(open.Unknown)) };
  });
}

function countScans_(user, id, codes, finish) {
  if (!Array.isArray(codes) || codes.length > 500) throw appError_('INVALID', 'Send up to 500 scans at a time.');
  return withLock_(function () {
    var rows = readTableFromSheet_('Counts');
    var c = findBy_(rows, 'CountId', String(id || '').toUpperCase());
    if (!c || c.Status !== 'Open') throw appError_('NOT_FOUND', 'This count is not open.');
    if (!canCount_(user, c.LocationId)) throw appError_('FORBIDDEN', 'You cannot count this location.');
    var assets = readTableFromSheet_('Assets');
    var found = c.Found, elsewhere = c.Elsewhere, unknown = c.Unknown;
    var results = codes.map(function (raw) {
      var parsed = parseCode_(raw);
      // Unknown codes are kept for the report: letters, digits and dashes only, so nothing odd reaches the sheet.
      var code = parsed ? parsed.code : String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^-+/, '').slice(0, 40);
      if (!code) return null;
      var a = parsed ? findBy_(assets, 'AssetCode', code) : null;
      if (a && a.Status !== 'Disposed' && String(a.LocationId) === String(c.LocationId)) { found = addCode_(found, code); return { code: code, result: 'found', name: a.Name }; }
      if (a && a.Status !== 'Disposed') { elsewhere = addCode_(elsewhere, code); return { code: code, result: 'elsewhere', name: a.Name, location: locName_(a.LocationId) }; }
      if (code.indexOf(',') === -1) unknown = addCode_(unknown, code);
      return { code: code, result: 'unknown' };
    }).filter(Boolean);
    // A missing asset that turns up in any count is active again.
    var back = results.filter(function (r) { return r.result !== 'unknown'; }).map(function (r) { return findBy_(assets, 'AssetCode', r.code); })
      .filter(function (a) { return a && a.Status === 'Missing'; });
    back.forEach(function (a) {
      updateRow_('Assets', a.__row, { Status: 'Active', MissingSince: '', MissingCount: '', UpdatedAt: now_(), UpdatedBy: user.Email });
      a.Status = 'Active';
      audit_(user.Email, 'Assets', a.AssetCode, 'update', 'Status', 'Missing', 'Active (found in ' + c.CountId + ')');
    });
    if (back.length) notify_(usersWithRole_(['Admin', 'Accounting']), back.length + ' missing asset(s) found again in count ' + c.CountId + ': ' +
      back.map(function (a) { return a.AssetCode; }).join(', ') + '.', '#/count/' + c.CountId, 'MissingFound');
    var upd = { Found: found, Elsewhere: elsewhere, Unknown: unknown, UpdatedAt: now_(), UpdatedBy: user.Email };
    if (finish) {
      var seen = splitIds_(found);
      var expected = expectedAt_(c.LocationId);
      upd.Missing = expected.filter(function (a) { return seen.indexOf(a.AssetCode) === -1; }).map(function (a) { return a.AssetCode; }).join(',');
      upd.Expected = expected.length;
      upd.Status = 'Finished'; upd.FinishedAt = now_(); upd.FinishedBy = user.Email;
      var stamp = now_();
      setColumns_('Assets', assets.filter(function (a) { return seen.indexOf(a.AssetCode) !== -1; }).map(function (a) { return a.__row; }),
        { LastCountAt: stamp, LastCountBy: user.Email });
      // Not scanned: an active asset becomes Missing until it is found again.
      // Assets in maintenance may be at a workshop and assets under review are still being matched: reported only.
      var missingCodes = splitIds_(upd.Missing);
      var nowMissing = assets.filter(function (a) { return missingCodes.indexOf(a.AssetCode) !== -1 && a.Status === 'Active'; });
      setColumns_('Assets', nowMissing.map(function (a) { return a.__row; }),
        { Status: 'Missing', MissingSince: stamp, MissingCount: c.CountId, UpdatedAt: stamp, UpdatedBy: user.Email });
      nowMissing.forEach(function (a) { audit_(user.Email, 'Assets', a.AssetCode, 'update', 'Status', 'Active', 'Missing (' + c.CountId + ')'); });
      audit_(user.Email, 'Counts', c.CountId, 'update', 'Status', 'Open', 'Finished: ' + seen.length + ' found, ' +
        splitIds_(upd.Missing).length + ' missing, ' + splitIds_(elsewhere).length + ' elsewhere');
      if (splitIds_(upd.Missing).length || splitIds_(elsewhere).length) {
        notify_(usersWithRole_(['Admin', 'Accounting']), 'Count ' + c.CountId + ' at ' + locName_(c.LocationId) + ': ' +
          splitIds_(upd.Missing).length + ' missing, ' + splitIds_(elsewhere).length + ' found from other locations.', '#/count/' + c.CountId, 'CountGaps');
      }
    }
    updateRow_('Counts', c.__row, upd);
    var fresh = findBy_(readTableFromSheet_('Counts'), 'CountId', c.CountId);
    return { results: results, count: countView_(fresh, finish) };
  });
}

// ----- Periodic maintenance and other daily jobs

function parseDate_(s) {
  var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function addMonths_(d, n) {
  var out = new Date(d.getFullYear(), d.getMonth() + n, d.getDate());
  if (out.getDate() !== d.getDate()) out.setDate(0); // 31 Jan + 1 month = 28/29 Feb
  return out;
}
function ymd_(d) { return d.getFullYear() + '-' + pad_(d.getMonth() + 1, 2) + '-' + pad_(d.getDate(), 2); }

/** Next preventive maintenance date: months after the last preventive request, or after registration. */
function nextServiceDue_(asset) {
  var type = findBy_(readTable_('Types'), 'TypeId', asset.TypeId);
  var every = type ? Number(type.ServiceEveryMonths) || 0 : 0;
  if (!every || ['Disposed', 'Under review', 'Missing'].indexOf(asset.Status) !== -1) return null;
  var last = readTable_('Maintenance').filter(function (r) {
    return r.AssetCode === asset.AssetCode && r.Type === PREVENTIVE && r.Status !== 'Cancelled';
  }).map(function (r) { return String(r.RequestedAt); }).sort().pop();
  var base = parseDate_(last || asset.RegisteredAt || asset.MatchedAt);
  if (!base) return null;
  var open = readTable_('Maintenance').some(function (r) {
    return r.AssetCode === asset.AssetCode && r.Type === PREVENTIVE && ['Open', 'In progress'].indexOf(r.Status) !== -1;
  });
  return { date: ymd_(addMonths_(base, every)), everyMonths: every, open: open };
}

/**
 * Runs every morning (installed by enableAutomation). Opens a preventive maintenance
 * request for every asset whose type is due, unless one is already open.
 */
function dailyJobs(today) {
  // Triggers pass an event object; tests pass a date.
  today = today && typeof today.getTime === 'function' ? new Date(today.getTime()) : new Date();
  var system = { Email: 'system', Role: 'Admin', Locations: '' };
  var done = [];
  withLock_(function () {
    var types = {};
    readTable_('Types').forEach(function (t) { if (Number(t.ServiceEveryMonths) > 0) types[t.TypeId] = Number(t.ServiceEveryMonths); });
    if (!Object.keys(types).length) return;
    readTableFromSheet_('Assets').forEach(function (a) {
      if (!types[a.TypeId] || a.Status !== 'Active' && a.Status !== 'In maintenance') return;
      var due = nextServiceDue_(a);
      if (!due || due.open || parseDate_(due.date) > today) return;
      var rows = readTableFromSheet_('Maintenance');
      var id = nextId_(rows, 'RequestId', 'MR');
      var tech = defaultTechnician_();
      appendRow_('Maintenance', { RequestId: id, AssetCode: a.AssetCode, LocationId: a.LocationId, Type: PREVENTIVE, Priority: 'Normal',
        Description: 'Periodic maintenance, every ' + due.everyMonths + ' months (due ' + due.date + ').', Photos: '', Technician: tech,
        Status: 'Open', RequestedAt: now_(), RequestedBy: 'system', UpdatedAt: now_(), UpdatedBy: 'system' });
      audit_('system', 'Maintenance', id, 'create', '', '', a.AssetCode + ' periodic maintenance');
      var what = id + ': periodic maintenance of ' + a.Name + ' at ' + locName_(a.LocationId);
      var to = tech ? [tech] : maintenanceBackups_();
      notify_((to.length ? to : usersWithRole_(['Admin'])).concat(managersOf_(a.LocationId)), 'Maintenance due ' + what, '#/maintenance/' + id, 'MaintenanceNew');
      done.push(id);
    });
  });
  withLock_(function () { countReminders_(today); warrantyAlerts_(today); });
  return done;
}

/** Accounting records the warranty (end date and who gives it), usually from the invoice. */
function setWarranty_(user, code, end, provider) {
  requireAccounting_(user);
  end = String(end || '').trim();
  if (end && !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw appError_('INVALID', 'Warranty end must be a date.');
  provider = longText_('Warranty by', provider, 120);
  return withLock_(function () {
    var rows = readTableFromSheet_('Assets');
    var a = findBy_(rows, 'AssetCode', String(code || '').toUpperCase());
    if (!a) throw appError_('NOT_FOUND', 'Asset not found.');
    var upd = {};
    if (normForCompare_(a.WarrantyEnd) !== end) upd.WarrantyEnd = end;
    if (normForCompare_(a.WarrantyProvider) !== provider) upd.WarrantyProvider = provider;
    if (Object.keys(upd).length) {
      upd.UpdatedAt = now_(); upd.UpdatedBy = user.Email;
      updateRow_('Assets', a.__row, upd);
      Object.keys(upd).forEach(function (k) {
        if (k !== 'UpdatedAt' && k !== 'UpdatedBy') audit_(user.Email, 'Assets', a.AssetCode, 'update', k, a[k], upd[k]);
      });
    }
    var fresh = findBy_(readTableFromSheet_('Assets'), 'AssetCode', a.AssetCode);
    return { asset: assetView_(fresh, isFinance_(user)), context: assetContext_(user, fresh) };
  });
}

/** One alert per asset and warranty date, WarrantyAlertDays before it ends. */
function warrantyAlerts_(today) {
  var days = Number(setting_('WarrantyAlertDays')) || 0;
  if (!days) return [];
  var props = PropertiesService.getScriptProperties();
  var sent = [];
  readTable_('Assets').forEach(function (a) {
    if (!a.WarrantyEnd || a.Status === 'Disposed') return;
    var end = parseDate_(a.WarrantyEnd);
    if (!end || end < new Date(today.getFullYear(), today.getMonth(), today.getDate())) return;
    if ((end - today) > days * 86400000) return;
    var key = 'WARRANTY_' + a.AssetCode;
    if (props.getProperty(key) === String(a.WarrantyEnd)) return;
    var tech = defaultTechnician_();
    var to = usersWithRole_(['Accounting']).concat(managersOf_(a.LocationId), tech ? [tech] : maintenanceBackups_());
    notify_(to, 'Warranty of ' + a.Name + ' (' + a.AssetCode + ') at ' + locName_(a.LocationId) + ' ends on ' + a.WarrantyEnd +
      (a.WarrantyProvider ? ' (' + a.WarrantyProvider + ')' : '') + '. Report any fault before then.', '#/scan/' + a.AssetCode, 'WarrantyEnding');
    props.setProperty(key, String(a.WarrantyEnd));
    sent.push(a.AssetCode);
  });
  return sent;
}

/**
 * Reminds a location's managers when it has had no finished count for CountReminderMonths
 * (counted from the last finished count, else the last registration there), then every 14 days.
 */
function countReminders_(today) {
  var months = Number(setting_('CountReminderMonths')) || 0;
  if (!months) return [];
  var props = PropertiesService.getScriptProperties();
  var assets = readTable_('Assets');
  var counts = readTable_('Counts').filter(function (c) { return c.Status === 'Finished'; });
  var sent = [];
  readTable_('Locations').forEach(function (loc) {
    if (!truthy_(loc.Active)) return;
    var here = assets.filter(function (a) { return String(a.LocationId) === String(loc.LocationId) && a.Status !== 'Disposed'; });
    if (!here.length) return;
    var last = counts.filter(function (c) { return String(c.LocationId) === String(loc.LocationId); })
      .map(function (c) { return String(c.FinishedAt); }).sort().pop() ||
      here.map(function (a) { return String(a.RegisteredAt || ''); }).sort().pop();
    var base = parseDate_(last);
    if (!base || addMonths_(base, months) > today) return;
    var key = 'COUNT_REMINDER_' + loc.LocationId;
    var prev = parseDate_(props.getProperty(key));
    if (prev && prev > base && (today - prev) < 14 * 86400000) return;
    var to = managersOf_(loc.LocationId);
    if (!to.length) to = usersWithRole_(['Admin']);
    notify_(to, 'Stock count due at ' + locName_(loc.LocationId) + ': the last one was on ' + ymd_(base) + '. Start a count in the app.', '#/count', 'CountReminder');
    props.setProperty(key, ymd_(today));
    sent.push(loc.LocationId);
  });
  return sent;
}

/**
 * Run once from the editor by the owner: asks for the mail and scheduling permissions,
 * installs the daily job (about 7 am Kuwait time) and sends a test e-mail.
 */
function enableAutomation() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyJobs') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyJobs').timeBased().everyDays(1).atHour(7).inTimezone(TZ).create();
  var me = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(me, 'Foodlabs Assets: automation is on', 'The daily jobs of the Foodlabs asset system are installed and e-mail alerts work.');
  return 'Daily jobs installed; test e-mail sent to ' + me;
}

/** Someone at the location found a missing asset outside a count. */
function markFound_(user, code) {
  return withLock_(function () {
    var rows = readTableFromSheet_('Assets');
    var a = findBy_(rows, 'AssetCode', String(code || '').toUpperCase());
    if (!a) throw appError_('NOT_FOUND', 'Asset not found.');
    if (a.Status !== 'Missing') throw appError_('INVALID', 'This asset is not marked missing.');
    if (!canActOnAsset_(user, a) && user.Role !== 'CountTeam') throw appError_('FORBIDDEN', 'Only its location or admin can mark it found.');
    updateRow_('Assets', a.__row, { Status: 'Active', MissingSince: '', MissingCount: '', UpdatedAt: now_(), UpdatedBy: user.Email });
    audit_(user.Email, 'Assets', a.AssetCode, 'update', 'Status', 'Missing', 'Active (marked found)');
    notify_(usersWithRole_(['Admin', 'Accounting']), (a.Name || a.AssetCode) + ' (' + a.AssetCode + ') was found at ' + locName_(a.LocationId) + '.', '#/scan/' + a.AssetCode, 'MissingFound');
    var fresh = findBy_(readTableFromSheet_('Assets'), 'AssetCode', a.AssetCode);
    return { asset: assetView_(fresh, isFinance_(user)), context: assetContext_(user, fresh) };
  });
}

function cancelCount_(user, id) {
  return withLock_(function () {
    var rows = readTableFromSheet_('Counts');
    var c = findBy_(rows, 'CountId', String(id || '').toUpperCase());
    if (!c || c.Status !== 'Open') throw appError_('NOT_FOUND', 'This count is not open.');
    if (!isAdmin_(user) && c.StartedBy !== user.Email) throw appError_('FORBIDDEN', 'Only the person who started it can cancel.');
    updateRow_('Counts', c.__row, { Status: 'Cancelled', FinishedAt: now_(), FinishedBy: user.Email, UpdatedAt: now_(), UpdatedBy: user.Email });
    audit_(user.Email, 'Counts', c.CountId, 'update', 'Status', 'Open', 'Cancelled');
    return { ok: true };
  });
}

function countDetail_(user, id) {
  var c = findBy_(readTable_('Counts'), 'CountId', String(id || '').toUpperCase());
  if (!c) throw appError_('NOT_FOUND', 'Count not found.');
  if (!isFinance_(user) && !canCount_(user, c.LocationId)) throw appError_('FORBIDDEN', 'You cannot see this count.');
  return { count: countView_(c, true), history: readTable_('Counts').filter(function (x) {
    return String(x.LocationId) === String(c.LocationId) && x.Status === 'Finished';
  }).slice(-10).reverse().map(function (x) { return countView_(x, false); }) };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validate_(def, record, rows, isNew) {
  var out = {};
  def.fields.forEach(function (f) {
    var v = record[f.name];
    if (f.keyField && def.prefix) { out[f.name] = isNew ? '' : String(v || ''); return; }
    if (f.readOnly && !f.keyField) { out[f.name] = v === undefined ? '' : v; return; }
    out[f.name] = coerce_(f, v);
    if (f.required && (out[f.name] === '' || out[f.name] === null)) {
      throw appError_('INVALID', f.label + ' is required.');
    }
  });

  if (def.key === 'Email') {
    out.Email = String(out.Email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.Email)) throw appError_('INVALID', 'Enter a valid email.');
  }

  def.fields.forEach(function (f) {
    if (!f.unique || out[f.name] === '') return;
    var clash = rows.some(function (r) {
      return String(r[f.name]).trim().toLowerCase() === String(out[f.name]).toLowerCase() &&
        (!f.uniqueWith || String(r[f.uniqueWith] || '') === String(out[f.uniqueWith] || '')) &&
        (isNew || String(r[def.key]) !== String(record[def.key]));
    });
    if (clash) throw appError_('INVALID', f.label + ' "' + out[f.name] + '" already exists' + (f.uniqueWith ? ' for this ' + f.uniqueWith.toLowerCase() : '') + '.');
  });

  def.fields.forEach(function (f) {
    if (f.type !== 'ref' && f.type !== 'refs') return;
    var ids = f.type === 'ref' ? (out[f.name] ? [out[f.name]] : []) : splitIds_(out[f.name]);
    if (ids.length === 0) return;
    var refDef = SCHEMA[f.table];
    var known = readTable_(f.table).filter(function (r) {
      return !f.refFilter || Object.keys(f.refFilter).every(function (k) { return r[k] === f.refFilter[k]; });
    }).map(function (r) { return String(r[refDef.key]); });
    ids.forEach(function (id) {
      if (known.indexOf(id) === -1) throw appError_('INVALID', f.label + ': unknown value ' + id + '.');
    });
  });
  if (out.CostAllocation === 'Selected cost centres' && splitIds_(out.CostCenters).length === 0) {
    throw appError_('INVALID', 'Pick at least one cost centre, or choose Whole company.');
  }
  if (out.CostAllocation === 'Whole company') out.CostCenters = '';
  return out;
}

function coerce_(f, v) {
  if (v === undefined || v === null) v = f.defaultValue !== undefined ? f.defaultValue : '';
  switch (f.type) {
    case 'bool': return truthy_(v);
    case 'number':
      if (v === '' || v === null) return '';
      var n = Number(v);
      if (!isFinite(n)) throw appError_('INVALID', f.label + ' must be a number.');
      if (f.min !== undefined && n < f.min) throw appError_('INVALID', f.label + ' must be at least ' + f.min + '.');
      if (f.max !== undefined && n > f.max) throw appError_('INVALID', f.label + ' must be at most ' + f.max + '.');
      return n;
    case 'select':
      v = String(v).trim();
      if (v !== '' && f.options.indexOf(v) === -1) throw appError_('INVALID', f.label + ': choose a value from the list.');
      return v;
    case 'refs':
      return (Array.isArray(v) ? v : splitIds_(v)).map(function (x) { return String(x).trim(); })
        .filter(String).join(',');
    default:
      v = String(v).trim();
      if (v.length > 500) throw appError_('INVALID', f.label + ' is too long.');
      if (/^[=+\-@]/.test(v)) v = "'" + v; // stop formula injection into the sheet
      return v;
  }
}

// ---------------------------------------------------------------------------
// Sheet helpers
// ---------------------------------------------------------------------------

function sheet_(name) {
  var sh = book_().getSheetByName(name);
  if (!sh) throw appError_('SETUP', 'Sheet ' + name + ' is missing. Run setup.');
  return sh;
}

/**
 * Table reads are served from the script cache (10 minutes, cleared on every app write),
 * so most requests never open the spreadsheet. Big tables are split across cache keys.
 */
// Every write goes through the app and clears its table, so a long life is safe; it only saves the first slow read after a quiet spell.
var TABLE_TTL_SEC = 21600;
var CACHE_CHUNK = 90000;

// One request reads each table at most once from the cache or the sheet; every later read in the same request comes from memory.
var MEMO_ = {};
function readTable_(name) {
  var s = MEMO_[name];
  if (s === undefined) {
    s = cacheGetString_('tbl_' + name);
    if (s === null) {
      s = JSON.stringify(readTableFromSheet_(name));
      cachePutString_('tbl_' + name, s, TABLE_TTL_SEC);
    }
    MEMO_[name] = s;
  }
  return JSON.parse(s);
}

function invalidate_(name) {
  delete MEMO_[name];
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get('tbl_' + name + '_n') || 0);
  var keys = ['tbl_' + name + '_n'];
  for (var i = 0; i < n; i++) keys.push('tbl_' + name + '_' + i);
  cache.removeAll(keys);
}

function cachePutJson_(key, value, ttl) { cachePutString_(key, JSON.stringify(value), ttl); }
function cachePutString_(key, s, ttl) {
  var parts = Math.ceil(s.length / CACHE_CHUNK) || 1;
  if (parts > 50) return; // too large to cache; read from the sheet instead
  var map = {};
  for (var i = 0; i < parts; i++) map[key + '_' + i] = s.substr(i * CACHE_CHUNK, CACHE_CHUNK);
  map[key + '_n'] = String(parts);
  CacheService.getScriptCache().putAll(map, ttl);
}

function cacheGetString_(key) {
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get(key + '_n') || 0);
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < n; i++) keys.push(key + '_' + i);
  var got = cache.getAll(keys);
  var s = '';
  for (var j = 0; j < n; j++) {
    if (got[keys[j]] === undefined || got[keys[j]] === null) return null;
    s += got[keys[j]];
  }
  return s;
}
function cacheGetJson_(key) {
  var s = cacheGetString_(key);
  if (s === null) return null;
  try { return JSON.parse(s); } catch (e) { return null; }
}

/** A cell counts as empty when blank or an unticked checkbox (Sheets stores those as FALSE). */
function blankCell_(v) { return v === '' || v === null || v === false; }

/** Last row holding a record. Column A always holds the record's key or timestamp. */
function lastDataRow_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return 1;
  var col = sh.getRange(1, 1, last, 1).getValues();
  for (var i = col.length - 1; i >= 1; i--) if (!blankCell_(col[i][0])) return i + 1;
  return 1;
}

function readTableFromSheet_(name) {
  var sh = sheet_(name);
  var lastRow = lastDataRow_(sh), lastCol = sh.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0];
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var obj = { __row: i + 1 };
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      var val = values[i][c];
      if (val instanceof Date) val = Utilities.formatDate(val, TZ, 'yyyy-MM-dd HH:mm:ss');
      obj[headers[c]] = val;
      if (!blankCell_(val)) empty = false;
    }
    if (!empty) rows.push(obj);
  }
  return rows;
}

function appendRow_(name, obj) {
  var sh = sheet_(name);
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var target = lastDataRow_(sh) + 1;
  if (target > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  sh.getRange(target, 1, 1, headers.length)
    .setValues([headers.map(function (h) { return obj[h] === undefined ? '' : obj[h]; })]);
  boolColumns_(name, headers).forEach(function (col) {
    sh.getRange(target, col).setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  });
  invalidate_(name);
}

/** 1-based column numbers of the yes/no fields of a table. */
function boolColumns_(name, headers) {
  var def = SCHEMA[name], out = [];
  if (!def) return out;
  headers.forEach(function (h, i) {
    if (def.fields.some(function (f) { return f.name === h && f.type === 'bool'; })) out.push(i + 1);
  });
  return out;
}

function updateRow_(name, rowIndex, obj) {
  var sh = sheet_(name);
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var current = sh.getRange(rowIndex, 1, 1, headers.length).getValues()[0];
  var next = headers.map(function (h, i) { return obj[h] === undefined ? current[i] : obj[h]; });
  sh.getRange(rowIndex, 1, 1, headers.length).setValues([next]);
  invalidate_(name);
}

/**
 * One-time repair (0.2.1). Checkbox formatting on whole columns had filled
 * every empty row with FALSE, so the app saw ~1000 blank records and edits of a
 * blank row landed on a record without an ID. This clears the filler rows,
 * keeps checkboxes on real rows only and gives every record that lacks an ID
 * the next free one. Runs once, on the first request after deploy.
 */
var DATA_FIX_VERSION = '0.5.3';
function ensureDataFixed_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('DATA_FIX') === DATA_FIX_VERSION) return;
  withLock_(function () {
    if (props.getProperty('DATA_FIX') === DATA_FIX_VERSION) return;
    migrate_();
    props.setProperty('DATA_FIX', DATA_FIX_VERSION);
  });
}

/** Brings an existing data sheet up to this version. Safe to run more than once. */
function migrate_() {
  var ss = book_();
  var fresh = [];
  Object.keys(SCHEMA).forEach(function (name) {
    if (!ss.getSheetByName(name)) fresh.push(name);
    ensureSheet_(ss, name); // adds new sheets and new columns
  });
  repairSheets_();
  seedCostCenters_();
  seedNotificationTypes_();
  seedMakes_();
  // Departments added before 0.2.2 have no rule yet: whole company.
  readTableFromSheet_('Departments').forEach(function (d) {
    if (!d.CostAllocation) updateRow_('Departments', d.__row, { CostAllocation: 'Whole company' });
  });
  var settings = readTableFromSheet_('Settings');
  // 0.3.0: the count reminder is set in months.
  var oldReminder = findBy_(settings, 'Key', 'CountReminderDays');
  if (oldReminder && !findBy_(settings, 'Key', 'CountReminderMonths')) {
    updateRow_('Settings', oldReminder.__row, { Key: 'CountReminderMonths', Value: '3', UpdatedAt: now_(), UpdatedBy: 'setup',
      Description: DEFAULT_SETTINGS.filter(function (d) { return d[0] === 'CountReminderMonths'; })[0][2] });
    settings = readTableFromSheet_('Settings');
  }
  var wa = findBy_(settings, 'Key', 'WarrantyAlertDays');
  if (wa && String(wa.Value) === '') updateRow_('Settings', wa.__row, { Value: '30', Description: DEFAULT_SETTINGS.filter(function (d) { return d[0] === 'WarrantyAlertDays'; })[0][2], UpdatedAt: now_(), UpdatedBy: 'setup' });
  DEFAULT_SETTINGS.forEach(function (d) {
    if (!settings.some(function (r) { return r.Key === d[0]; })) {
      appendRow_('Settings', { Key: d[0], Value: d[1], Description: d[2], UpdatedAt: now_(), UpdatedBy: 'setup' });
    }
  });
  // Only new sheets get the full look; existing ones keep theirs (formatting all takes too long).
  fresh.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) return;
    formatSheet_(sh, name);
    var pos = SHEET_ORDER.indexOf(name);
    if (pos !== -1) { ss.setActiveSheet(sh); ss.moveActiveSheet(Math.min(pos + 1, ss.getSheets().length)); }
  });
}

function repairSheets_() {
  var ss = book_();
  var report = [];
  Object.keys(SCHEMA).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    var def = SCHEMA[name];
    var cols = sh.getLastColumn();
    var values = sh.getRange(1, 1, sh.getLastRow(), cols).getValues();
    var headers = values[0];
    var last = 1;
    for (var i = values.length - 1; i >= 1; i--) {
      if (values[i].some(function (v) { return !blankCell_(v); })) { last = i + 1; break; }
    }
    // Give records without an ID the next free one.
    var keyCol = def.key ? headers.indexOf(def.key) : -1;
    if (keyCol !== -1 && def.prefix) {
      var max = 0;
      values.slice(1, last).forEach(function (r) {
        var m = String(r[keyCol]).match(/(\d+)$/);
        if (m) max = Math.max(max, Number(m[1]));
      });
      for (var r = 1; r < last; r++) {
        if (blankCell_(values[r][keyCol]) && values[r].some(function (v) { return !blankCell_(v); })) {
          var id = def.prefix + '-' + pad_(++max, 3);
          sh.getRange(r + 1, keyCol + 1).setValue(id);
          report.push(name + ' row ' + (r + 1) + ' -> ' + id);
          appendRow_('AuditLog', { Timestamp: now_(), User: 'system', Table: name, RecordId: id,
            Action: 'repair', Field: def.key, OldValue: '', NewValue: id });
        }
      }
    }
    // Clear the filler rows below the data and keep checkboxes on real rows only.
    var maxRows = sh.getMaxRows();
    if (maxRows > last) {
      var below = sh.getRange(last + 1, 1, maxRows - last, cols);
      below.setDataValidation(null);
      below.clearContent();
    }
    if (last >= 2) {
      boolColumns_(name, headers).forEach(function (col) {
        sh.getRange(2, col, last - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
      });
    }
    invalidate_(name);
  });
  if (report.length) console.log('Repaired IDs: ' + report.join('; '));
  return report;
}

/** Writes the same values into some columns of many rows with one read and one write per column. */
function setColumns_(name, rowNumbers, values) {
  if (!rowNumbers.length) return;
  var sh = sheet_(name);
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var first = Math.min.apply(null, rowNumbers), last = Math.max.apply(null, rowNumbers);
  Object.keys(values).forEach(function (k) {
    var col = headers.indexOf(k) + 1;
    if (!col) return;
    var range = sh.getRange(first, col, last - first + 1, 1);
    var cur = range.getValues();
    rowNumbers.forEach(function (r) { cur[r - first][0] = values[k]; });
    range.setValues(cur);
  });
  invalidate_(name);
}

function audit_(userEmail, table, id, action, field, oldV, newV) {
  appendRow_('AuditLog', {
    Timestamp: now_(), User: userEmail, Table: table, RecordId: id, Action: action,
    Field: field, OldValue: oldV, NewValue: newV
  });
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw appError_('BUSY', 'The system is busy. Try again in a moment.');
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function findBy_(rows, key, value) {
  var v = String(value === undefined ? '' : value).trim().toLowerCase();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][key]).trim().toLowerCase() === v) return rows[i];
  }
  return null;
}

function nextId_(rows, key, prefix) {
  var max = 0;
  rows.forEach(function (r) {
    var m = String(r[key]).match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  return prefix + '-' + pad_(max + 1, 3);
}

function pick_(row, def) {
  var out = {};
  def.fields.forEach(function (f) { out[f.name] = row[f.name] === undefined ? '' : row[f.name]; });
  if (!def.system) STAMP_COLUMNS.forEach(function (c) { if (row[c] !== undefined) out[c] = row[c]; });
  return out;
}

function splitIds_(v) {
  if (Array.isArray(v)) return v.map(String).filter(String);
  return String(v || '').split(',').map(function (s) { return s.trim(); }).filter(String);
}

function truthy_(v) {
  return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1' || v === 'Yes';
}

function normForCompare_(v) {
  if (v === true || v === false) return String(v);
  return v === undefined || v === null ? '' : String(v);
}

function pad_(n, width) { var s = String(n); while (s.length < width) s = '0' + s; return s; }

function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }

function appError_(code, message) { var e = new Error(message); e.code = code; return e; }

// ===========================================================================
// Phase 4: accounting — depreciation, month close, disposals, Xero journal
// ===========================================================================

function monthIdx_(p) {
  var m = /^(\d{4})-(\d{2})/.exec(String(p || ''));
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : NaN;
}
function monthStr_(idx) { return Math.floor(idx / 12) + '-' + pad_(idx % 12 + 1, 2); }
function monthEnd_(p) {
  var m = /^(\d{4})-(\d{2})/.exec(String(p));
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).toISOString().slice(0, 10);
}
function cutoverMonth_() { return String(setting_('CutoverDate') || '2027-01-01').slice(0, 7); }
function salvage_() { var v = Number(setting_('SalvageValue')); return isNaN(v) || String(setting_('SalvageValue')) === '' ? 1 : v; }
function milli_(n) { return Math.round(Number(n) * 1000); }
function checkPeriod_(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ''))) throw appError_('INVALID', 'Choose a month like 2027-01.');
  if (monthIdx_(period) < monthIdx_(cutoverMonth_())) throw appError_('INVALID', 'Depreciation starts in ' + cutoverMonth_() + '.');
  return String(period);
}
function today_() { return ymd_(new Date()); }
function requireSuperAdmin_(user) {
  if (user.Role !== 'Admin') throw appError_('FORBIDDEN', 'Only an admin can do this.');
}

/**
 * The depreciation schedule of one asset: from `start` (YYYY-MM), `months` equal
 * instalments take the book value from `from` accumulated down to cost - salvage.
 * Assets from the old register start at the cut-over with their opening balance;
 * new assets start the month after purchase. Accounting never edits the schedule
 * directly: only an admin changes the remaining life.
 */
function sched_(a) {
  var cost = Number(a.Cost), salv = salvage_();
  if (!(cost > 0)) return { ok: false, reason: 'No cost' };
  if (String(a.DeprStart || '') !== '') {
    return { ok: true, explicit: true, start: String(a.DeprStart), from: Number(a.DeprFrom) || 0, months: Number(a.DeprMonths) || 0, cost: cost, salvage: salv };
  }
  var life = Number(a.LifeMonths) || 0;
  var cut = cutoverMonth_(), cutIdx = monthIdx_(cut);
  var pdIdx = monthIdx_(String(a.PurchaseDate || '').slice(0, 7));
  var hasOpen = String(a.OpeningAccumDepr) !== '' && a.OpeningAccumDepr !== null && a.OpeningAccumDepr !== undefined;
  var hasRem = String(a.RemainingMonths) !== '';
  var from, months;
  if (hasOpen) {
    from = Math.min(Number(a.OpeningAccumDepr) || 0, cost);
    if (hasRem) months = Number(a.RemainingMonths) || 0;
    else if (life > 0) months = Math.max(0, life - (isNaN(pdIdx) ? 0 : Math.max(0, cutIdx - pdIdx - 1)));
    else return { ok: false, reason: 'No useful life' };
    return { ok: true, start: cut, from: from, months: months, cost: cost, salvage: salv };
  }
  if (!(life > 0)) return { ok: false, reason: 'No useful life' };
  if (isNaN(pdIdx)) return { ok: false, reason: 'No purchase date' };
  if (pdIdx < cutIdx) {
    // Old asset with no opening balance: work it out from the purchase date.
    var k = Math.min(Math.max(0, cutIdx - pdIdx - 1), life);
    return { ok: true, start: cut, from: round3_(Math.max(0, cost - salv) * k / life), months: life - k, cost: cost, salvage: salv };
  }
  return { ok: true, start: monthStr_(pdIdx + 1), from: 0, months: life, cost: cost, salvage: salv };
}
/** Accumulated depreciation at the end of month p, from the schedule alone. */
function accumSched_(s, p) {
  var base = Math.max(0, s.cost - s.salvage - s.from);
  var k = monthIdx_(p) - monthIdx_(s.start) + 1;
  if (k <= 0 || s.months <= 0) return s.from;
  k = Math.min(k, s.months);
  return round3_(s.from + base * k / s.months);
}
/** Depreciation of one month, in thousandths (whole numbers, so sums are exact). */
function monthMilli_(s, p) {
  return milli_(accumSched_(s, p)) - milli_(accumSched_(s, monthStr_(monthIdx_(p) - 1)));
}
function linesIndex_() {
  var idx = {};
  readTable_('DeprLines').forEach(function (l) { (idx[l.AssetCode] = idx[l.AssetCode] || []).push({ period: String(l.Period), amount: Number(l.Amount) || 0 }); });
  return idx;
}
/** Accumulated depreciation of an asset at the end of month p. */
function accumAt_(a, p, linesIdx) {
  var s = sched_(a);
  if (!s.ok) return Number(a.OpeningAccumDepr) || 0;
  var pre = monthIdx_(s.start) - 1;
  if (monthIdx_(p) >= pre) return accumSched_(s, p);
  var back = 0;
  ((linesIdx || {})[a.AssetCode] || []).forEach(function (l) { if (monthIdx_(l.period) > monthIdx_(p) && monthIdx_(l.period) <= pre) back += l.amount; });
  return round3_(Math.max(0, s.from - back));
}
function deprInfo_(a) {
  var s = sched_(a);
  if (!s.ok) return { ok: false, reason: s.reason };
  var base = Math.max(0, s.cost - s.salvage - s.from);
  return { ok: true, start: s.start, months: s.months, monthly: s.months > 0 ? round3_(base / s.months) : 0, changed: !!s.explicit };
}
function depreciable_(a, p) {
  if (a.Status === 'Under review') return false;
  if (a.Status === 'Disposed') return String(a.DisposedAt || '').slice(0, 7) >= p;
  return true;
}

function appendRows_(name, objs) {
  if (!objs.length) return;
  var sh = sheet_(name);
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var target = lastDataRow_(sh) + 1;
  var need = target + objs.length - 1;
  if (need > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows() + 50);
  sh.getRange(target, 1, objs.length, headers.length)
    .setValues(objs.map(function (o) { return headers.map(function (h) { return o[h] === undefined ? '' : o[h]; }); }));
  invalidate_(name);
}
/** Empties the rows of a table that match; they are the newest rows, so the gap is at the end. */
function clearRowsWhere_(name, pred) {
  var sh = sheet_(name);
  var rows = readTableFromSheet_(name).filter(pred).map(function (r) { return r.__row; }).sort(function (x, y) { return x - y; });
  var cols = sh.getLastColumn();
  var i = 0;
  while (i < rows.length) {
    var j = i;
    while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j++;
    sh.getRange(rows[i], 1, rows[j] - rows[i] + 1, cols).clearContent();
    i = j + 1;
  }
  invalidate_(name);
}

function runsApproved_() {
  return readTable_('DeprRuns').filter(function (r) { return r.Status === 'Approved'; })
    .sort(function (x, y) { return monthIdx_(x.Period) - monthIdx_(y.Period); });
}
function nextPeriod_() {
  var runs = runsApproved_();
  return runs.length ? monthStr_(monthIdx_(runs[runs.length - 1].Period) + 1) : cutoverMonth_();
}
function salesMap_(period) {
  var m = {};
  readTable_('SalesMonthly').forEach(function (r) { if (String(r.Period) === period) m[r.CostCenterId] = Number(r.Sales) || 0; });
  return m;
}

/** Splits an amount (thousandths) by weights; the leftover thousandths go to the largest remainders. */
function splitMilli_(amount, weights) {
  var sum = weights.reduce(function (s, w) { return s + w; }, 0);
  var shares = weights.map(function (w) { return Math.floor(amount * w / sum); });
  var left = amount - shares.reduce(function (s, v) { return s + v; }, 0);
  var order = weights.map(function (w, i) { return { i: i, r: amount * w / sum - shares[i] }; })
    .sort(function (x, y) { return y.r - x.r || x.i - y.i; });
  for (var k = 0; k < left; k++) shares[order[k].i] += 1;
  return shares;
}

/** Works out a month from the schedules, the cost-centre rules and the sales entered. */
function computePeriod_(period) {
  var t = { Locations: readTable_('Locations'), Departments: readTable_('Departments') };
  var cats = {}, ccName = {}, activeCc = [];
  readTable_('Categories').forEach(function (c) { cats[c.CategoryId] = c; });
  readTable_('CostCenters').forEach(function (c) { ccName[c.CostCenterId] = c.Name; if (truthy_(c.Active)) activeCc.push(String(c.CostCenterId)); });
  var sales = salesMap_(period);
  var groups = {}, accum = {}, lines = [], issues = [], noAccount = {}, total = 0;
  readTable_('Assets').forEach(function (a) {
    if (!depreciable_(a, period)) return;
    var s = sched_(a);
    if (!s.ok) { if (a.Status !== 'Disposed') issues.push({ code: a.AssetCode, name: a.Name, issue: s.reason }); return; }
    if (s.months <= 0 && s.from < s.cost - s.salvage - 0.0005) issues.push({ code: a.AssetCode, name: a.Name, issue: 'No months left but not fully depreciated' });
    var amt = monthMilli_(s, period);
    if (amt <= 0) return;
    var cat = cats[a.CategoryId] || {};
    if (!cat.DeprExpenseAccount || !cat.AccumDeprAccount) noAccount[cat.Name || '(no category)'] = true;
    var cc = costCentersFor_(a, t);
    var gkey = cc.whole ? 'ALL' : cc.ids.slice().sort().join(',');
    var key = gkey + '|' + (cat.DeprExpenseAccount || '');
    var g = groups[key] || (groups[key] = { gkey: gkey, account: cat.DeprExpenseAccount || '', amount: 0 });
    g.amount += amt;
    accum[cat.AccumDeprAccount || ''] = (accum[cat.AccumDeprAccount || ''] || 0) + amt;
    lines.push({ AssetCode: a.AssetCode, Amount: amt / 1000, ExpenseAccount: cat.DeprExpenseAccount || '', AccumAccount: cat.AccumDeprAccount || '' });
    total += amt;
  });
  var alloc = {}, missingSales = {};
  Object.keys(groups).forEach(function (k) {
    var g = groups[k];
    var ids = g.gkey === 'ALL' ? activeCc : g.gkey.split(',');
    var shares;
    if (ids.length === 1) shares = [g.amount];
    else {
      var w = ids.map(function (id) { return milli_(sales[id] || 0); });
      if (w.reduce(function (s, v) { return s + v; }, 0) <= 0) {
        ids.forEach(function (id) { missingSales[id] = true; });
        return;
      }
      shares = splitMilli_(g.amount, w);
    }
    ids.forEach(function (id, i) {
      if (!shares[i]) return;
      var ak = id + '|' + g.account;
      alloc[ak] = alloc[ak] || { CostCenterId: id, CostCenter: ccName[id] || id, ExpenseAccount: g.account, amount: 0 };
      alloc[ak].amount += shares[i];
    });
  });
  var blockers = [];
  var ms = Object.keys(missingSales).map(function (id) { return ccName[id] || id; });
  if (ms.length) blockers.push('Enter the sales of this month for: ' + ms.join(', ') + '.');
  return {
    period: period, total: total / 1000, assets: lines.length, lines: lines, issues: issues,
    notices: Object.keys(noAccount).length ? ['Set the Xero accounts on these categories before exporting the journal: ' + Object.keys(noAccount).join(', ') + '.'] : [],
    blockers: blockers,
    alloc: Object.keys(alloc).map(function (k) { var x = alloc[k]; return { CostCenterId: x.CostCenterId, CostCenter: x.CostCenter, ExpenseAccount: x.ExpenseAccount, Amount: x.amount / 1000 }; })
      .sort(function (x, y) { return x.CostCenter < y.CostCenter ? -1 : x.CostCenter > y.CostCenter ? 1 : 0; }),
    accum: Object.keys(accum).map(function (k) { return { AccumAccount: k, Amount: accum[k] / 1000 }; })
  };
}

function deprView_(user, period) {
  requireAccounting_(user);
  var runs = runsApproved_();
  var next = nextPeriod_();
  var p = period ? checkPeriod_(period) : next;
  var approved = findBy_(runs, 'Period', p);
  var out;
  if (approved) {
    var lines = readTable_('DeprLines').filter(function (l) { return String(l.Period) === p; });
    var names = {};
    readTable_('CostCenters').forEach(function (c) { names[c.CostCenterId] = c.Name; });
    var acc = {};
    lines.forEach(function (l) { acc[l.AccumAccount] = (acc[l.AccumAccount] || 0) + milli_(l.Amount); });
    out = { period: p, total: Number(approved.Total) || 0, assets: Number(approved.AssetCount) || 0, issues: [], notices: [], blockers: [],
      lines: lines.map(function (l) { return { AssetCode: l.AssetCode, Amount: Number(l.Amount), ExpenseAccount: l.ExpenseAccount, AccumAccount: l.AccumAccount }; }),
      alloc: readTable_('DeprAlloc').filter(function (r) { return String(r.Period) === p; }).map(function (r) {
        return { CostCenterId: r.CostCenterId, CostCenter: names[r.CostCenterId] || r.CostCenterId, ExpenseAccount: r.ExpenseAccount, Amount: Number(r.Amount) };
      }).sort(function (x, y) { return x.CostCenter < y.CostCenter ? -1 : x.CostCenter > y.CostCenter ? 1 : 0; }),
      accum: Object.keys(acc).map(function (k) { return { AccumDeprAccount: k, AccumAccount: k, Amount: acc[k] / 1000 }; }),
      status: 'Approved', approvedAt: approved.ApprovedAt, approvedBy: approved.ApprovedBy };
  } else {
    if (monthIdx_(p) > monthIdx_(next)) throw appError_('INVALID', 'Approve ' + next + ' first.');
    out = computePeriod_(p);
    out.status = 'Draft';
  }
  out.sales = salesMap_(p);
  out.costCenters = readTable_('CostCenters').filter(function (c) { return truthy_(c.Active); })
    .map(function (c) { return { id: c.CostCenterId, name: c.Name }; });
  out.nextPeriod = next;
  out.cutover = cutoverMonth_();
  out.runs = runs.map(function (r) { return { Period: r.Period, Total: Number(r.Total) || 0, AssetCount: Number(r.AssetCount) || 0, ApprovedBy: r.ApprovedBy, ApprovedAt: r.ApprovedAt }; });
  out.canApprove = out.status === 'Draft' && p === next && !out.blockers.length;
  out.canReopen = user.Role === 'Admin' && out.status === 'Approved' && runs.length > 0 && runs[runs.length - 1].Period === p;
  return out;
}

function saveSales_(user, period, entries) {
  requireAccounting_(user);
  var p = checkPeriod_(period);
  if (!Array.isArray(entries) || !entries.length) throw appError_('INVALID', 'Nothing to save.');
  withLock_(function () {
    if (findBy_(runsApproved_(), 'Period', p)) throw appError_('INVALID', p + ' is already approved. An admin must reopen it first.');
    var known = {};
    readTableFromSheet_('CostCenters').forEach(function (c) { known[c.CostCenterId] = true; });
    var rows = readTableFromSheet_('SalesMonthly');
    var add = [];
    entries.forEach(function (e) {
      var id = String(e.CostCenterId || '');
      if (!known[id]) throw appError_('INVALID', 'Unknown cost centre ' + id + '.');
      var n = Number(e.Sales);
      if (e.Sales === '' || e.Sales === null || e.Sales === undefined || isNaN(n) || n < 0 || n > 1e9) throw appError_('INVALID', 'Sales must be a number of zero or more.');
      var key = p + '|' + id;
      var ex = findBy_(rows, 'SalesKey', key);
      var rec = { SalesKey: key, Period: p, CostCenterId: id, Sales: round3_(n), EnteredAt: now_(), EnteredBy: user.Email };
      if (ex) {
        if (Number(ex.Sales) !== rec.Sales) audit_(user.Email, 'SalesMonthly', key, 'update', 'Sales', ex.Sales, rec.Sales);
        updateRow_('SalesMonthly', ex.__row, rec);
      } else { add.push(rec); audit_(user.Email, 'SalesMonthly', key, 'create', 'Sales', '', rec.Sales); }
    });
    appendRows_('SalesMonthly', add);
  });
  return deprView_(user, p);
}

function approveRun_(user, period) {
  requireAccounting_(user);
  var p = checkPeriod_(period);
  withLock_(function () {
    var runs = runsApproved_();
    if (findBy_(runs, 'Period', p)) throw appError_('INVALID', p + ' is already approved.');
    if (p !== nextPeriod_()) throw appError_('INVALID', 'Approve ' + nextPeriod_() + ' first.');
    var c = computePeriod_(p);
    if (c.blockers.length) throw appError_('INVALID', c.blockers[0]);
    appendRows_('DeprLines', c.lines.map(function (l) { return { Period: p, AssetCode: l.AssetCode, Amount: l.Amount, ExpenseAccount: l.ExpenseAccount, AccumAccount: l.AccumAccount }; }));
    appendRows_('DeprAlloc', c.alloc.map(function (r) { return { Period: p, CostCenterId: r.CostCenterId, ExpenseAccount: r.ExpenseAccount, Amount: r.Amount }; }));
    appendRows_('DeprRuns', [{ Period: p, Status: 'Approved', ApprovedAt: now_(), ApprovedBy: user.Email, Total: c.total, AssetCount: c.assets }]);
    audit_(user.Email, 'DeprRuns', p, 'approve', 'Total', '', c.total);
  });
  return deprView_(user, p);
}

function reopenRun_(user, period) {
  requireSuperAdmin_(user);
  var p = checkPeriod_(period);
  withLock_(function () {
    var runs = runsApproved_();
    if (!findBy_(runs, 'Period', p)) throw appError_('INVALID', p + ' is not approved.');
    if (runs[runs.length - 1].Period !== p) throw appError_('INVALID', 'Reopen ' + runs[runs.length - 1].Period + ' first; months are closed in order.');
    clearRowsWhere_('DeprLines', function (r) { return String(r.Period) === p; });
    clearRowsWhere_('DeprAlloc', function (r) { return String(r.Period) === p; });
    clearRowsWhere_('DeprRuns', function (r) { return String(r.Period) === p; });
    audit_(user.Email, 'DeprRuns', p, 'reopen', 'Status', 'Approved', 'Open');
  });
  return deprView_(user, p);
}

/** From the first month that is not approved yet, the asset's schedule runs over `remaining` more months. */
function lifeChange_(user, code, remaining, reason) {
  requireSuperAdmin_(user);
  var months = Number(remaining);
  if (!/^\d+$/.test(String(remaining)) || months < 1 || months > 600) throw appError_('INVALID', 'Enter the months left, from 1 to 600.');
  var why = String(reason || '').trim();
  if (why.length < 3) throw appError_('INVALID', 'Write the reason for the change.');
  return withLock_(function () {
    var a = findBy_(readTableFromSheet_('Assets'), 'AssetCode', String(code || '').toUpperCase());
    if (!a) throw appError_('NOT_FOUND', 'Asset not found.');
    if (a.Status === 'Disposed' || a.Status === 'Under review') throw appError_('INVALID', 'This asset cannot be changed now.');
    var s = sched_(a);
    if (!s.ok) throw appError_('INVALID', 'Fill the cost, purchase date and useful life first (' + s.reason + ').');
    var e = nextPeriod_();
    var from = accumAt_(a, monthStr_(monthIdx_(e) - 1), linesIndex_());
    var upd = { DeprStart: e, DeprFrom: from, DeprMonths: months, UpdatedAt: now_(), UpdatedBy: user.Email };
    updateRow_('Assets', a.__row, upd);
    audit_(user.Email, 'Assets', a.AssetCode, 'update', 'DeprMonths', s.months + ' from ' + s.start, months + ' from ' + e + ' (' + why.slice(0, 120) + ')');
    var fresh = findBy_(readTableFromSheet_('Assets'), 'AssetCode', a.AssetCode);
    return { asset: assetView_(fresh, true), effective: e };
  });
}

// ---------------------------------------------------------------- disposals

function disposalView_(d, finance) {
  var a = assetByCode_(d.AssetCode) || {};
  var out = { DisposalId: d.DisposalId, AssetCode: d.AssetCode, AssetName: a.Name || '', Location: a.LocationId ? locName_(a.LocationId) : '',
    Reason: d.Reason, Notes: d.Notes || '', Status: d.Status, RequestedAt: d.RequestedAt, RequestedBy: d.RequestedBy,
    RequestedByName: userName_(d.RequestedBy), DecidedAt: d.DecidedAt || '', DecidedBy: d.DecidedBy || '', DecisionNote: d.DecisionNote || '' };
  if (finance) {
    ['DisposalDate', 'Proceeds', 'Cost', 'AccumDepr', 'Nbv', 'GainLoss'].forEach(function (k) { out[k] = d[k] === undefined ? '' : d[k]; });
  }
  return out;
}

function disposals_(user) {
  var fin = isAdmin_(user);
  var mine = myLocations_(user);
  var rows = readTable_('Disposals').filter(function (d) {
    if (fin) return true;
    if (String(d.RequestedBy).toLowerCase() === user.Email) return true;
    var a = assetByCode_(d.AssetCode);
    return user.Role === 'Manager' && a && mine.indexOf(String(a.LocationId)) !== -1;
  });
  return { disposals: rows.map(function (d) { return disposalView_(d, fin); }).reverse() };
}

function createDisposal_(user, asset, reason, notes) {
  if (DISPOSAL_REASONS.indexOf(reason) === -1) throw appError_('INVALID', 'Choose why the asset leaves: ' + DISPOSAL_REASONS.join(', ') + '.');
  if (['Active', 'In maintenance', 'Missing'].indexOf(asset.Status) === -1) throw appError_('INVALID', 'Only an active asset can be disposed of.');
  var rows = readTableFromSheet_('Disposals');
  if (rows.some(function (d) { return d.AssetCode === asset.AssetCode && d.Status === 'Requested'; })) {
    throw appError_('INVALID', 'This asset already has a disposal waiting for accounting.');
  }
  var rec = { DisposalId: nextId_(rows, 'DisposalId', 'DSP'), AssetCode: asset.AssetCode, Reason: reason, Notes: longText_('Notes', notes, 300),
    Status: 'Requested', RequestedAt: now_(), RequestedBy: user.Email, UpdatedAt: now_(), UpdatedBy: user.Email };
  appendRow_('Disposals', rec);
  audit_(user.Email, 'Disposals', rec.DisposalId, 'create', 'Reason', '', reason + ' ' + asset.AssetCode);
  return rec;
}

function requestDisposal_(user, code, reason, notes) {
  var asset = assetByCode_(code);
  if (!asset) throw appError_('NOT_FOUND', 'Asset not found.');
  if (!canActOnAsset_(user, asset)) throw appError_('FORBIDDEN', 'You can ask to dispose only of assets at your locations.');
  return withLock_(function () {
    var rec = createDisposal_(user, asset, reason, notes);
    notify_(usersWithRole_(['Accounting', 'Admin']).filter(function (e) { return e !== user.Email; }),
      userName_(user.Email) + ' asks to dispose of ' + asset.Name + ' (' + asset.AssetCode + '): ' + reason + '.', '#/disposals', 'DisposalRequested');
    return { disposal: disposalView_(rec, isAdmin_(user)) };
  });
}

function executeDisposal_(user, rec, values) {
  var asset = assetByCode_(rec.AssetCode);
  if (!asset) throw appError_('NOT_FOUND', 'Asset not found.');
  var date = String(values.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw appError_('INVALID', 'Enter the disposal date as YYYY-MM-DD.');
  if (date > today_()) throw appError_('INVALID', 'The disposal date cannot be in the future.');
  var m = date.slice(0, 7);
  if (monthIdx_(m) < monthIdx_(cutoverMonth_())) throw appError_('INVALID', 'The date cannot be before ' + cutoverMonth_() + '.');
  var runs = runsApproved_();
  if (runs.length && monthIdx_(m) < monthIdx_(runs[runs.length - 1].Period)) {
    throw appError_('INVALID', 'Depreciation is already approved after that date. Use a date in ' + runs[runs.length - 1].Period + ' or later, or ask an admin to reopen the month.');
  }
  var proceeds = values.proceeds === '' || values.proceeds === undefined ? 0 : Number(values.proceeds);
  if (isNaN(proceeds) || proceeds < 0) throw appError_('INVALID', 'The sale proceeds must be zero or more.');
  if (rec.Reason !== 'Sold' && proceeds > 0) throw appError_('INVALID', 'Proceeds are only for an asset that was sold.');
  var cost = Number(asset.Cost) || 0;
  var accum = accumAt_(asset, m, linesIndex_());
  var nbv = round3_(cost - accum), gl = round3_(proceeds - nbv);
  updateRow_('Assets', asset.__row, { Status: 'Disposed', DisposedAt: date, UpdatedAt: now_(), UpdatedBy: user.Email });
  audit_(user.Email, 'Assets', asset.AssetCode, 'update', 'Status', asset.Status, 'Disposed');
  var upd = { Status: 'Done', DisposalDate: date, Proceeds: round3_(proceeds), Cost: cost, AccumDepr: accum, Nbv: nbv, GainLoss: gl,
    DecidedAt: now_(), DecidedBy: user.Email, DecisionNote: longText_('Note', values.note, 300), UpdatedAt: now_(), UpdatedBy: user.Email };
  updateRow_('Disposals', rec.__row, upd);
  audit_(user.Email, 'Disposals', rec.DisposalId, 'update', 'Status', 'Requested', 'Done');
  return Object.assign({}, rec, upd);
}

function decideDisposal_(user, id, decision, values) {
  requireAccounting_(user);
  return withLock_(function () {
    var rec = findBy_(readTableFromSheet_('Disposals'), 'DisposalId', String(id || ''));
    if (!rec) throw appError_('NOT_FOUND', 'Disposal not found.');
    if (rec.Status !== 'Requested') throw appError_('INVALID', 'This disposal has already been decided.');
    var asset = assetByCode_(rec.AssetCode) || {};
    var done;
    if (decision === 'Reject') {
      var note = longText_('Note', values.note, 300);
      if (!String(note).trim()) throw appError_('INVALID', 'Write why it is rejected.');
      updateRow_('Disposals', rec.__row, { Status: 'Rejected', DecidedAt: now_(), DecidedBy: user.Email, DecisionNote: note, UpdatedAt: now_(), UpdatedBy: user.Email });
      audit_(user.Email, 'Disposals', rec.DisposalId, 'update', 'Status', 'Requested', 'Rejected');
      done = Object.assign({}, rec, { Status: 'Rejected', DecidedAt: now_(), DecidedBy: user.Email, DecisionNote: note });
      notify_(rec.RequestedBy, 'Disposal of ' + (asset.Name || rec.AssetCode) + ' was rejected: ' + note, '#/scan/' + rec.AssetCode, 'DisposalDecided');
    } else if (decision === 'Approve') {
      done = executeDisposal_(user, rec, values);
      notify_(rec.RequestedBy, 'Disposal of ' + (asset.Name || rec.AssetCode) + ' was approved.', '#/scan/' + rec.AssetCode, 'DisposalDecided');
    } else throw appError_('INVALID', 'Approve or reject.');
    return { disposal: disposalView_(done, true) };
  });
}

/** Accounting disposes of an asset directly, with no request first. */
function disposeNow_(user, code, reason, values) {
  requireAccounting_(user);
  var asset = assetByCode_(code);
  if (!asset) throw appError_('NOT_FOUND', 'Asset not found.');
  return withLock_(function () {
    var rec = createDisposal_(user, asset, reason, values.notes);
    rec.__row = findBy_(readTableFromSheet_('Disposals'), 'DisposalId', rec.DisposalId).__row;
    var done = executeDisposal_(user, rec, values);
    return { disposal: disposalView_(done, true) };
  });
}

// ------------------------------------------------------------------ journal

function journal_(user, period) {
  requireAccounting_(user);
  var p = checkPeriod_(period);
  var run = findBy_(runsApproved_(), 'Period', p);
  if (!run) throw appError_('INVALID', 'Approve ' + p + ' before exporting its journal.');
  var trackName = String(setting_('XeroTrackingName') || ''), tax = String(setting_('XeroTaxRate') || '');
  var ccName = {};
  readTable_('CostCenters').forEach(function (c) { ccName[c.CostCenterId] = c.Name; });
  var narr = 'Depreciation ' + p, date = monthEnd_(p), out = [], problems = [];
  function line(desc, account, amountMilli, tracking, what) {
    if (!account) { problems.push(what); return; }
    if (!amountMilli) return;
    out.push({ Narration: narr, Date: date, Description: desc, AccountCode: account, TaxRate: tax, Amount: amountMilli / 1000,
      TrackingName1: tracking ? trackName : '', TrackingOption1: tracking || '' });
  }
  readTable_('DeprAlloc').filter(function (r) { return String(r.Period) === p; }).forEach(function (r) {
    line('Depreciation expense', r.ExpenseAccount, milli_(r.Amount), ccName[r.CostCenterId] || r.CostCenterId, 'a depreciation expense account on a category');
  });
  var acc = {};
  readTable_('DeprLines').filter(function (r) { return String(r.Period) === p; }).forEach(function (r) {
    if (!r.AccumAccount) problems.push('an accumulated depreciation account on a category');
    acc[r.AccumAccount] = (acc[r.AccumAccount] || 0) + milli_(r.Amount);
  });
  Object.keys(acc).forEach(function (k) { line('Accumulated depreciation', k, -acc[k], '', 'an accumulated depreciation account on a category'); });
  // Disposals dated in this month.
  var cats = {}, t = { Locations: readTable_('Locations'), Departments: readTable_('Departments') };
  readTable_('Categories').forEach(function (c) { cats[c.CategoryId] = c; });
  readTable_('Disposals').filter(function (d) { return d.Status === 'Done' && String(d.DisposalDate).slice(0, 7) === p; }).forEach(function (d) {
    var a = assetByCode_(d.AssetCode) || {};
    var c = cats[a.CategoryId] || {};
    var cc = costCentersFor_(a, t);
    var track = !cc.whole && cc.ids.length === 1 ? (ccName[cc.ids[0]] || '') : '';
    var desc = 'Disposal ' + d.AssetCode + ' ' + d.Reason;
    line(desc + ' - cost', c.AssetAccount, -milli_(d.Cost), '', 'the asset account on a category');
    line(desc + ' - accumulated depreciation', c.AccumDeprAccount, milli_(d.AccumDepr), '', 'an accumulated depreciation account on a category');
    if (milli_(d.Proceeds) > 0) line(desc + ' - proceeds', setting_('DisposalProceedsAccount'), milli_(d.Proceeds), '', 'DisposalProceedsAccount in Settings');
    line(desc + ' - ' + (Number(d.GainLoss) >= 0 ? 'gain' : 'loss'), setting_('DisposalGainLossAccount'), -milli_(d.GainLoss), track, 'DisposalGainLossAccount in Settings');
  });
  if (problems.length) {
    var uniq = problems.filter(function (x, i) { return problems.indexOf(x) === i; });
    throw appError_('INVALID', 'Fill in ' + uniq.join(', ') + ' first.');
  }
  var net = out.reduce(function (s, l) { return s + milli_(l.Amount); }, 0);
  return { period: p, filename: 'Xero journal ' + p + '.csv', lines: out, balance: net / 1000 };
}

// ------------------------------------------------------------------ reports

function registerReport_(user, period) {
  if (!isFinance_(user)) throw appError_('FORBIDDEN', 'Only finance can see this.');
  var last = runsApproved_();
  var p = period ? String(period) : (last.length ? last[last.length - 1].Period : monthStr_(monthIdx_(cutoverMonth_()) - 1));
  if (isNaN(monthIdx_(p))) throw appError_('INVALID', 'Choose a month like 2027-01.');
  var cats = {}, lines = linesIndex_();
  readTable_('Categories').forEach(function (c) { cats[c.CategoryId] = c; });
  var rows = [], tot = { cost: 0, accum: 0, nbv: 0 };
  readTable_('Assets').forEach(function (a) {
    if (a.Status === 'Under review') return;
    if (a.Status === 'Disposed' && String(a.DisposedAt || '').slice(0, 7) < p) return;
    var cost = Number(a.Cost) || 0;
    var accum = round3_(Math.min(cost, accumAt_(a, p, lines)));
    var nbv = round3_(cost - accum), info = deprInfo_(a);
    rows.push({ AssetCode: a.AssetCode, Name: a.Name, Category: (cats[a.CategoryId] || {}).Name || '', Location: locName_(a.LocationId),
      Status: a.Status, PurchaseDate: a.PurchaseDate || '', Cost: cost, AccumDepr: accum, Nbv: nbv,
      Monthly: info.ok ? info.monthly : '', MonthsLeft: info.ok ? info.months : '',
      FullyDepreciated: cost > 0 && nbv <= salvage_() + 0.0005 });
    tot.cost += cost; tot.accum += accum; tot.nbv += nbv;
  });
  return { period: p, rows: rows, totals: { cost: round3_(tot.cost), accum: round3_(tot.accum), nbv: round3_(tot.nbv) } };
}

/** Opening balances of the old register against a recalculation from each purchase date. */
function openingCheck_(user) {
  requireAccounting_(user);
  var cutIdx = monthIdx_(cutoverMonth_()), salv = salvage_();
  var rows = [];
  readTable_('Assets').forEach(function (a) {
    if (a.Status === 'Under review') return;
    var cost = Number(a.Cost) || 0, life = Number(a.LifeMonths) || 0, pd = monthIdx_(String(a.PurchaseDate || '').slice(0, 7));
    if (!(cost > 0) || !(life > 0) || isNaN(pd) || pd >= cutIdx) return;
    var k = Math.min(Math.max(0, cutIdx - pd - 1), life);
    var calc = round3_(Math.max(0, cost - salv) * k / life);
    var booked = String(a.OpeningAccumDepr) === '' ? null : Number(a.OpeningAccumDepr);
    rows.push({ AssetCode: a.AssetCode, Name: a.Name, PurchaseDate: a.PurchaseDate, Cost: cost, LifeMonths: life,
      Booked: booked, Recalculated: calc, Difference: booked === null ? null : round3_(booked - calc),
      Flag: booked !== null && Math.abs(booked - calc) > 1 });
  });
  return { rows: rows, flagged: rows.filter(function (r) { return r.Flag; }).length };
}


// ----- Phase 5: dashboard (access: Users.DashboardAccess)

function requireDashboard_(user) {
  if (!truthy_(user.DashboardAccess)) throw appError_('FORBIDDEN', 'You do not have access to the dashboard.');
}
function dayDiff_(a, b) {
  var x = new Date(String(a).replace(' ', 'T')), y = new Date(String(b).replace(' ', 'T'));
  if (isNaN(x) || isNaN(y)) return null;
  return (y - x) / 86400000;
}
/** The month the dashboard reports on: the last approved month, else the opening balance month before cutover. */
function dashPeriod_(asOf) {
  var last = runsApproved_();
  var months = [], first = monthIdx_(cutoverMonth_()) - 1;
  var end = last.length ? monthIdx_(last[last.length - 1].Period) : first;
  for (var i = end; i >= first; i--) months.push(monthStr_(i));
  var p = asOf && months.indexOf(String(asOf)) !== -1 ? String(asOf) : months[0];
  return { p: p, prev: monthStr_(monthIdx_(p) - 1), months: months };
}
function dashLookups_() {
  var o = { cats: {}, brands: {}, deps: {}, locs: {} };
  readTable_('Categories').forEach(function (c) { o.cats[c.CategoryId] = c; });
  readTable_('Brands').forEach(function (b) { o.brands[b.BrandId] = b.Name; });
  readTable_('Departments').forEach(function (d) { o.deps[d.DepartmentId] = d.Name; });
  readTable_('Locations').forEach(function (l) { o.locs[l.LocationId] = l; });
  return o;
}
function dashLocName_(lk, id) { return id ? (lk.locs[id] ? locName_(id) : id) : 'No location'; }
function nbvAt_(a, p, lines) {
  var cost = Number(a.Cost) || 0;
  return cost - Math.min(cost, accumAt_(a, p, lines));
}
/** Was the asset in the books at the end of month p (bought by then, not disposed by then)? */
function inBooksAt_(a, p) {
  if (a.Status === 'Under review') return false;
  var bought = String(a.PurchaseDate || '').slice(0, 7);
  if (bought && bought > p) return false;
  if (a.Status === 'Disposed' && String(a.DisposedAt || '').slice(0, 7) <= p) return false;
  return true;
}

/** Overview: count, cost and book value of tangible assets in use, with filters and a month-on-month comparison. */
function dashOverview_(user, q) {
  requireDashboard_(user);
  q = q || {};
  var per = dashPeriod_(q.asOf), lk = dashLookups_(), lines = linesIndex_();
  var split = { location: {}, category: {}, type: {}, brand: {}, department: {} };
  var typeNames = {}; readTable_('Types').forEach(function (t) { typeNames[t.TypeId] = t.Name; });
  var cur = { count: 0, cost: 0, nbv: 0 }, prev = { count: 0, nbv: 0 };
  var excluded = { underReview: 0, intangible: 0, noCost: 0 };
  function add(dim, key, name, cost, nbv) {
    var o = split[dim][key] || (split[dim][key] = { name: name, count: 0, cost: 0, nbv: 0 });
    o.count += 1; o.cost += cost; o.nbv += nbv;
  }
  readTable_('Assets').forEach(function (a) {
    var cat = lk.cats[a.CategoryId];
    if (a.Status === 'Under review') { excluded.underReview += 1; return; }
    if (cat && cat.AssetKind === 'Intangible') { if (a.Status !== 'Disposed') excluded.intangible += 1; return; }
    if (q.locationId && a.LocationId !== q.locationId) return;
    if (q.categoryId && a.CategoryId !== q.categoryId) return;
    if (q.brandId && a.BrandId !== q.brandId) return;
    var cost = Number(a.Cost) || 0;
    if (inBooksAt_(a, per.prev)) { prev.count += 1; prev.nbv += nbvAt_(a, per.prev, lines); }
    if (!inBooksAt_(a, per.p)) return;
    if (!cost) excluded.noCost += 1;
    var nbv = nbvAt_(a, per.p, lines);
    add('location', a.LocationId || '-', dashLocName_(lk, a.LocationId), cost, nbv);
    add('category', a.CategoryId || '-', cat ? cat.Name : 'No category', cost, nbv);
    add('type', a.TypeId || '-', a.TypeId ? (typeNames[a.TypeId] || a.TypeId) : 'No type', cost, nbv);
    add('brand', a.BrandId || '-', a.BrandId ? (lk.brands[a.BrandId] || a.BrandId) : 'No brand', cost, nbv);
    add('department', a.DepartmentId || '-', a.DepartmentId ? (lk.deps[a.DepartmentId] || a.DepartmentId) : 'No department', cost, nbv);
    cur.count += 1; cur.cost += cost; cur.nbv += nbv;
  });
  var out = {};
  Object.keys(split).forEach(function (dim) {
    out[dim] = Object.keys(split[dim]).map(function (k) {
      var o = split[dim][k];
      return { id: k === '-' ? '' : k, name: o.name, count: o.count, cost: round3_(o.cost), nbv: round3_(o.nbv) };
    }).sort(function (x, y) { return y.nbv - x.nbv; });
  });
  return { asOf: per.p, months: per.months, previous: per.prev,
    totals: { count: cur.count, cost: round3_(cur.cost), accum: round3_(cur.cost - cur.nbv), nbv: round3_(cur.nbv) },
    before: { count: prev.count, nbv: round3_(prev.nbv) },
    split: out, excluded: excluded,
    options: { locations: readTable_('Locations').map(function (l) { return { id: l.LocationId, name: locName_(l.LocationId) }; }),
      categories: Object.keys(lk.cats).map(function (k) { return { id: k, name: lk.cats[k].Name }; }),
      brands: Object.keys(lk.brands).map(function (k) { return { id: k, name: lk.brands[k] }; }) } };
}

/** Depreciation: roll-forward from the opening balance to the month, monthly charge by account, fully depreciated assets. Includes intangibles. */
function dashDepr_(user, q) {
  requireDashboard_(user);
  q = q || {};
  var per = dashPeriod_(q.asOf), lines = linesIndex_(), lk = dashLookups_();
  var open = monthStr_(monthIdx_(cutoverMonth_()) - 1);
  var from = monthStr_(monthIdx_(open) + 1);
  var r = { opening: 0, additions: 0, disposals: 0, depreciation: 0, closing: 0 }, full = [];
  var assets = readTable_('Assets').filter(function (a) { return a.Status !== 'Under review'; });
  assets.forEach(function (a) {
    var cost = Number(a.Cost) || 0;
    if (inBooksAt_(a, open)) r.opening += nbvAt_(a, open, lines);
    var bought = String(a.PurchaseDate || '').slice(0, 7);
    if (bought > open && bought <= per.p) r.additions += cost;
    if (a.Status === 'Disposed') {
      var d = String(a.DisposedAt || '').slice(0, 7);
      if (d > open && d <= per.p) r.disposals += nbvAt_(a, monthStr_(monthIdx_(d) - 1), lines);
    }
    if (inBooksAt_(a, per.p)) {
      var nbv = nbvAt_(a, per.p, lines);
      r.closing += nbv;
      if (cost > 0 && nbv <= salvage_() + 0.0005) full.push({ code: a.AssetCode, name: a.Name, location: dashLocName_(lk, a.LocationId), cost: cost,
        category: (lk.cats[a.CategoryId] || {}).Name || '' });
    }
  });
  var byMonth = {}, byAccount = {};
  readTable_('DeprLines').forEach(function (l) {
    var m = String(l.Period); if (m < from || m > per.p) return;
    var amt = Number(l.Amount) || 0;
    r.depreciation += amt;
    var o = byMonth[m] || (byMonth[m] = {});
    var acct = String(l.ExpenseAccount || 'No account');
    o[acct] = (o[acct] || 0) + amt; byAccount[acct] = true;
  });
  var months = Object.keys(byMonth).sort().map(function (m) {
    var tot = 0; Object.keys(byMonth[m]).forEach(function (k) { tot += byMonth[m][k]; });
    return { period: m, total: round3_(tot), byAccount: byMonth[m] };
  });
  var calc = r.opening + r.additions - r.disposals - r.depreciation;
  var kinds = { Tangible: 0, Intangible: 0 };
  assets.forEach(function (a) { if (inBooksAt_(a, per.p)) { var c = lk.cats[a.CategoryId]; kinds[c && c.AssetKind === 'Intangible' ? 'Intangible' : 'Tangible'] += nbvAt_(a, per.p, lines); } });
  return { asOf: per.p, months: per.months, from: from,
    rollForward: { opening: round3_(r.opening), additions: round3_(r.additions), disposals: round3_(r.disposals),
      depreciation: round3_(r.depreciation), closing: round3_(r.closing), check: round3_(calc - r.closing) },
    byMonth: months, accounts: Object.keys(byAccount).sort(),
    kinds: { tangible: round3_(kinds.Tangible), intangible: round3_(kinds.Intangible) },
    fullyDepreciated: full.sort(function (x, y) { return y.cost - x.cost; }) };
}

/** Locations: one location's assets with values and status, optionally against a second location. */
function dashLocation_(user, q) {
  requireDashboard_(user);
  q = q || {};
  var per = dashPeriod_(q.asOf), lines = linesIndex_(), lk = dashLookups_();
  var year = per.p.slice(0, 4);
  var maint = {};
  readTable_('Maintenance').forEach(function (m) {
    if (m.Status !== 'Closed' || String(m.ClosedAt || '').slice(0, 4) !== year) return;
    maint[m.LocationId] = (maint[m.LocationId] || 0) + (Number(m.Cost) || 0);
  });
  function one(locId) {
    if (!locId) return null;
    var rows = [], t = { count: 0, nbv: 0, missing: 0 };
    readTable_('Assets').forEach(function (a) {
      if (a.LocationId !== locId || !inBooksAt_(a, per.p)) return;
      var cat = lk.cats[a.CategoryId];
      if (cat && cat.AssetKind === 'Intangible') return;
      var nbv = round3_(nbvAt_(a, per.p, lines));
      rows.push({ code: a.AssetCode, name: a.Name, category: cat ? cat.Name : '', status: a.Status, nbv: nbv, cost: Number(a.Cost) || 0,
        hasPhoto: splitIds_(a.Photos).length > 0 });
      t.count += 1; t.nbv += nbv; if (a.Status === 'Missing') t.missing += 1;
    });
    rows.sort(function (x, y) { return y.nbv - x.nbv; });
    return { id: locId, name: dashLocName_(lk, locId), count: t.count, nbv: round3_(t.nbv), missing: t.missing,
      maintenance: round3_(maint[locId] || 0), rows: rows };
  }
  return { asOf: per.p, months: per.months, a: one(q.locationId), b: one(q.compareId),
    locations: readTable_('Locations').map(function (l) { return { id: l.LocationId, name: locName_(l.LocationId) }; }) };
}

/** The full file of one asset: data, value, places, repairs, counts, changes and disposal. */
function dashAsset_(user, q) {
  requireDashboard_(user);
  var parsed = parseCode_(q && q.code);
  if (!parsed) throw appError_('INVALID', 'That is not an asset code.');
  var a = findBy_(readTable_('Assets'), 'AssetCode', parsed.code);
  if (!a) throw appError_('NOT_FOUND', 'Asset not found.');
  var lk = dashLookups_(), lines = linesIndex_(), per = dashPeriod_(q && q.asOf);
  var types = {}; readTable_('Types').forEach(function (t) { types[t.TypeId] = t.Name; });
  var makes = {}; readTable_('Makes').forEach(function (m) { makes[m.MakeId] = m.Name; });
  var cat = lk.cats[a.CategoryId] || {};
  var intangible = cat.AssetKind === 'Intangible';
  function nameOf(field, id) {
    if (!id) return '';
    if (field === 'LocationId') return dashLocName_(lk, id);
    if (field === 'DepartmentId') return lk.deps[id] || id;
    if (field === 'CategoryId') return (lk.cats[id] || {}).Name || id;
    if (field === 'TypeId') return types[id] || id;
    if (field === 'BrandId') return lk.brands[id] || id;
    if (field === 'MakeId') return makes[id] || id;
    return id;
  }
  var info = {
    code: a.AssetCode, name: a.Name, status: a.Status, category: cat.Name || '', kind: cat.AssetKind || '', type: types[a.TypeId] || '',
    location: dashLocName_(lk, a.LocationId), department: lk.deps[a.DepartmentId] || '', brand: lk.brands[a.BrandId] || '',
    make: makes[a.MakeId] || '', model: a.Model || '', serialNo: a.SerialNo || '', condition: a.Condition || '', notes: a.Notes || '',
    photos: splitIds_(a.Photos).length, photoIds: splitIds_(a.Photos), registeredAt: a.RegisteredAt || '', registeredBy: userName_(a.RegisteredBy),
    lastCountAt: a.LastCountAt || '', lastCountBy: a.LastCountBy ? userName_(a.LastCountBy) : '',
    warrantyEnd: a.WarrantyEnd || '', warrantyProvider: a.WarrantyProvider || '', missingSince: a.MissingSince || ''
  };
  var cost = Number(a.Cost) || 0, accum = 0, value = null;
  if (a.Status !== 'Under review' && cost > 0) {
    accum = round3_(Math.min(cost, accumAt_(a, per.p, lines)));
    value = round3_(cost - accum);
  }
  var di = deprInfo_(a);
  var oldLines = splitIds_(a.LegacyLineIds).map(function (id) {
    var l = findBy_(readTable_('LegacyLines'), 'LineId', id);
    return l ? { id: id, name: l.Name, cost: Number(l.Cost) || 0, accum: Number(l.AccumDeprDec2026) || 0 } : { id: id, name: '', cost: 0, accum: 0 };
  });
  var finance = {
    asOf: per.p, purchaseDate: a.PurchaseDate || '', cost: cost, accumulated: accum, bookValue: value,
    monthly: di.ok ? di.monthly : null, scheduleStart: di.ok ? di.start : '', monthsLeft: di.ok ? di.months : null,
    lifeMonths: a.LifeMonths === '' ? null : Number(a.LifeMonths), openingAccum: a.OpeningAccumDepr === '' ? null : Number(a.OpeningAccumDepr),
    remainingMonths: a.RemainingMonths === '' ? null : Number(a.RemainingMonths), supplier: a.Supplier || '', invoiceNo: a.InvoiceNo || '',
    oldLines: oldLines, matchedAt: a.MatchedAt || '', matchedBy: a.MatchedBy ? userName_(a.MatchedBy) : '',
    costCentres: splitIds_(a.CostCenters).map(function (id) { var c = findBy_(readTable_('CostCenters'), 'CostCenterId', id); return c ? c.Name : id; }),
    reason: di.ok ? '' : di.reason
  };
  var audit = readTable_('AuditLog').filter(function (r) { return r.Table === 'Assets' && String(r.RecordId) === a.AssetCode; });
  var places = [];
  readTable_('Transfers').filter(function (t) { return t.AssetCode === a.AssetCode; }).forEach(function (t) {
    places.push({ at: t.RequestedAt || '', kind: 'Transfer ' + t.TransferId, from: dashLocName_(lk, t.FromLocationId), to: dashLocName_(lk, t.ToLocationId),
      status: t.Status, by: userName_(t.RequestedBy), receivedAt: t.ReceivedAt || '', receivedBy: t.ReceivedBy ? userName_(t.ReceivedBy) : '', reason: t.Reason || '' });
  });
  audit.forEach(function (r) {
    if (r.Field !== 'LocationId' && r.Field !== 'DepartmentId') return;
    if (r.Action !== 'update') return;
    places.push({ at: r.Timestamp, kind: r.Field === 'LocationId' ? 'Corrected location' : 'Corrected department', from: nameOf(r.Field, r.OldValue), to: nameOf(r.Field, r.NewValue),
      status: 'Done', by: userName_(r.User), receivedAt: '', receivedBy: '', reason: '' });
  });
  places.sort(function (x, y) { return String(y.at) < String(x.at) ? -1 : 1; });
  var repairs = readTable_('Maintenance').filter(function (m) { return m.AssetCode === a.AssetCode; })
    .sort(function (x, y) { return String(y.RequestedAt) < String(x.RequestedAt) ? -1 : 1; })
    .map(function (m) {
      return { id: m.RequestId, type: m.Type, priority: m.Priority, status: m.Status, requestedAt: m.RequestedAt || '', requestedBy: userName_(m.RequestedBy),
        description: m.Description || '', technician: m.Technician ? userName_(m.Technician) : '', workNotes: m.WorkNotes || '', outcome: m.Outcome || '',
        closedAt: m.ClosedAt || '', photoIds: splitIds_(m.Photos), supplier: m.Supplier || '', invoiceNo: m.InvoiceNo || '', cost: Number(m.Cost) || 0, location: dashLocName_(lk, m.LocationId) };
    });
  var repairCost = round3_(repairs.reduce(function (t, r) { return t + (r.status === 'Closed' ? r.cost : 0); }, 0));
  var counts = [];
  readTable_('Counts').filter(function (c) { return c.Status === 'Finished' || c.Status === 'Open'; }).forEach(function (c) {
    var res = splitIds_(c.Found).indexOf(a.AssetCode) !== -1 ? 'Found' : splitIds_(c.Elsewhere).indexOf(a.AssetCode) !== -1 ? 'Found, recorded elsewhere'
      : splitIds_(c.Missing).indexOf(a.AssetCode) !== -1 ? 'Missing' : '';
    if (!res) return;
    counts.push({ id: c.CountId, at: c.FinishedAt || c.StartedAt || '', location: dashLocName_(lk, c.LocationId), result: res, by: userName_(c.FinishedBy || c.StartedBy) });
  });
  counts.sort(function (x, y) { return String(y.at) < String(x.at) ? -1 : 1; });
  var disposals = readTable_('Disposals').filter(function (d) { return d.AssetCode === a.AssetCode; }).map(function (d) {
    return { id: d.DisposalId, reason: d.Reason, status: d.Status, requestedAt: d.RequestedAt || '', requestedBy: userName_(d.RequestedBy), notes: d.Notes || '',
      date: d.DisposalDate || '', proceeds: Number(d.Proceeds) || 0, nbv: Number(d.Nbv) || 0, gainLoss: Number(d.GainLoss) || 0, decidedAt: d.DecidedAt || '',
      decidedBy: d.DecidedBy ? userName_(d.DecidedBy) : '', note: d.DecisionNote || '' };
  });
  var changes = audit.slice().reverse().slice(0, 300).map(function (r) {
    return { at: r.Timestamp, by: userName_(r.User), action: r.Action, field: r.Field || '', from: nameOf(r.Field, r.OldValue), to: nameOf(r.Field, r.NewValue) };
  });
  return { asOf: per.p, intangible: intangible, info: info, finance: finance, places: places, repairs: repairs, repairCost: repairCost,
    repairShare: value && value > 0 ? Math.round(repairCost / value * 100) : null, counts: counts, disposals: disposals, changes: changes };
}

/** One photo of an asset (or of one of its maintenance requests) for the dashboard file page. */
function dashPhoto_(user, q) {
  requireDashboard_(user);
  var code = String(q && q.code || '').toUpperCase(), fileId = String(q && q.fileId || '');
  var asset = findBy_(readTable_('Assets'), 'AssetCode', code);
  if (!asset) throw appError_('NOT_FOUND', 'Asset not found.');
  var ok = splitIds_(asset.Photos).indexOf(fileId) !== -1 || readTable_('Maintenance').some(function (m) {
    return m.AssetCode === asset.AssetCode && splitIds_(m.Photos).indexOf(fileId) !== -1;
  });
  if (!ok) throw appError_('NOT_FOUND', 'Photo not found.');
  var blob = DriveApp.getFileById(fileId).getBlob();
  return { dataUrl: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

/** Drill-down lists behind every number on the dashboard. Returns a title, the columns and the rows. */
function dashList_(user, q) {
  requireDashboard_(user);
  q = q || {};
  var kind = String(q.kind || 'assets');
  var per = dashPeriod_(q.asOf), lines = linesIndex_(), lk = dashLookups_();
  var open = monthStr_(monthIdx_(cutoverMonth_()) - 1), from = monthStr_(monthIdx_(open) + 1);
  var all = readTable_('Assets');
  var byCode = {}; all.forEach(function (a) { byCode[a.AssetCode] = a; });
  var todayM = String(today_()).slice(0, 7);
  var cutoff3 = monthStr_(monthIdx_(todayM) - 3), cutoff6 = monthStr_(monthIdx_(todayM) - 6);
  var typeNames = {}; readTable_('Types').forEach(function (t) { typeNames[t.TypeId] = t.Name; });
  function isTangible(a) { var c = lk.cats[a.CategoryId]; return !(c && c.AssetKind === 'Intangible'); }
  function assetRow(a, p) {
    var cost = Number(a.Cost) || 0;
    return { code: a.AssetCode, name: a.Name, category: (lk.cats[a.CategoryId] || {}).Name || '', location: dashLocName_(lk, a.LocationId),
      department: lk.deps[a.DepartmentId] || '', brand: lk.brands[a.BrandId] || '', status: a.Status, cost: cost,
      nbv: a.Status === 'Under review' ? 0 : round3_(nbvAt_(a, p || per.p, lines)), lastCount: String(a.LastCountAt || '').slice(0, 10), missingSince: String(a.MissingSince || '').slice(0, 10),
      purchaseDate: a.PurchaseDate || '' };
  }
  var ASSET_COLS = [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location'], ['Status', 'status'], ['Cost', 'cost', 'num'], ['Book value', 'nbv', 'num']];
  var rows = [], cols = ASSET_COLS, title = 'Assets', sub = '';
  function filt(a) {
    if (q.locationId && a.LocationId !== q.locationId) return false;
    if (q.categoryId && a.CategoryId !== q.categoryId) return false;
    if (q.typeId && a.TypeId !== q.typeId) return false;
    if (q.brandId && a.BrandId !== q.brandId) return false;
    if (q.departmentId && a.DepartmentId !== q.departmentId) return false;
    return true;
  }
  function scope() {
    var parts = [];
    if (q.locationId) parts.push(dashLocName_(lk, q.locationId));
    if (q.categoryId) parts.push((lk.cats[q.categoryId] || {}).Name || q.categoryId);
    if (q.typeId) parts.push(typeNames[q.typeId] || q.typeId);
    if (q.brandId) parts.push(lk.brands[q.brandId] || q.brandId);
    if (q.departmentId) parts.push(lk.deps[q.departmentId] || q.departmentId);
    return parts.join(' · ');
  }
  if (kind === 'assets') {
    title = 'Assets in use' + (scope() ? ': ' + scope() : '');
    sub = 'Tangible assets, book value at the end of ' + per.p;
    all.forEach(function (a) {
      if (a.Status === 'Under review' || !isTangible(a) || !inBooksAt_(a, per.p)) return;
      if (q.noBrand && a.BrandId) return;
      if (q.noType && a.TypeId) return;
      if (q.noDepartment && a.DepartmentId) return;
      if (q.noCategory && a.CategoryId) return;
      if (q.noLocation && a.LocationId) return;
      if (!filt(a)) return;
      var r = assetRow(a); r.lastCount = r.lastCount || 'Never'; rows.push(r);
    });
    cols = ASSET_COLS.concat([['Last counted', 'lastCount']]);
  } else if (kind === 'underReview') {
    title = 'Assets under review'; sub = 'Registered but not yet matched to the old register, so they are not in the numbers.';
    all.forEach(function (a) { if (a.Status === 'Under review' && filt(a)) rows.push(assetRow(a)); });
    cols = [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location']];
  } else if (kind === 'missing') {
    title = 'Missing now' + (scope() ? ': ' + scope() : '');
    all.forEach(function (a) { if (a.Status === 'Missing' && isTangible(a) && filt(a)) rows.push(assetRow(a)); });
    cols = [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location'], ['Missing since', 'missingSince'], ['Cost', 'cost', 'num']];
  } else if (kind === 'stale6' || kind === 'counted3') {
    title = kind === 'stale6' ? 'Not scanned for 6+ months' : 'Counted in the last 3 months';
    if (scope()) title += ': ' + scope();
    all.forEach(function (a) {
      if (a.Status === 'Disposed' || a.Status === 'Under review' || !isTangible(a) || !filt(a)) return;
      var last = String(a.LastCountAt || '').slice(0, 7);
      if (kind === 'stale6' ? (!last || last < cutoff6) : (last && last >= cutoff3)) { var r = assetRow(a); r.lastCount = r.lastCount || 'Never'; rows.push(r); }
    });
    cols = [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location'], ['Status', 'status'], ['Last counted', 'lastCount']];
  } else if (kind === 'opening' || kind === 'closing' || kind === 'additions' || kind === 'disposals') {
    var labels = { opening: 'Opening balance', closing: 'Closing balance at ' + per.p, additions: 'Additions to ' + per.p, disposals: 'Disposals to ' + per.p };
    title = labels[kind]; sub = 'Tangible and intangible together, as on the Depreciation page.';
    all.forEach(function (a) {
      if (a.Status === 'Under review') return;
      var bought = String(a.PurchaseDate || '').slice(0, 7), r;
      if (kind === 'opening' && inBooksAt_(a, open)) { r = assetRow(a, open); }
      else if (kind === 'closing' && inBooksAt_(a, per.p)) { r = assetRow(a, per.p); }
      else if (kind === 'additions' && bought > open && bought <= per.p) { r = assetRow(a, per.p); }
      else if (kind === 'disposals' && a.Status === 'Disposed') {
        var d = String(a.DisposedAt || '').slice(0, 7);
        if (d > open && d <= per.p) { r = assetRow(a, per.p); r.nbv = round3_(nbvAt_(a, monthStr_(monthIdx_(d) - 1), lines)); }
      }
      if (r) rows.push(r);
    });
    cols = [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location'], ['Purchase date', 'purchaseDate'], ['Cost', 'cost', 'num'], ['Book value', 'nbv', 'num']];
  } else if (kind === 'deprMonth' || kind === 'deprTotal') {
    var m = String(q.month || ''), acct = q.account ? String(q.account) : '';
    title = kind === 'deprMonth' ? 'Depreciation of ' + m + (acct ? ' (' + acct + ')' : '') : 'Depreciation from ' + from + ' to ' + per.p;
    var perAsset = {};
    readTable_('DeprLines').forEach(function (l) {
      var pm = String(l.Period);
      if (kind === 'deprMonth' ? pm !== m : (pm < from || pm > per.p)) return;
      if (acct && String(l.ExpenseAccount || 'No account') !== acct) return;
      perAsset[l.AssetCode] = (perAsset[l.AssetCode] || 0) + (Number(l.Amount) || 0);
    });
    Object.keys(perAsset).forEach(function (code) {
      var a = byCode[code]; if (!a) return;
      var r = assetRow(a); r.amount = round3_(perAsset[code]); rows.push(r);
    });
    rows.sort(function (x, y) { return y.amount - x.amount; });
    cols = [['Code', 'code'], ['Asset', 'name'], ['Category', 'category'], ['Location', 'location'], ['Depreciation', 'amount', 'num'], ['Book value', 'nbv', 'num']];
  } else if (kind === 'repairs') {
    var mode = String(q.mode || 'open');
    var year = String(today_()).slice(0, 4);
    title = { open: 'Open requests', older: 'Open for more than 7 days', year: 'Repairs paid in ' + year, tech: 'Requests of ' + (q.technician || 'no technician set') }[mode] || 'Maintenance';
    if (scope()) title += ': ' + scope();
    readTable_('Maintenance').forEach(function (r) {
      var a = byCode[r.AssetCode] || {};
      var isOpen = r.Status === 'Open' || r.Status === 'In progress' || r.Status === 'Work done';
      var days = Math.floor(dayDiff_(r.RequestedAt, today_() + ' 00:00:00') || 0);
      if (mode === 'open' && !isOpen) return;
      if (mode === 'older' && !(isOpen && days > 7)) return;
      if (mode === 'year' && !(r.Status === 'Closed' && String(r.ClosedAt || '').slice(0, 4) === year)) return;
      if (mode === 'tech') {
        if (!(r.WorkDoneAt && r.RequestedAt)) return;
        if ((r.Technician || '') !== String(q.technician || '')) return;
      }
      if (q.locationId && r.LocationId !== q.locationId) return;
      if (q.categoryId && a.CategoryId !== q.categoryId) return;
      rows.push({ id: r.RequestId, code: r.AssetCode, name: a.Name || '', location: dashLocName_(lk, r.LocationId), type: r.Type, status: r.Status,
        requestedAt: String(r.RequestedAt || '').slice(0, 10), days: isOpen ? days : '', technician: r.Technician ? userName_(r.Technician) : '',
        closedAt: String(r.ClosedAt || '').slice(0, 10), cost: Number(r.Cost) || 0 });
    });
    rows.sort(function (x, y) { return String(y.requestedAt) < String(x.requestedAt) ? -1 : 1; });
    cols = [['Request', 'id'], ['Asset', 'name'], ['Location', 'location'], ['Type', 'type'], ['Status', 'status'], ['Requested', 'requestedAt'],
      ['Days open', 'days'], ['Technician', 'technician'], ['Closed', 'closedAt'], ['Cost', 'cost', 'num']];
  } else {
    throw appError_('INVALID', 'Unknown list.');
  }
  var totals = { count: rows.length };
  ['cost', 'nbv', 'amount'].forEach(function (k) { if (cols.some(function (c) { return c[1] === k; })) totals[k] = round3_(rows.reduce(function (t, r) { return t + (Number(r[k]) || 0); }, 0)); });
  return { title: title, subtitle: sub, asOf: per.p, columns: cols, rows: rows, totals: totals };
}

/** Maintenance: open requests and their age, cost by category, location and asset, repair time per technician, repairs against value. */
function dashMaintenance_(user, q) {
  requireDashboard_(user);
  q = q || {};
  var lk = dashLookups_(), lines = linesIndex_(), per = dashPeriod_(q.asOf);
  var year = String(today_()).slice(0, 4);
  var assets = {}; readTable_('Assets').forEach(function (a) { assets[a.AssetCode] = a; });
  var open = [], cost = { category: {}, location: {}, asset: {} }, ids = { category: {}, location: {} }, tech = {}, total = 0;
  readTable_('Maintenance').forEach(function (m) {
    var a = assets[m.AssetCode] || {};
    if (m.Status === 'Open' || m.Status === 'In progress' || m.Status === 'Work done') {
      open.push({ id: m.RequestId, code: m.AssetCode, name: a.Name || '', location: dashLocName_(lk, m.LocationId), type: m.Type, status: m.Status,
        requestedAt: String(m.RequestedAt || '').slice(0, 10), days: Math.floor(dayDiff_(m.RequestedAt, today_() + ' 00:00:00') || 0) });
    }
    if (m.WorkDoneAt && m.RequestedAt) {
      var d = dayDiff_(m.RequestedAt, m.WorkDoneAt);
      if (d !== null) { var t = tech[m.Technician || 'Not set'] || (tech[m.Technician || 'Not set'] = { n: 0, days: 0 }); t.n += 1; t.days += d; }
    }
    if (m.Status === 'Closed' && String(m.ClosedAt || '').slice(0, 4) === year) {
      var c = Number(m.Cost) || 0; total += c;
      var cn = (lk.cats[a.CategoryId] || {}).Name || 'No category', ln = dashLocName_(lk, m.LocationId);
      cost.category[cn] = (cost.category[cn] || 0) + c; cost.location[ln] = (cost.location[ln] || 0) + c;
      cost.asset[m.AssetCode] = (cost.asset[m.AssetCode] || 0) + c;
      ids.category[cn] = a.CategoryId || ''; ids.location[ln] = m.LocationId || '';
    }
  });
  function list(o, idMap) { return Object.keys(o).map(function (k) { return { id: idMap ? idMap[k] : undefined, name: k, cost: round3_(o[k]) }; }).sort(function (x, y) { return y.cost - x.cost; }); }
  var near = [];
  Object.keys(cost.asset).forEach(function (code) {
    var a = assets[code]; if (!a || a.Status === 'Disposed') return;
    var nbv = nbvAt_(a, per.p, lines), c = cost.asset[code];
    if (c > 0 && nbv > 0 && c / nbv >= 0.5) near.push({ code: code, name: a.Name, location: dashLocName_(lk, a.LocationId), repairs: round3_(c), nbv: round3_(nbv), share: Math.round(c / nbv * 100) });
    else if (c > 0 && nbv <= 0) near.push({ code: code, name: a.Name, location: dashLocName_(lk, a.LocationId), repairs: round3_(c), nbv: 0, share: null });
  });
  near.sort(function (x, y) { return (y.share === null ? 1e9 : y.share) - (x.share === null ? 1e9 : x.share); });
  var all = 0, n = 0; Object.keys(tech).forEach(function (k) { all += tech[k].days; n += tech[k].n; });
  return { year: year, openCount: open.length, older: open.filter(function (o) { return o.days > 7; }).length,
    costYear: round3_(total), avgDays: n ? Math.round(all / n * 10) / 10 : null,
    open: open.sort(function (x, y) { return y.days - x.days; }),
    costByCategory: list(cost.category, ids.category), costByLocation: list(cost.location, ids.location), costByAsset: list(cost.asset).slice(0, 15).map(function (r) { r.code = r.name; r.name = (assets[r.code] || {}).Name || r.code; return r; }),
    technicians: Object.keys(tech).map(function (k) { return { id: k === 'Not set' ? '' : k, name: k, requests: tech[k].n, avgDays: Math.round(tech[k].days / tech[k].n * 10) / 10 }; }),
    nearValue: near };
}

/** Stock count: share counted, assets not scanned for a long time, missing assets and assets found away from their recorded location. */
function dashCount_(user) {
  requireDashboard_(user);
  var lk = dashLookups_(), today = today_();
  var cutoff3 = monthStr_(monthIdx_(String(today).slice(0, 7)) - 3), cutoff6 = monthStr_(monthIdx_(String(today).slice(0, 7)) - 6);
  var locs = {}, total = 0, counted = 0, stale = 0, missing = 0, staleList = [], missingList = [];
  readTable_('Assets').forEach(function (a) {
    if (a.Status === 'Disposed' || a.Status === 'Under review') return;
    var cat = lk.cats[a.CategoryId];
    if (cat && cat.AssetKind === 'Intangible') return;
    var o = locs[a.LocationId || '-'] || (locs[a.LocationId || '-'] = { name: dashLocName_(lk, a.LocationId), assets: 0, counted: 0 });
    var last = String(a.LastCountAt || '').slice(0, 7);
    o.assets += 1; total += 1;
    if (last && last >= cutoff3) { o.counted += 1; counted += 1; }
    if (!last || last < cutoff6) { stale += 1; if (staleList.length < 100) staleList.push({ code: a.AssetCode, name: a.Name, location: dashLocName_(lk, a.LocationId), last: String(a.LastCountAt || '').slice(0, 10) }); }
    if (a.Status === 'Missing') { missing += 1; missingList.push({ code: a.AssetCode, name: a.Name, location: dashLocName_(lk, a.LocationId), since: String(a.MissingSince || '').slice(0, 10) }); }
  });
  var lastCount = {};
  var elsewhere = [];
  var assets = {}; readTable_('Assets').forEach(function (a) { assets[a.AssetCode] = a; });
  readTable_('Counts').filter(function (c) { return c.Status === 'Finished'; }).forEach(function (c) {
    var f = String(c.FinishedAt || '').slice(0, 10);
    if (!lastCount[c.LocationId] || f > lastCount[c.LocationId]) lastCount[c.LocationId] = f;
    splitIds_(c.Elsewhere).forEach(function (code) {
      var a = assets[code]; if (!a) return;
      elsewhere.push({ code: code, name: a.Name, recorded: dashLocName_(lk, a.LocationId), found: dashLocName_(lk, c.LocationId), date: f });
    });
  });
  var byLoc = Object.keys(locs).map(function (k) {
    var o = locs[k];
    return { id: k === '-' ? '' : k, name: o.name, assets: o.assets, counted: o.counted, share: o.assets ? Math.round(o.counted / o.assets * 100) : 0, last: lastCount[k] || '' };
  }).sort(function (x, y) { return x.share - y.share; });
  return { total: total, counted: counted, share: total ? Math.round(counted / total * 100) : 0, stale: stale, missing: missing,
    byLocation: byLoc, stale6: staleList, missingList: missingList, elsewhere: elsewhere.reverse().slice(0, 100) };
}

/** Transfers: waiting for receipt, completed this month, time to receive, history. */
function dashTransfers_(user) {
  requireDashboard_(user);
  var lk = dashLookups_(), today = today_(), month = String(today).slice(0, 7);
  var assets = {}; readTable_('Assets').forEach(function (a) { assets[a.AssetCode] = a; });
  var waiting = [], history = [], done = 0, days = 0, n = 0;
  readTable_('Transfers').forEach(function (t) {
    var a = assets[t.AssetCode] || {};
    var row = { id: t.TransferId, code: t.AssetCode, name: a.Name || '', from: dashLocName_(lk, t.FromLocationId), to: dashLocName_(lk, t.ToLocationId),
      requestedAt: String(t.RequestedAt || '').slice(0, 10), receivedAt: String(t.ReceivedAt || '').slice(0, 10), status: t.Status };
    if (t.Status === 'Awaiting receipt') {
      row.days = Math.floor(dayDiff_(t.RequestedAt, today + ' 00:00:00') || 0); waiting.push(row);
    } else if (t.Status === 'Received') {
      history.push(row);
      if (String(t.ReceivedAt || '').slice(0, 7) === month) done += 1;
      var d = dayDiff_(t.RequestedAt, t.ReceivedAt); if (d !== null) { days += d; n += 1; }
    }
  });
  return { waitingCount: waiting.length, doneThisMonth: done, avgDays: n ? Math.round(days / n * 10) / 10 : null,
    waiting: waiting.sort(function (x, y) { return y.days - x.days; }),
    history: history.sort(function (x, y) { return y.receivedAt < x.receivedAt ? -1 : 1; }).slice(0, 100) };
}

/** Data quality: what still needs fixing, each with its list. */
function dashQuality_(user) {
  requireDashboard_(user);
  var lk = dashLookups_();
  var noPhoto = [], noCost = [], noAccounts = [];
  Object.keys(lk.cats).forEach(function (k) {
    var c = lk.cats[k];
    if (c.Active !== false && (!c.AssetAccount || !c.DeprExpenseAccount || !c.AccumDeprAccount || !c.UsefulLifeMonths)) {
      noAccounts.push({ name: c.Name, missing: [!c.UsefulLifeMonths ? 'useful life' : '', !c.AssetAccount ? 'asset account' : '', !c.DeprExpenseAccount ? 'expense account' : '', !c.AccumDeprAccount ? 'accumulated account' : ''].filter(Boolean).join(', ') });
    }
  });
  var unmatched = 0, differs = [];
  readTable_('Assets').forEach(function (a) {
    if (a.Status === 'Disposed') return;
    var cat = lk.cats[a.CategoryId];
    var tangible = !(cat && cat.AssetKind === 'Intangible');
    if (a.Status === 'Under review') { unmatched += 1; return; }
    if (tangible && !splitIds_(a.Photos).length) noPhoto.push({ code: a.AssetCode, name: a.Name, location: dashLocName_(lk, a.LocationId), by: a.RegisteredBy || '' });
    if (!(Number(a.Cost) > 0)) noCost.push({ code: a.AssetCode, name: a.Name, location: dashLocName_(lk, a.LocationId) });
  });
  var noAsset = readTable_('LegacyLines').filter(function (l) { return l.MatchStatus === 'Unmatched' || !l.MatchStatus; })
    .map(function (l) { return { id: l.LineId, name: l.Name, location: l.LocationRaw || '', nbv: Number(l.NbvDec2026) || 0 }; });
  try { differs = openingCheck_({ Role: 'Admin' }).rows.filter(function (r) { return r.Flag; })
    .map(function (r) { return { code: r.AssetCode, name: r.Name, booked: r.Booked, calculated: r.Recalculated }; }); } catch (e) { differs = []; }
  return { counts: { noPhoto: noPhoto.length, noAccounts: noAccounts.length, unmatched: unmatched, noCost: noCost.length, noAsset: noAsset.length, differs: differs.length },
    noPhoto: noPhoto.slice(0, 300), noAccounts: noAccounts, noCost: noCost, noAsset: noAsset.slice(0, 300), differs: differs.slice(0, 300) };
}
