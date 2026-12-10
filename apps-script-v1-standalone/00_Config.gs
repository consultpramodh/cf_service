// Service Appointment Confirmation — standalone Apps Script project.
// Secrets and report URLs live in Script Properties, never in this file:
//   CLIENT_ID, CLIENT_SECRET                 Striven API client credentials
//   SERVICE_WORK_ORDERS_REPORT_URL           Striven report API URL: Service Work Orders
//   SERVICE_TASKS_REPORT_URL                 Striven report API URL: Service Tasks
//   LOG_SPREADSHEET_ID (optional)            Google Sheet for the send/hold log

const SVC = Object.freeze({
  TIMEZONE: 'America/Toronto',
  API_BASE: 'https://api.striven.com',

  // Master switch for customer emails. Preview works while this is false.
  SEND_ENABLED: false,

  WORK_ORDER: Object.freeze({
    statusId: '25',                 // Striven Order Status: In Progress
    statusName: 'in progress',
    // Custom fields on the Work Order (matched by name, case-insensitive, or by ID).
    // CONFIRM THESE NAMES/IDS AGAINST STRIVEN BEFORE ENABLING.
    dateField: Object.freeze({ names: ['Service Date', 'Appointment Date'], ids: [] }),
    windowField: Object.freeze({ names: ['Arrival Window'], ids: [] }),
    dateFormat: 'MDY'               // how a slash date like 12/03/2026 is read: MDY or DMY
  }),

  // Column aliases in the Striven report rows.
  REPORT_COLUMNS: Object.freeze({
    orderId: ['SalesOrderId', 'Sales Order ID', 'WorkOrderId', 'Work Order ID', 'OrderId', 'Order ID', 'Id'],
    orderStatus: ['Status', 'StatusName', 'Status Name', 'OrderStatus', 'Order Status'],
    taskId: ['TaskId', 'Task ID', 'Id'],
    taskOrderId: ['SalesOrderId', 'Sales Order ID', 'WorkOrderId', 'Work Order ID', 'OrderId', 'Order ID'],
    taskStatus: ['Status', 'TaskStatus', 'Task Status', 'StatusName'],
    taskType: ['TaskType', 'Task Type', 'TaskTypeName', 'Task Type Name', 'Type']
  }),
  SERVICE_TASK_TYPES: ['service'],
  CLOSED_TASK_STATUSES: ['completed', 'complete', 'closed', 'cancelled', 'canceled', 'done'],

  MAX_SENDS_PER_RUN: 25,
  RUN_HOURS: Object.freeze({ from: 7, to: 20 }),   // Toronto time, inclusive start, exclusive end

  // What to do when the matched appointment changes after a confirmation was sent:
  //   'ALERT_OFFICE'  notify OFFICE_ALERT_EMAIL, do not email the customer again
  //   'SEND_UPDATED'  email the customer an "Updated Appointment Confirmation"
  RESCHEDULE_POLICY: 'ALERT_OFFICE',

  SENDER_NAME: 'Classic Fireplace & BBQ Store',
  REPLY_TO: '',                    // e.g. the service department mailbox
  BCC: '',
  OFFICE_ALERT_EMAIL: '',          // receives mismatch / reschedule alerts; blank = log only

  SUBJECT: 'Appointment Confirmation - Classic Fireplace & BBQ Store',
  UPDATED_SUBJECT: 'Updated Appointment Confirmation - Classic Fireplace & BBQ Store',
  PHONE_TEXT: '289-624-2929 Ext 1',
  PHONE_TEL: '+12896242929,1'
});
