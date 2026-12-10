// Service appointment confirmation: decide, render, send.
//
// A Work Order gets a customer confirmation when ALL of these hold:
//   1. it appears in the Service Work Orders report and a fresh Striven read says In Progress;
//   2. it has exactly one open Service Task schedule (multi-fireplace tasks on the same
//      visit count as one), read fresh from Striven;
//   3. the Work Order date custom field equals the Task date, and the arrival-window
//      custom field starts at the Task start time;
//   4. the appointment is in the future;
//   5. the order Contact belongs to the order Customer and has an email address.
// Anything else is held and logged; a date/time disagreement also alerts the office.

// ---------- small helpers ----------
function svc_clean_(v) { return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim(); }
function svc_norm_(v) { return svc_clean_(v).toLowerCase(); }
function svc_first_(obj, keys) {
  obj = obj || {};
  for (let i = 0; i < keys.length; i++) {
    const v = obj[keys[i]];
    if (v !== undefined && v !== null && svc_clean_(v) !== '') return v;
  }
  return '';
}
function svc_id_(obj) { return svc_clean_(svc_first_(obj, ['id', 'Id'])); }
function svc_esc_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function svc_pad_(n) { return (n < 10 ? '0' : '') + n; }

// ---------- parsing ----------
const SVC_MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

/** Custom-field date → 'yyyy-MM-dd' or ''. Accepts ISO, slash dates and "December 13, 2026". */
function svc_parseDate_(value, dateFormat) {
  const s = svc_clean_(value);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/))) {
    if ((dateFormat || 'MDY') === 'DMY') { d = +m[1]; mo = +m[2]; } else { mo = +m[1]; d = +m[2]; }
    y = +m[3];
  } else if ((m = s.match(/^(?:[a-z]+,\s*)?([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/i))) {
    const idx = SVC_MONTHS.findIndex(function(name) { return name.indexOf(m[1].toLowerCase()) === 0 && m[1].length >= 3; });
    if (idx < 0) return '';
    mo = idx + 1; d = +m[2]; y = +m[3];
  } else return '';
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return '';
  return y + '-' + svc_pad_(mo) + '-' + svc_pad_(d);
}

/** Striven date-time → Toronto wall clock {date:'yyyy-MM-dd', minutes}. No offset = already Toronto time. */
function svc_parseDateTime_(value) {
  const s = svc_clean_(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return null;
  if (!m[6]) return { date: m[1] + '-' + m[2] + '-' + m[3], minutes: +m[4] * 60 + +m[5] };
  const dt = new Date(s);
  if (!isFinite(dt.getTime())) return null;
  return { date: Utilities.formatDate(dt, SVC.TIMEZONE, 'yyyy-MM-dd'),
    minutes: +Utilities.formatDate(dt, SVC.TIMEZONE, 'H') * 60 + +Utilities.formatDate(dt, SVC.TIMEZONE, 'm') };
}

/** "9-11 AM", "9:00 AM – 11:00 AM", "1pm to 3pm", "13:00-15:00" → {start, end} minutes, or null if ambiguous. */
function svc_parseWindow_(value) {
  const parts = svc_clean_(value).toLowerCase().replace(/\./g, '').split(/\s*(?:-|–|—|\bto\b)\s*/);
  if (parts.length !== 2) return null;
  const rx = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/;
  const a = parts[0].match(rx), b = parts[1].match(rx);
  if (!a || !b) return null;
  const toMin = function(h, mi, mer) {
    h = +h; mi = +(mi || 0);
    if (mi > 59 || h > 23) return null;
    if (mer) { if (h < 1 || h > 12) return null; h = (h % 12) + (mer === 'pm' ? 12 : 0); }
    return h * 60 + mi;
  };
  let am = a[3], bm = b[3];
  const twentyFour = !am && !bm && (+a[1] > 12 || +b[1] > 12 || /^0/.test(a[1]) || /^0/.test(b[1]));
  if (!twentyFour) {
    if (!am && !bm) return null;                         // "9-11" with no AM/PM: ambiguous
    if (!am && bm === 'am' && +b[1] === 12 && +a[1] < 12) { am = 'am'; bm = 'pm'; }  // "10-12 AM" means 10 AM to noon
    if (!am) {                                           // "9-11 am", "11-1 pm"
      am = bm;
      if (toMin(a[1], a[2], am) >= toMin(b[1], b[2], bm)) am = bm === 'pm' ? 'am' : null;
      if (!am) return null;
    }
    if (!bm) return null;
  }
  const start = toMin(a[1], a[2], twentyFour ? null : am), end = toMin(b[1], b[2], twentyFour ? null : bm);
  if (start === null || end === null || end <= start) return null;
  return { start: start, end: end };
}

function svc_formatMinutes_(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return ((h % 12) || 12) + ':' + svc_pad_(m) + ' ' + (h < 12 ? 'AM' : 'PM');
}
function svc_formatDate_(ymd) {
  const p = ymd.split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)), 'UTC', 'EEEE, MMMM d, yyyy');
}

// ---------- Striven field readers ----------
function svc_customField_(order, spec) {
  const fields = order.customFields || order.CustomFields || order.infoCustomFields || order.InfoCustomFields || [];
  if (!Array.isArray(fields)) return { found: false };
  const names = spec.names.map(svc_norm_), ids = spec.ids.map(String);
  const hits = fields.filter(function(f) {
    return ids.indexOf(svc_clean_(svc_first_(f, ['id', 'Id', 'customFieldId', 'CustomFieldId']))) >= 0 ||
      names.indexOf(svc_norm_(svc_first_(f, ['name', 'Name', 'label', 'Label', 'fieldName', 'FieldName']))) >= 0;
  });
  if (hits.length !== 1) return { found: false, ambiguous: hits.length > 1 };
  const f = hits[0];
  let v = f.value !== undefined ? f.value : f.Value !== undefined ? f.Value : f.valueText !== undefined ? f.valueText : f.ValueText;
  if (v && typeof v === 'object') v = svc_first_(v, ['name', 'Name', 'text', 'Text', 'value', 'Value']);
  return { found: true, value: svc_clean_(v) };
}

function svc_orderStatusOk_(order) {
  const raw = order.status !== undefined ? order.status : order.Status;
  const obj = raw && typeof raw === 'object' ? raw : {};
  const id = svc_clean_(svc_first_(obj, ['id', 'Id']) || svc_first_(order, ['statusId', 'StatusId']) || (/^\d+$/.test(String(raw)) ? raw : ''));
  const name = svc_norm_(svc_first_(obj, ['name', 'Name']) || (typeof raw === 'string' && !/^\d+$/.test(raw) ? raw : ''));
  if (id) return id === SVC.WORK_ORDER.statusId && (!name || name === SVC.WORK_ORDER.statusName);
  return name === SVC.WORK_ORDER.statusName;
}

function svc_orderAddress_(order) {
  const loc = order.ShipToLocation || order.shipToLocation || {};
  const a = loc.Address || loc.address || loc;
  const st = a.State !== undefined ? a.State : a.state;
  const state = st && typeof st === 'object' ? svc_clean_(svc_first_(st, ['abbreviation', 'Abbreviation', 'code', 'Code', 'name', 'Name']))
    : svc_clean_(st || svc_first_(a, ['Province', 'province']));
  const street = [svc_first_(a, ['Address1', 'address1', 'AddressLine1', 'addressLine1']),
    svc_first_(a, ['Address2', 'address2', 'AddressLine2', 'addressLine2'])].map(svc_clean_).filter(Boolean).join(' ');
  const city = svc_clean_(svc_first_(a, ['City', 'city']));
  const postal = svc_clean_(svc_first_(a, ['PostalCode', 'postalCode', 'Zip', 'zip', 'ZipCode', 'zipCode']));
  if (!street || !city) return '';
  return [street, city, [state, postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function svc_contactEmailName_(raw) {
  const emails = [];
  ['email', 'Email', 'emailAddress', 'EmailAddress', 'primaryEmail', 'PrimaryEmail'].forEach(function(k) {
    const v = raw[k];
    if (v && typeof v === 'object') emails.push(svc_first_(v, ['address', 'Address', 'email', 'Email', 'value', 'Value']));
    else if (v) emails.push(v);
  });
  (raw.emails || raw.Emails || []).forEach(function(e) {
    emails.push(typeof e === 'object' ? svc_first_(e, ['address', 'Address', 'email', 'Email', 'value', 'Value']) : e);
  });
  const valid = emails.map(svc_norm_).filter(function(e) { return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e); });
  const name = svc_clean_(svc_first_(raw, ['name', 'Name', 'fullName', 'FullName'])) ||
    [svc_first_(raw, ['firstName', 'FirstName']), svc_first_(raw, ['lastName', 'LastName'])].map(svc_clean_).filter(Boolean).join(' ');
  const owner = raw.customer || raw.Customer || raw.account || raw.Account || {};
  return { email: valid[0] || '', name: name,
    ownerId: svc_clean_(svc_first_(raw, ['customerId', 'CustomerId', 'accountId', 'AccountId']) || svc_id_(owner)) };
}

// ---------- decision (pure given its inputs) ----------
/** schedules: [{taskId, start, end}] raw Striven values. Returns {status, ...}. */
function svc_matchAppointment_(order, schedules) {
  const parsed = schedules.map(function(s) {
    return { taskId: s.taskId, start: svc_parseDateTime_(s.start), end: svc_parseDateTime_(s.end) };
  });
  if (!parsed.length) return { status: 'NO_OPEN_SERVICE_TASK' };
  if (parsed.some(function(p) { return !p.start || !p.end; })) return { status: 'TASK_SCHEDULE_MISSING' };
  const keys = {};
  parsed.forEach(function(p) { keys[p.start.date + '|' + p.start.minutes + '|' + p.end.date + '|' + p.end.minutes] = p; });
  if (Object.keys(keys).length !== 1) return { status: 'TASKS_SCHEDULED_DIFFERENTLY', taskIds: parsed.map(function(p) { return p.taskId; }) };
  const task = parsed[0];
  if (task.start.date !== task.end.date || task.end.minutes <= task.start.minutes) return { status: 'TASK_SCHEDULE_NOT_SAME_DAY' };

  const dateField = svc_customField_(order, SVC.WORK_ORDER.dateField);
  if (!dateField.found || !dateField.value) return { status: dateField.ambiguous ? 'DATE_FIELD_AMBIGUOUS' : 'DATE_FIELD_EMPTY' };
  const woDate = svc_parseDate_(dateField.value, SVC.WORK_ORDER.dateFormat);
  if (!woDate) return { status: 'DATE_FIELD_UNREADABLE', value: dateField.value };

  const winField = svc_customField_(order, SVC.WORK_ORDER.windowField);
  if (!winField.found || !winField.value) return { status: winField.ambiguous ? 'WINDOW_FIELD_AMBIGUOUS' : 'WINDOW_FIELD_EMPTY' };
  const win = svc_parseWindow_(winField.value);
  if (!win) return { status: 'WINDOW_FIELD_UNREADABLE', value: winField.value };

  const taskText = task.start.date + ' ' + svc_formatMinutes_(task.start.minutes) + '–' + svc_formatMinutes_(task.end.minutes);
  const woText = woDate + ' ' + svc_formatMinutes_(win.start) + '–' + svc_formatMinutes_(win.end);
  if (woDate !== task.start.date || win.start !== task.start.minutes) {
    return { status: 'MISMATCH', mismatch: true, task: taskText, workOrder: woText, taskIds: parsed.map(function(p) { return p.taskId; }) };
  }
  return { status: 'MATCHED', date: woDate, windowStart: win.start, windowEnd: win.end,
    dateText: svc_formatDate_(woDate), windowText: svc_formatMinutes_(win.start) + ' – ' + svc_formatMinutes_(win.end),
    taskIds: parsed.map(function(p) { return p.taskId; }) };
}

// ---------- email ----------
function svc_renderEmail_(input, updated) {
  const name = svc_clean_(input.customerName), dateText = svc_clean_(input.dateText);
  const windowText = svc_clean_(input.windowText), address = svc_clean_(input.address);
  if (!name || !dateText || !windowText || !address) throw new Error('EMAIL_INCOMPLETE_DATA');
  const intro = updated
    ? 'Your fireplace service appointment has been updated.  Please find the new appointment details below:'
    : 'Your fireplace service appointment has been confirmed.  Please find the appointment details below:';
  const body =
    'Hi ' + name + ',\n\n' + intro + '\n\n' +
    'Date: ' + dateText + '\nArrival Window: ' + windowText + '\nService Address: ' + address + '\n\n' +
    'Before Our Visit:\n\n' +
    '* Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.\n' +
    '* The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.\n\n' +
    'Payment Options:\n' +
    'Our technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.  E-transfer payments can also be arranged through our office.\n\n' +
    'If you have any questions or need to make changes to your appointment, please contact our service department at ' + SVC.PHONE_TEXT + '.\n\n' +
    'Thank you for choosing Classic Fireplace & BBQ Store!';
  const htmlBody =
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222;">' +
    '<p>Hi ' + svc_esc_(name) + ',</p><p>' + svc_esc_(intro).replace('.  ', '.&nbsp; ') + '</p>' +
    '<p><strong>Date:</strong> ' + svc_esc_(dateText) + '<br><strong>Arrival Window:</strong> ' + svc_esc_(windowText) +
    '<br><strong>Service Address:</strong> ' + svc_esc_(address) + '</p>' +
    '<p><strong>Before Our Visit:</strong></p><ul>' +
    '<li>Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.</li>' +
    '<li>The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.</li></ul>' +
    '<p><strong>Payment Options:</strong><br>Our technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.&nbsp; E-transfer payments can also be arranged through our office.</p>' +
    '<p>If you have any questions or need to make changes to your appointment, please contact our service department at ' +
    '<a href="tel:' + SVC.PHONE_TEL + '">' + svc_esc_(SVC.PHONE_TEXT) + '</a>.</p>' +
    '<p>Thank you for choosing Classic Fireplace &amp; BBQ Store!</p></div>';
  return { subject: updated ? SVC.UPDATED_SUBJECT : SVC.SUBJECT, body: body, htmlBody: htmlBody };
}

// ---------- gathering ----------
function svc_openServiceTasksByOrder_() {
  const C = SVC.REPORT_COLUMNS, byOrder = {};
  svc_reportRows_('SERVICE_TASKS_REPORT_URL').forEach(function(r) {
    const orderId = svc_clean_(svc_first_(r, C.taskOrderId)), taskId = svc_clean_(svc_first_(r, C.taskId));
    if (!/^\d+$/.test(orderId) || !/^\d+$/.test(taskId)) return;
    const type = svc_norm_(svc_first_(r, C.taskType));
    if (type && !SVC.SERVICE_TASK_TYPES.some(function(t) { return type.indexOf(t) >= 0; })) return;
    if (SVC.CLOSED_TASK_STATUSES.indexOf(svc_norm_(svc_first_(r, C.taskStatus))) >= 0) return;
    (byOrder[orderId] = byOrder[orderId] || []);
    if (byOrder[orderId].indexOf(taskId) < 0) byOrder[orderId].push(taskId);
  });
  return byOrder;
}

function svc_inProgressWorkOrderIds_() {
  const C = SVC.REPORT_COLUMNS, ids = [];
  svc_reportRows_('SERVICE_WORK_ORDERS_REPORT_URL').forEach(function(r) {
    const id = svc_clean_(svc_first_(r, C.orderId)), status = svc_norm_(svc_first_(r, C.orderStatus));
    if (/^\d+$/.test(id) && (!status || status === SVC.WORK_ORDER.statusName) && ids.indexOf(id) < 0) ids.push(id);
  });
  return ids;
}

/** Fresh Striven evidence for one Work Order. */
function svc_evaluate_(orderId, taskIds, nowWall) {
  const order = svc_getOrder_(orderId);
  if (svc_id_(order) !== String(orderId)) return { status: 'ORDER_READ_MISMATCH' };
  if (!svc_orderStatusOk_(order)) return { status: 'NOT_IN_PROGRESS' };
  const base = { orderNumber: svc_clean_(svc_first_(order, ['orderNumber', 'OrderNumber', 'number', 'Number'])) };
  const schedules = (taskIds || []).map(svc_getTaskSchedule_);
  const appt = svc_matchAppointment_(order, schedules);
  if (appt.status !== 'MATCHED') return Object.assign(base, appt);
  if (appt.date < nowWall.date || (appt.date === nowWall.date && appt.windowStart <= nowWall.minutes)) {
    return Object.assign(base, { status: 'APPOINTMENT_IN_PAST' });
  }
  const customer = order.customer || order.Customer || {}, customerId = svc_id_(customer);
  const contactId = svc_id_(order.contact || order.Contact || {});
  if (!/^\d+$/.test(customerId)) return Object.assign(base, { status: 'ORDER_CUSTOMER_MISSING' });
  if (!/^\d+$/.test(contactId)) return Object.assign(base, { status: 'ORDER_CONTACT_MISSING' });
  const contact = svc_contactEmailName_(svc_getContact_(contactId));
  if (contact.ownerId !== customerId) return Object.assign(base, { status: 'CONTACT_NOT_OWNED_BY_CUSTOMER' });
  if (!contact.email) return Object.assign(base, { status: 'CONTACT_EMAIL_MISSING' });
  const customerName = contact.name || svc_clean_(svc_first_(customer, ['name', 'Name']));
  const address = svc_orderAddress_(order);
  if (!customerName) return Object.assign(base, { status: 'CUSTOMER_NAME_MISSING' });
  if (!address) return Object.assign(base, { status: 'SERVICE_ADDRESS_MISSING' });
  return Object.assign(base, appt, { status: 'READY', email: contact.email, customerName: customerName, address: address });
}

// ---------- state & log ----------
function svc_stateKey_(orderId) { return 'SVC_CONFIRM_' + orderId; }
function svc_log_(row) {
  const id = svc_prop_('LOG_SPREADSHEET_ID', false);
  if (!id) return;
  const ss = SpreadsheetApp.openById(id);
  const sh = ss.getSheetByName('Confirmation Log') || ss.insertSheet('Confirmation Log');
  if (sh.getLastRow() === 0) sh.appendRow(['When', 'Work Order ID', 'Order #', 'Result', 'To', 'Appointment', 'Detail']);
  sh.appendRow([new Date(), row.orderId, row.orderNumber || '', row.status, row.to || '', row.appointment || '', row.detail || '']);
}
function svc_alertOffice_(subject, text) {
  if (!SVC.OFFICE_ALERT_EMAIL || MailApp.getRemainingDailyQuota() < 2) return false;
  MailApp.sendEmail({ to: SVC.OFFICE_ALERT_EMAIL, subject: subject, body: text, name: SVC.SENDER_NAME });
  return true;
}

// ---------- run ----------
function svc_run_(send) {
  const props = PropertiesService.getScriptProperties();
  const now = new Date();
  const nowWall = { date: Utilities.formatDate(now, SVC.TIMEZONE, 'yyyy-MM-dd'),
    minutes: +Utilities.formatDate(now, SVC.TIMEZONE, 'H') * 60 + +Utilities.formatDate(now, SVC.TIMEZONE, 'm') };
  const out = { mode: send ? 'SEND' : 'PREVIEW', checked: 0, sent: 0, held: 0, unchanged: 0, errors: 0, items: [] };
  const tasksByOrder = svc_openServiceTasksByOrder_();

  svc_inProgressWorkOrderIds_().forEach(function(orderId) {
    if (send && out.sent >= SVC.MAX_SENDS_PER_RUN) return;
    out.checked++;
    const item = { orderId: orderId };
    try {
      const ev = svc_evaluate_(orderId, tasksByOrder[orderId], nowWall);
      Object.assign(item, ev);
      const key = svc_stateKey_(orderId);
      let state = null; try { state = JSON.parse(props.getProperty(key) || 'null'); } catch (e) { state = { status: 'UNREADABLE' }; }
      const apptKey = ev.status === 'READY' ? ev.date + ' ' + ev.windowText : '';

      if (ev.status !== 'READY') {
        out.held++;
        if (send && ev.mismatch) {
          const fp = 'MISMATCH|' + ev.task + '|' + ev.workOrder;
          if (!state || state.lastAlert !== fp) {
            svc_alertOffice_('Service appointment mismatch - Work Order ' + (ev.orderNumber || orderId),
              'The appointment confirmation for Work Order ' + (ev.orderNumber || orderId) + ' is on hold because Striven disagrees with itself.\n\n' +
              'Service Task: ' + ev.task + '\nWork Order fields: ' + ev.workOrder + '\n\nCorrect one of them; the confirmation will go out on the next run.');
            props.setProperty(key, JSON.stringify(Object.assign({}, state || {}, { lastAlert: fp })));
            svc_log_({ orderId: orderId, orderNumber: ev.orderNumber, status: 'MISMATCH_ALERTED', detail: fp });
          }
        }
        out.items.push(item);
        return;
      }

      let updated = false;
      if (state && (state.status === 'SENDING' || state.status === 'UNREADABLE')) {
        item.status = 'UNCERTAIN_PREVIOUS_SEND_NO_RETRY'; out.held++; out.items.push(item); return;
      }
      if (state && state.status === 'SENT') {
        if (state.appointment === apptKey) { out.unchanged++; item.status = 'ALREADY_CONFIRMED'; out.items.push(item); return; }
        if (SVC.RESCHEDULE_POLICY !== 'SEND_UPDATED') {
          item.status = 'RESCHEDULED_OFFICE_ALERT';
          if (send && state.lastAlert !== 'RESCHEDULE|' + apptKey) {
            svc_alertOffice_('Service appointment changed after confirmation - Work Order ' + (ev.orderNumber || orderId),
              'Confirmed with the customer: ' + state.appointment + '\nNow in Striven: ' + apptKey + '\n\nThe customer has not been emailed again.');
            state.lastAlert = 'RESCHEDULE|' + apptKey; props.setProperty(key, JSON.stringify(state));
            svc_log_({ orderId: orderId, orderNumber: ev.orderNumber, status: 'RESCHEDULED_OFFICE_ALERT', appointment: apptKey, detail: 'was ' + state.appointment });
          }
          out.held++; out.items.push(item); return;
        }
        updated = true;
      }

      const email = svc_renderEmail_(ev, updated);
      item.status = updated ? 'WOULD_SEND_UPDATE' : 'WOULD_SEND';
      if (!send) { out.items.push(item); return; }
      if (MailApp.getRemainingDailyQuota() < 3) { item.status = 'EMAIL_QUOTA_DEFERRED'; out.items.push(item); return; }

      // Durable intent first: an interrupted send is never replayed automatically.
      const next = { status: 'SENDING', appointment: apptKey, to: ev.email, at: new Date().toISOString(), sends: Number(state && state.sends || 0) + 1 };
      props.setProperty(key, JSON.stringify(next));
      const msg = { to: ev.email, subject: email.subject, body: email.body, htmlBody: email.htmlBody, name: SVC.SENDER_NAME };
      if (SVC.REPLY_TO) msg.replyTo = SVC.REPLY_TO;
      if (SVC.BCC) msg.bcc = SVC.BCC;
      MailApp.sendEmail(msg);
      next.status = 'SENT'; props.setProperty(key, JSON.stringify(next));
      out.sent++; item.status = updated ? 'SENT_UPDATE' : 'SENT'; out.items.push(item);
      svc_log_({ orderId: orderId, orderNumber: ev.orderNumber, status: item.status, to: ev.email, appointment: apptKey });
    } catch (err) {
      out.errors++; item.status = 'ERROR'; item.error = String(err && err.message || err); out.items.push(item);
      if (send) svc_log_({ orderId: orderId, status: 'ERROR', detail: item.error });
    }
  });
  return out;
}

// ---------- entry points ----------
/** Run from the editor: lists what would be sent and why others are held. Sends nothing, stores nothing. */
function previewServiceConfirmations() {
  const r = svc_run_(false);
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** Time-driven entry point. */
function runServiceConfirmations() {
  const hour = +Utilities.formatDate(new Date(), SVC.TIMEZONE, 'H');
  if (hour < SVC.RUN_HOURS.from || hour >= SVC.RUN_HOURS.to) return { status: 'OUTSIDE_HOURS' };
  if (!SVC.SEND_ENABLED) return { status: 'SEND_DISABLED' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { status: 'LOCK_BUSY' };
  try { const r = svc_run_(true); Logger.log(JSON.stringify(r)); return r; } finally { lock.releaseLock(); }
}

/** Run once from the editor to install a 15-minute trigger. */
function installTrigger() {
  ScriptApp.getProjectTriggers().filter(function(t) { return t.getHandlerFunction() === 'runServiceConfirmations'; })
    .forEach(function(t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('runServiceConfirmations').timeBased().everyMinutes(15).create();
  return ScriptApp.getProjectTriggers().map(function(t) { return t.getHandlerFunction(); });
}

/** Clear the saved state for one Work Order (e.g. after a manual resend decision). */
function resetConfirmationState(orderId) {
  PropertiesService.getScriptProperties().deleteProperty(svc_stateKey_(String(orderId)));
}
