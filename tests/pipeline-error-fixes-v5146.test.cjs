// Regression tests for the v5.14.6 pipeline-error fixes (sheet audit 2026-12-07).
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const read = f => fs.readFileSync(f, 'utf8');
const slice = (s, start, end) => { const a = s.indexOf(start), b = s.indexOf(end, a + 1); assert(a >= 0 && b > a, 'slice ' + start); return s.slice(a, b); };
const clean_ = v => String(v ?? '').trim();
const upper_ = v => clean_(v).toUpperCase();

// 1) Contact direct identity: punctuation / nickname differences are not conflicts.
{
  const s = read('src/60_Striven_Write.gs');
  const code = slice(s, '    function identity_(c){', '    var scopedEvidenceV5135=');
  const make = record => {
    const ctx = { record, clean_, upper_, normEmail_: v => clean_(v).toLowerCase(), normPhone_: v => clean_(v).replace(/\D/g, '').slice(-10),
      prop_: (o, keys) => { for (const k of keys) if (o && o[k] !== undefined) return o[k]; return ''; }, arr_: v => Array.isArray(v) ? v : [] };
    vm.runInNewContext(code + ';this.identity_=identity_;', ctx);
    return ctx.identity_;
  };
  const contact = (first, last, phone) => ({ FirstName: first, LastName: last, Phones: [{ Number: phone }], Emails: [] });
  let id = make({ 'First Name': 'Frank (Francis)', 'Last Name': "O'Neill", 'Normalized Phone': '4165550100' });
  assert.equal(id(contact('Francis', 'O’Neill', '416-555-0100')).ok, true, 'nickname + curly apostrophe');
  assert.equal(id(contact('Frank', 'ONeill', '4165550100')).ok, true, 'apostrophe dropped');
  assert.equal(id(contact('Mary', "O'Neill", '4165550100')).ok, false, 'different first name still conflicts');
  assert.equal(id(contact('Frank', 'Smith', '4165550100')).ok, false, 'different surname still conflicts');
  const hy = make({ 'First Name': 'Ann', 'Last Name': 'Smith-Jones', 'Normalized Phone': '4165550100' });
  assert.equal(hy(contact('Ann', 'Smith-Brown', '4165550100')).ok, false, 'partial compound surname is a conflict');
  assert.equal(hy(contact('Ann', 'Smith Jones', '4165550100')).ok, true, 'hyphen vs space');
  assert.equal(id(contact('Frank', "O'Neill", '9055550100')).ok, false, 'no phone/email match still fails');
  id = make({ 'First Name': 'José', 'Last Name': 'Núñez', 'Normalized Phone': '4165550100' });
  assert.equal(id(contact('Jose', 'Nunez', '4165550100')).ok, true, 'accents');
}

// 2) Sales Order certification: duplicate Location record at the same premises.
{
  const s = read('src/60_Striven_Write.gs');
  const code = slice(s, '  function v514LocationCacheRows_(locationId){', '  function v511ReadOnlyVerify_(');
  const util = { normalizeAddress: v => upper_(v).replace(/\bSTREET\b/g, 'ST').replace(/[^A-Z0-9]/g, ''), normalizePostal: v => upper_(v).replace(/[^A-Z0-9]/g, '') };
  const ctx = { clean_, deps_: () => ({ util }) };
  vm.runInNewContext(code + ';this.f=v514SamePremisesLocation_;', ctx);
  const rows = {
    '100': { 'Location ID': '100', 'Customer ID': '9', 'Full Address': '109 Front Street E, Unit PH45, Toronto', 'Postal Code': 'M5A 4P7' },
    '200': { 'Location ID': '200', 'Customer ID': '9', 'Full Address': '109 Front St E, Unit PH45, Toronto', 'Postal Code': 'm5a4p7' },
    '300': { 'Location ID': '300', 'Customer ID': '9', 'Full Address': '12 Other Rd, Toronto', 'Postal Code': 'M4E 1A1' },
    '400': { 'Location ID': '400', 'Customer ID': '8', 'Full Address': '109 Front St E, Unit PH45, Toronto', 'Postal Code': 'M5A 4P7' }
  };
  const readRows = id => rows[id] ? [rows[id]] : [];
  assert.equal(ctx.f('9', '100', '200', '200', readRows).samePremises, true, 'same premises duplicate accepted');
  assert.equal(ctx.f('9', '100', '300', '300', readRows).samePremises, false, 'different address still blocks');
  assert.equal(ctx.f('9', '100', '400', '400', readRows).samePremises, false, 'other customer location blocks');
  assert.equal(ctx.f('9', '100', '200', '300', readRows).samePremises, false, 'bill != ship blocks');
  assert.equal(ctx.f('9', '100', '0', '0', readRows).samePremises, false, 'missing handled elsewhere');
  assert(s.includes("((missingLocationRepresentation||samePremisesLocation)&&(key==='billToLocation'||key==='shipToLocation'))"), 'wired into repairable issues');
}

// 3) Matching: duplicate Location and Contact records resolve deterministically.
{
  const s = read('src/40_Matching_Profile.gs');
  const uniqueById_ = (rows, h) => { const seen = {}; return rows.filter(r => { const k = String(r[h]); if (seen[k]) return false; seen[k] = true; return true; }); };
  const ctx = { clean_, uniqueById_ };
  vm.runInNewContext(slice(s, '  function locationActive_(row) {', '  function resolveLocation_(') + ';this.pick=duplicateLocationPick_;', ctx);
  const L = (id, extra = {}) => Object.assign({ 'Location ID': id, 'Location Name': '', Status: 'Active', 'Created At': '' }, extra);
  assert.equal(ctx.pick([L('5'), L('3')], '1', {}).row['Location ID'], '3', 'oldest id');
  assert.equal(ctx.pick([L('5', { 'Location Name': 'Primary Location' }), L('3')], '1', {}).rule, 'PRIMARY LOCATION');
  assert.equal(ctx.pick([L('5'), L('3', { Status: 'Inactive' })], '1', {}).row['Location ID'], '5', 'only active');
  const maps = { operationalByCustomer: { '1': [{ 'Location ID': '3', 'Created At': '2025-01-01' }, { 'Location ID': '5', 'Created At': '2026-11-01' }] } };
  assert.equal(ctx.pick([L('3'), L('5')], '1', maps).row['Location ID'], '5', 'most recent work wins');
  assert.equal(ctx.pick([L('3')], '1', {}), null, 'single candidate is not a duplicate case');
  assert(s.includes('var structuredPick = duplicateLocationPick_(structured, customerId, maps);'));
  assert(s.includes('var exactPick = duplicateLocationPick_(exact, customerId, maps);'));

  const c2 = { clean_, uniqueById_ };
  vm.runInNewContext(slice(s, '  function contactFullNameKey_(row) {', '    function resolveContact_(') + ';this.pick=duplicateContactPick_;this.match=duplicateContactMatch_;', c2);
  const C = (id, name) => ({ 'Contact ID': id, 'Full Name': name });
  assert.equal(c2.pick([C('900', 'Ann Lee'), C('120', 'ANN  LEE')], true)['Contact ID'], '120', 'identical names -> oldest');
  assert.equal(c2.pick([C('900', 'Ann Lee'), C('120', 'Ann Lee-Park')], true), null, 'different names stay in review');
  assert.equal(c2.pick([C('900', 'Ann Lee'), C('120', 'Ann Lee Park')], false)['Contact ID'], '120', 'identifier+name duplicates');
  assert.equal(c2.match(C('120', 'Ann Lee'), [C('900', 'Ann Lee'), C('120', 'Ann Lee')], 'M').status, 'MATCHED');
}

// 4) Backlog sweep classification is sheet-only and conservative.
{
  const s = read('src/70_Workflow_Automation.gs');
  const ctx = { clean_, upper_, RECOVERY_LOOKBACK_MS: 7 * 864e5,
    IN_FLIGHT_STAGES: ['NEW INTAKE', 'READY FOR CUSTOMER CREATE', 'READY FOR LOCATION CREATE', 'READY FOR CONTACT CREATE', 'CREATING CUSTOMER STRUCTURE', 'CUSTOMER RESOLVED', 'CUSTOMER STRUCTURE COMPLETE', 'SALES ORDER CREATED'],
    terminal_: r => /^(COMPLETED|CANCELLED|DUPLICATE)/.test(upper_(r['Current Stage'])),
    dateMs_: v => new Date(v).getTime() || 0,
    knownOrderId_: r => clean_(r['Work Order ID']) };
  vm.runInNewContext(slice(s, '  function staleExistingOrderReview_(r){', '  function recoverStaleExistingOrderReview_(') + slice(s, '  function staleSweepClassify_(r,nowMs){', '  function staleSweepPark_(') + ';this.c=staleSweepClassify_;', ctx);
  const now = new Date('2026-12-07T12:00:00Z').getTime();
  const R = o => Object.assign({ 'Submitted At': '2026-10-01T10:00:00Z', 'Matched Customer ID': '9', 'Duplicate Risk Status': 'NONE' }, o);
  assert.equal(ctx.c(R({ 'Current Stage': 'COMPLETED' }), now), null);
  assert.equal(ctx.c(R({ 'Current Stage': 'CUSTOMER RESOLVED', 'Submitted At': '2026-12-06T10:00:00Z' }), now), null, 'recent in-flight is the worker\'s job');
  assert.equal(ctx.c(R({ 'Current Stage': 'CUSTOMER RESOLVED' }), now).action, 'TRY_LINK');
  assert.equal(ctx.c(R({ 'Current Stage': 'SALES ORDER CREATED', 'Work Order ID': '1' }), now).action, 'REQUEUE');
  assert.equal(ctx.c(R({ 'Current Stage': 'NEEDS REVIEW', 'Work Order ID': '587447', 'Manual Review Reason': 'Multiple Contacts on the resolved Customer have the submitted name.' }), now).action, 'LEAVE', 'never auto-closes without certification');
  assert.equal(ctx.c(R({ 'Current Stage': 'NEEDS REVIEW', 'Work Order ID': '586934', 'Manual Review Reason': 'Existing Sales Order 586934 failed read-only certification: billToLocation. DO NOT CREATE ANOTHER SALES ORDER.' }), now).action, 'RECERTIFY');
  assert.equal(ctx.c(R({ 'Current Stage': 'NEEDS REVIEW', 'Matched Customer ID': '' }), now).action, 'LEAVE', 'customer identity conflicts stay with a person');
  assert.equal(ctx.c(R({ 'Current Stage': 'NEEDS REVIEW', 'Work Order ID': '1', 'Manual Review Reason': 'Possible duplicate of SR-1.' }), now).action, 'LEAVE');
  assert.equal(ctx.c(R({ 'Current Stage': 'NEEDS REVIEW', 'Manual Review Reason': 'Unsafe customer/contact reconciliation state UNCERTAIN_RECONCILE_REQUIRED was parked.' }), now).action, 'LEAVE');
  const sweep = slice(s, '  function staleSweep(options){', '  function scheduledStaleSweep_(){');
  assert(!/'Current Stage':'COMPLETED'/.test(sweep) && !s.includes('function staleSweepClose_'), 'sweep never marks COMPLETED directly');
  assert(!/OrderPreflight\.(approveRequest|executeApproved)|StrivenHttp|http\.request/.test(sweep), 'sweep never writes to Striven');
  assert(s.includes("if(upper_(props_().getProperty(STALE_SWEEP_ENABLED))!=='TRUE')return{ok:true,status:'STALE_SWEEP_DISABLED'"), 'scheduled sweep is opt-in');
}

// 5) Queue: Sales Order created time falls back to Striven operational data.
{
  const s = read('src/50_Operator_Queue.gs');
  const ctx = { clean_, upper_, parseJournal_: v => { try { return JSON.parse(v || '{}'); } catch { return {}; } },
    CF: { Util: { readRecords: () => [{ 'Entity Type': 'WORK_ORDER', 'Work Order ID': '587187', 'Created At': '2026-11-24 10:05' }] } } };
  vm.runInNewContext(slice(s, '  var operationalOrderDates_=null;', '  function processComplete_(r){') + ';this.p=processedValue_;', ctx);
  assert.equal(ctx.p({ 'Request ID': 'SR-1', 'Work Order ID': '587187', 'Write Journal JSON': '' }), '2026-11-24 10:05');
  const own = JSON.stringify({ requestId: 'SR-2', salesOrderCreate: { certification: { result: { salesOrderId: '5', orderCreatedAt: '2026-12-01 09:00' } } } });
  assert.equal(ctx.p({ 'Request ID': 'SR-2', 'Work Order ID': '5', 'Write Journal JSON': own }), '2026-12-01 09:00', 'journal still wins');
  assert.equal(ctx.p({ 'Request ID': 'SR-3', 'Work Order ID': '', 'Write Journal JSON': '' }), '');
}
console.log('pipeline-error-fixes-v5146 tests passed');
