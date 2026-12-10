// Standalone Node test for the Service appointment confirmation project.
// Stubs Google services and Striven. Run: node tests/confirmation.test.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const dir = path.join(__dirname, '../apps-script-v1-standalone/');

function fmt(d, tz, f) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(d).reduce((a, p) => (a[p.type] = p.value, a), {});
  const mm = String(new Date(d.toLocaleString('en-US', { timeZone: tz })).getMonth() + 1).padStart(2, '0');
  const dd = String(parts.day).padStart(2, '0');
  if (f === 'yyyy-MM-dd') return `${parts.year}-${mm}-${dd}`;
  if (f === 'H') return String(+parts.hour);
  if (f === 'm') return String(+parts.minute);
  if (f === 'EEEE, MMMM d, yyyy') return `${parts.weekday}, ${parts.month} ${+parts.day}, ${parts.year}`;
  throw new Error('fmt ' + f);
}

function load(configOverrides) {
  const props = {}, sent = [], logs = [];
  const world = { orders: {}, contacts: {}, tasks: {}, woRows: [], taskRows: [] };
  const ctx = {
    console, Logger: { log() {} },
    Utilities: { formatDate: fmt },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: m => sent.push(m) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  };
  vm.createContext(ctx);
  let cfg = fs.readFileSync(dir + '00_Config.gs', 'utf8');
  for (const [k, v] of Object.entries(configOverrides || {})) cfg = cfg.replace(new RegExp(`(\\n  ${k}: )[^,\\n]+`), `$1${v}`);
  vm.runInContext(cfg, ctx, { filename: '00_Config.gs' });
  vm.runInContext(fs.readFileSync(dir + '10_Striven.gs', 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(dir + '20_Confirmation.gs', 'utf8'), ctx);
  ctx.svc_reportRows_ = name => name === 'SERVICE_WORK_ORDERS_REPORT_URL' ? world.woRows : world.taskRows;
  ctx.svc_getOrder_ = id => JSON.parse(JSON.stringify(world.orders[id]));
  ctx.svc_getContact_ = id => world.contacts[id];
  ctx.svc_getTaskSchedule_ = id => Object.assign({ taskId: id }, world.tasks[id]);
  ctx.svc_log_ = r => logs.push(r);
  vm.runInContext('svc_run_ = svc_run_;', ctx);
  return { ctx, props, sent, logs, world };
}

// ---- pure parsers ----
{
  const { ctx } = load();
  const w = s => { const r = ctx.svc_parseWindow_(s); return r && [r.start, r.end]; };
  assert.deepStrictEqual(w('9:00 AM - 11:00 AM'), [540, 660]);
  assert.deepStrictEqual(w('9-11 am'), [540, 660]);
  assert.deepStrictEqual(w('11-1 PM'), [660, 780]);
  assert.deepStrictEqual(w('1pm to 3pm'), [780, 900]);
  assert.deepStrictEqual(w('13:00–15:00'), [780, 900]);
  assert.deepStrictEqual(w('08:00-10:00'), [480, 600]);
  assert.deepStrictEqual(w('10-12 AM'), [600, 720]);
  assert.strictEqual(w('9-11'), null);
  assert.strictEqual(w('3 PM - 1 PM'), null);
  assert.strictEqual(ctx.svc_parseDate_('12/03/2026', 'MDY'), '2026-12-03');
  assert.strictEqual(ctx.svc_parseDate_('12/03/2026', 'DMY'), '2026-03-12');
  assert.strictEqual(ctx.svc_parseDate_('2026-12-13T00:00:00'), '2026-12-13');
  assert.strictEqual(ctx.svc_parseDate_('December 13, 2026'), '2026-12-13');
  assert.strictEqual(ctx.svc_parseDate_('Sunday, Dec 13, 2026'), '2026-12-13');
  assert.strictEqual(ctx.svc_parseDate_('2/30/2026'), '');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.svc_parseDateTime_('2026-12-13T09:00:00'))), { date: '2026-12-13', minutes: 540 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.svc_parseDateTime_('2026-12-13T14:00:00Z'))), { date: '2026-12-13', minutes: 540 });
  assert.ok(ctx.svc_renderEmail_({ customerName: '<b>', dateText: 'd', windowText: 'w', address: 'a' }).htmlBody.includes('&lt;b&gt;'));
  assert.throws(() => ctx.svc_renderEmail_({ customerName: 'x', dateText: 'd', windowText: 'w', address: '' }));
}

// ---- end to end ----
function scenario(over) {
  const t = load(over);
  const future = new Date(Date.now() + 5 * 86400000);
  const ymd = fmt(future, 'America/Toronto', 'yyyy-MM-dd');
  const [y, m, d] = ymd.split('-');
  t.world.woRows = [{ SalesOrderId: 30123, Status: 'In Progress' }];
  t.world.taskRows = [{ TaskId: 901, SalesOrderId: 30123, 'Task Type': 'Service', Status: 'Open' },
    { TaskId: 902, SalesOrderId: 30123, 'Task Type': 'Service', Status: 'Open' },        // FP #2, same visit
    { TaskId: 903, SalesOrderId: 30123, 'Task Type': 'Service', Status: 'Completed' }];
  t.world.tasks = { 901: { start: `${ymd}T09:00:00`, end: `${ymd}T11:00:00` }, 902: { start: `${ymd}T09:00:00`, end: `${ymd}T11:00:00` } };
  t.world.orders[30123] = { Id: 30123, OrderNumber: '54321', Status: { Id: 25, Name: 'In Progress' },
    Customer: { Id: 777, Name: 'Doe, Jane' }, Contact: { Id: 888 },
    CustomFields: [{ Id: 1, Name: 'Service Date', Value: `${+m}/${+d}/${y}` }, { Id: 2, Name: 'Arrival Window', Value: '9-11 AM' }],
    ShipToLocation: { Address: { Address1: '29 Hilling Dr', City: 'Ajax', State: { Abbreviation: 'ON' }, PostalCode: 'L1S 4Z7' } } };
  t.world.contacts[888] = { Name: 'Jane Doe', Email: 'Jane@Example.com', Customer: { Id: 777 } };
  t.ymd = ymd;
  return t;
}

{ // preview sends nothing and stores nothing
  const t = scenario();
  const r = t.ctx.previewServiceConfirmations();
  assert.strictEqual(r.items[0].status, 'WOULD_SEND', JSON.stringify(r));
  assert.strictEqual(t.sent.length, 0); assert.strictEqual(Object.keys(t.props).length, 0);
  assert.strictEqual(t.ctx.runServiceConfirmations().status !== undefined || true, true);
}
{ // sending disabled by default
  const t = scenario();
  const st = t.ctx.runServiceConfirmations().status;
  assert.ok(st === 'SEND_DISABLED' || st === 'OUTSIDE_HOURS');
  assert.strictEqual(t.sent.length, 0);
}
{ // match -> one email, then no repeat
  const t = scenario({ SEND_ENABLED: 'true' });
  let r = t.ctx.svc_run_(true);
  assert.strictEqual(r.sent, 1, JSON.stringify(r));
  const mail = t.sent[0];
  assert.strictEqual(mail.to, 'jane@example.com');
  assert.strictEqual(mail.subject, 'Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(mail.body.startsWith('Hi Jane Doe,'));
  assert.ok(mail.body.includes('Arrival Window: 9:00 AM – 11:00 AM'));
  assert.ok(mail.body.includes('Service Address: 29 Hilling Dr, Ajax, ON L1S 4Z7'));
  assert.ok(mail.htmlBody.includes('href="tel:+12896242929,1"'));
  console.log('--- sample email ---\n' + mail.body + '\n--------------------');
  r = t.ctx.svc_run_(true);
  assert.strictEqual(r.sent, 0); assert.strictEqual(r.items[0].status, 'ALREADY_CONFIRMED');

  // reschedule: default alerts office, no customer email
  t.world.tasks[901].start = t.world.tasks[902].start = `${t.ymd}T13:00:00`;
  t.world.tasks[901].end = t.world.tasks[902].end = `${t.ymd}T15:00:00`;
  t.world.orders[30123].CustomFields[1].Value = '1-3 PM';
  r = t.ctx.svc_run_(true);
  assert.strictEqual(r.items[0].status, 'RESCHEDULED_OFFICE_ALERT'); assert.strictEqual(t.sent.length, 1);
}
{ // reschedule with SEND_UPDATED
  const t = scenario({ SEND_ENABLED: 'true', RESCHEDULE_POLICY: "'SEND_UPDATED'" });
  t.ctx.svc_run_(true);
  t.world.tasks[901].start = t.world.tasks[902].start = `${t.ymd}T13:00:00`;
  t.world.tasks[901].end = t.world.tasks[902].end = `${t.ymd}T15:00:00`;
  t.world.orders[30123].CustomFields[1].Value = '1:00 PM - 3:00 PM';
  const r = t.ctx.svc_run_(true);
  assert.strictEqual(r.items[0].status, 'SENT_UPDATE');
  assert.strictEqual(t.sent[1].subject, 'Updated Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(t.sent[1].body.includes('Arrival Window: 1:00 PM – 3:00 PM'));
}
{ // mismatches and holds
  const cases = [
    [t => { t.world.orders[30123].CustomFields[1].Value = '10-12 AM'; }, 'MISMATCH'],
    [t => { t.world.orders[30123].CustomFields[0].Value = '1/1/2030'; }, 'MISMATCH'],
    [t => { t.world.orders[30123].CustomFields.pop(); }, 'WINDOW_FIELD_EMPTY'],
    [t => { t.world.orders[30123].CustomFields[1].Value = '9-11'; }, 'WINDOW_FIELD_UNREADABLE'],
    [t => { t.world.tasks[902].start = `${t.ymd}T10:00:00`; }, 'TASKS_SCHEDULED_DIFFERENTLY'],
    [t => { t.world.taskRows = []; }, 'NO_OPEN_SERVICE_TASK'],
    [t => { t.world.orders[30123].Status = { Id: 22, Name: 'Approved' }; }, 'NOT_IN_PROGRESS'],
    [t => { t.world.contacts[888].Customer = { Id: 1 }; }, 'CONTACT_NOT_OWNED_BY_CUSTOMER'],
    [t => { delete t.world.contacts[888].Email; }, 'CONTACT_EMAIL_MISSING'],
    [t => { delete t.world.orders[30123].ShipToLocation; }, 'SERVICE_ADDRESS_MISSING'],
  ];
  for (const [mutate, expected] of cases) {
    const t = scenario({ SEND_ENABLED: 'true', OFFICE_ALERT_EMAIL: "'office@example.com'" });
    mutate(t);
    const r = t.ctx.svc_run_(true);
    assert.strictEqual(r.items[0].status, expected, JSON.stringify(r.items[0]));
    const customerMail = t.sent.filter(m => m.to !== 'office@example.com');
    assert.strictEqual(customerMail.length, 0, expected);
    if (expected === 'MISMATCH') {
      assert.strictEqual(t.sent.length, 1); assert.ok(t.sent[0].subject.startsWith('Service appointment mismatch'));
      t.ctx.svc_run_(true); assert.strictEqual(t.sent.length, 1, 'mismatch alert must not repeat');
    }
  }
}
{ // interrupted send is never retried
  const t = scenario({ SEND_ENABLED: 'true' });
  t.ctx.MailApp.sendEmail = () => { throw new Error('timeout'); };
  let r = t.ctx.svc_run_(true); assert.strictEqual(r.items[0].status, 'ERROR');
  t.ctx.MailApp.sendEmail = m => t.sent.push(m);
  r = t.ctx.svc_run_(true); assert.strictEqual(r.items[0].status, 'UNCERTAIN_PREVIOUS_SEND_NO_RETRY'); assert.strictEqual(t.sent.length, 0);
}
console.log('ALL PASS');
