# cf_service

Service department automation for Classic Fireplace & BBQ Store.

- `data/`: service-area reference data.
- `apps-script-v1-standalone/`: **Service Appointment Confirmation v1**, a standalone Apps Script project. Kept for reference only.

> **Current version:** `apps-script/61_Service_Notifications.gs` in `cf_taskmapping` (v2). It runs inside Task Mapping, uses its shared Striven helpers, and adds the API-budget limits. Make changes there, not here.

## Service Appointment Confirmation (v1, standalone; superseded)

Striven's Sales Order notification is one generic email for every order type, and its merge fields have no appointment date, arrival window or service address. This project sends the Service confirmation email itself. It only reads from Striven and never writes to it.

### When an email is sent

Every 15 minutes (7 AM–8 PM Toronto time), for each Work Order in the Service Work Orders report:

1. A fresh Striven read says the order is **In Progress** (status 25).
2. Its open **Service Task(s)** have one schedule, read from Striven (`DesiredStartDate`/`DesiredEndDate`). Several tasks on the same visit, such as one per fireplace, count as one schedule.
3. The Work Order custom fields **match the Task**:
   - the date field equals the Task date, and
   - the arrival-window field starts at the Task start time.

   The email shows the arrival window from the Work Order field.
4. The appointment is still in the future.
5. The order contact belongs to the order's customer and has an email address.

If any check fails, the email is held and logged. If the date or time disagree, the office is alerted once (`OFFICE_ALERT_EMAIL`), and the email goes out automatically once Striven is corrected.

Each Work Order is confirmed once. If the appointment changes afterwards, `RESCHEDULE_POLICY` decides what happens:
- `ALERT_OFFICE` (default): alert the office, don't email the customer again.
- `SEND_UPDATED`: email the customer an "Updated Appointment Confirmation".

If a send is interrupted, it is never retried automatically. `resetConfirmationState(orderId)` clears the saved state for one order.

### Setup

1. Create a new Apps Script project under the mailbox that should send the emails. Copy in the files from `apps-script-v1-standalone/`, including `appsscript.json`.
2. Add these in **Project Settings → Script Properties**:
   - `CLIENT_ID` and `CLIENT_SECRET`: Striven API credentials.
   - `SERVICE_WORK_ORDERS_REPORT_URL`: the Striven report API URL for Service Work Orders.
   - `SERVICE_TASKS_REPORT_URL`: the Striven report API URL for Service Tasks. It needs columns for the task ID, sales order ID, task type and status.
   - `LOG_SPREADSHEET_ID` (optional): a Google Sheet that gets a "Confirmation Log" tab.
3. In `00_Config.gs`:
   - Confirm the custom field names or IDs in `WORK_ORDER.dateField` and `WORK_ORDER.windowField`.
   - Set `REPLY_TO`, `OFFICE_ALERT_EMAIL` and `RESCHEDULE_POLICY`.
4. Run `previewServiceConfirmations` and check the log. It lists every In-Progress Work Order with `WOULD_SEND` or the reason it is held. It sends nothing.
5. Set `SEND_ENABLED: true` and run `installTrigger` once.

### Arrival window formats understood

`9-11 AM`, `9:00 AM - 11:00 AM`, `11-1 PM`, `10-12 AM` (read as 10 AM to noon), `1pm to 3pm`, `13:00-15:00`. A window with no AM/PM, such as `9-11`, is held rather than guessed.

### Tests

```bash
node tests/confirmation-v1-standalone.test.js
```
