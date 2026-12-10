// Striven API access. Read-only: this project never writes to Striven.

function svc_prop_(name, required) {
  const v = String(PropertiesService.getScriptProperties().getProperty(name) || '').trim();
  if (required && !v) throw new Error('Missing Script Property ' + name);
  return v;
}

function svc_token_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('SVC_STRIVEN_TOKEN');
  if (cached) return cached;
  const res = UrlFetchApp.fetch(SVC.API_BASE + '/accesstoken', {
    method: 'post',
    payload: { grant_type: 'client_credentials', client_id: svc_prop_('CLIENT_ID', true),
      client_secret: svc_prop_('CLIENT_SECRET', true), scope: 'api' },
    contentType: 'application/x-www-form-urlencoded',
    muteHttpExceptions: true
  });
  if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) {
    throw new Error('Striven authentication failed HTTP ' + res.getResponseCode());
  }
  const body = JSON.parse(res.getContentText() || '{}');
  if (!body.access_token) throw new Error('Striven authentication returned no access_token.');
  cache.put('SVC_STRIVEN_TOKEN', body.access_token, Math.max(60, Math.min(Number(body.expires_in || 3600) - 300, 3300)));
  return body.access_token;
}

function svc_fetchJson_(url, options) {
  const opts = Object.assign({ method: 'get' }, options || {});
  opts.muteHttpExceptions = true;
  opts.headers = Object.assign({ Authorization: 'Bearer ' + svc_token_(), Accept: 'application/json' }, opts.headers || {});
  const res = UrlFetchApp.fetch(url, opts);
  const code = res.getResponseCode(), text = res.getContentText();
  if (code < 200 || code >= 300) throw new Error('Striven HTTP ' + code + ': ' + String(text).slice(0, 300));
  return text ? JSON.parse(text) : null;
}

function svc_rowsOf_(json) {
  if (!json) return [];
  if (Array.isArray(json)) return json;
  const keys = ['data', 'Data', 'items', 'Items', 'rows', 'Rows', 'results', 'Results'];
  for (let i = 0; i < keys.length; i++) {
    const v = json[keys[i]];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') { const inner = svc_rowsOf_(v); if (inner.length) return inner; }
  }
  return [];
}

/** All rows of a Striven report URL. Fails rather than returning a truncated list. */
function svc_reportRows_(propertyName) {
  const base = svc_prop_(propertyName, true), size = 1000, all = [];
  for (let page = 0; page < 50; page++) {
    const rows = svc_rowsOf_(svc_fetchJson_(base + (base.indexOf('?') < 0 ? '?' : '&') + 'PageIndex=' + page + '&PageSize=' + size));
    Array.prototype.push.apply(all, rows);
    if (rows.length < size) return all;
  }
  throw new Error('REPORT_TRUNCATED ' + propertyName);
}

function svc_getOrder_(orderId) {
  return svc_fetchJson_(SVC.API_BASE + '/v1/sales-orders/' + encodeURIComponent(orderId)) || {};
}

function svc_getContact_(contactId) {
  return svc_fetchJson_(SVC.API_BASE + '/v1/contacts/' + encodeURIComponent(contactId)) || {};
}

/** v1 DesiredStartDate/DesiredEndDate is the canonical Task schedule (v2 has a known PM defect). */
function svc_getTaskSchedule_(taskId) {
  const raw = svc_fetchJson_(SVC.API_BASE + '/v1/tasks/' + encodeURIComponent(taskId)) || {};
  return {
    taskId: String(taskId),
    start: svc_first_(raw, ['desiredStartDate', 'DesiredStartDate', 'startDate', 'StartDate']),
    end: svc_first_(raw, ['desiredEndDate', 'DesiredEndDate', 'dueDate', 'DueDate'])
  };
}
