# Service request pipeline: error audit (Dec 7, 2026)

Source: `03 Operator Queue` Status column (about 420 requests, Jun 5 to Dec 7, 2026), with the live
ServiceOps code (the stack released on Nov 3, 2026, Apps Script v5.14.5 plus the Nov 2–3 releases).

## What is still happening (current code, Oct 23 to Dec 7)

About 110 requests came in. All but 6 completed automatically, and none of these got stuck partway.

| # | Problem (Queue wording) | Count | Root cause | Fix in this PR |
|---|---|---|---|---|
| 1 | "Blocked location match … multiple Locations … same street/postal" | 2 (Nov 7, Nov 9) | Striven has 2+ Location records for the same address under one Customer. Matching treated duplicates as ambiguity. | Pick one by rule: only active, then Primary Location, then the Location used for the latest service, then the oldest record. Different units or addresses are never merged. |
| 2 | "Existing Sales Order … failed read-only certification: billToLocation, shipToLocation, customFields" | 2 (Nov 16, Nov 24) | The Sales Order points at a different Location record than the one ServiceOps chose. That other record is usually a duplicate of the same address. (customFields was already treated as fixable.) | Certification accepts it when both Location IDs belong to the request's Customer and have the same address and postal code. A different address still blocks. |
| 3 | "Existing Contact 38360 did not pass direct identity verification" | 1 (Nov 26) | Name check compared raw text: "Frank (Francis)" vs "Francis", "O'Neill" vs "O’Neill" counted as different people. | Names are compared without punctuation, apostrophes or accents, and a nickname in brackets matches. A phone or email match is still required, and the whole surname must still match. |
| 4 | "Multiple Contacts on the resolved Customer have the submitted name" | 1 (Dec 1) | Duplicate Contact records with the same name under one Customer. | Link the oldest record when every candidate has exactly the same full name. Different names stay in review. |
| 5 | NEEDS REVIEW rows that staff already handled in Striven | 3 of the 6 above already have a Sales Order and Task | Nothing ever re-checked a review row after 7 days. | Backlog sweep (below) records the order on the row for a person to close, and re-checks Sales Order reviews with today's rules. |
| 6 | "Sales Order creation time: unavailable" on COMPLETED rows | 2 (Oct 30, Nov 28) | The Queue only read the time from ServiceOps' own creation record. Orders that were linked, not created, have no such record. | Fall back to the order's Created At in Striven Operational Data. |

## Historical (older code versions, mostly fixed already)

| State | Count | Period | Notes |
|---|---|---|---|
| CUSTOMER RESOLVED (stuck) | 124 | Jun 5 – Oct 22 | Mostly Jul–Aug (94). Many already have a Sales Order linked but the stage never moved. |
| SALES ORDER CREATED (never certified to COMPLETED) | 37 | Sep 3 – Sep 21 | An earlier version stopped after creating the order. |
| READY FOR LOCATION CREATE | 24 | Jun 21 – Oct 23 | 4 since October, fixed by the Nov 2 "durable location" release. |
| READY FOR CUSTOMER CREATE | 10 | Jun 17 – Aug 18 | None since Aug 18. |
| CUSTOMER STRUCTURE COMPLETE | 6 | Sep 14 – Sep 26 | None since Sep 26. |
| READY FOR CONTACT CREATE | 1 | Jun 17 | |
| NEEDS REVIEW: "Quoted / SO created and verified, manual review" | 9 | Jul 31 – Sep 2 | That rule was retired; still flagged. |
| NEEDS REVIEW: "Durable Sales Order already exists" | 3 | Aug 29 – Aug 31 | Retired rule. |
| NEEDS REVIEW with no reason shown | 11 | Sep 15 – Sep 21 | An earlier version didn't record a reason. |
| NEEDS REVIEW: Customer identity conflict | 4 | Jun 15, Sep 24–25 | Genuine: two Striven Customers match. Needs a person. |
| NEEDS REVIEW: household phone, location review, postal mismatch, possible duplicate, UNCERTAIN_RECONCILE | 2 + 2 + 1 + 1 + 1 | Jul – Sep | Genuine judgement calls, or a write whose outcome was unknown. Needs a person. |
| COMPLETED but "creation time unavailable" | 33 | Sep 12 – Nov 28 | Display only (fix 6). |

Why the old rows never cleared: the watchdog only retries requests from the **last 7 days**. Anything
that stalled longer was never looked at again, so it stayed in its in-progress stage indefinitely.

## Backlog sweep (new; Google Sheet only, off by default)

`CF.EventDrivenServiceAutomation.staleSweep` never writes to Striven and can never create a Sales Order.

* `RUN_StaleSweepPreview()` is read-only and lists what would change.
* `RUN_StaleSweepApply()` runs it once (25 rows max per run).
* Scheduled runs (every 6 hours, from the existing watchdog) start only after you set the script property
  `CF_SERVICEOPS_STALE_SWEEP_ENABLED=TRUE`.

What it does per row. It never marks anything COMPLETED itself. Every order must pass the normal automatic check.

* NEEDS REVIEW for an old Sales Order rule (Quoted, durable order exists, failed certification): re-checks the order with today's rules (one read-only GET) and re-queues it if it now passes.
* Other NEEDS REVIEW rows: if the existing matcher finds the order staff created, it records the link so the operator sees it. The review stays for a person to close.
* Stalled more than 7 days with a Sales Order (known or newly matched): re-queued so the order is certified the normal way.
* Stalled more than 7 days with no Sales Order: moved to NEEDS REVIEW with "Stalled … confirm whether service is still needed".
* Customer identity conflicts, possible duplicates, UNCERTAIN_RECONCILE and duplicate-risk rows are skipped.

## Needs a person, not code

* Merge the duplicate Location/Contact records in Striven for Customers 29931, 32518, 52103, 58231 and 59891.
  The new rules route around duplicates, but cleaning them up keeps service history in one place.
* Decide the 4 customer identity conflicts (Customers 62665/46393/46404, 56901/41986, 50965/59901, 54735/41727).
