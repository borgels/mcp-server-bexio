# Tools

Every tool the server offers, and the rules every change follows. The write tools run only when writes are on ([configuration.md](configuration.md#access-control)).

## Rules

- Read-only by default; writes are opt-in per instance. Which writes a person may make is the embedding host's decision; the server covers the API a bookkeeper, a salesperson and a project lead use every day.
- Deletion is only of drafts (an invoice, a quote, a bill from a supplier) and of lines on a document that can still be changed, checked on the record right before the delete. Nothing issued, booked, paid or sent is deleted, and no booked manual entry is changed. An issued invoice that is not paid can be canceled as bexio cancels it: it stays with its number and history, marked canceled. The chart of accounts, taxes, currencies, bank accounts, users and the company's settings are read only. No tool orders a payment or moves money, no tool takes a receiver of money or mail, and no bank details are sent, whatever the configuration.
- Amounts in and out are exact to the Rappen: every amount is a decimal with at most two decimals, written as text (`"1240.50"`), and is sent in the form each endpoint documents without rounding.

## Tool list

| Tool | Purpose |
|---|---|
| `bexio_check_connection` | Whether bexio accepts the connection and shows the company; on failure a reason code and what to do. |
| `bexio_get_company_profile` | The company: name, legal form, address, VAT and trade register numbers. |
| `bexio_list_users` | The users, read only (for the responsible person on a document). |
| `bexio_list_settings` | Lists from the settings, read only: units, payment types, countries, languages, contact groups, project statuses and types, business activities, timesheet statuses, account groups, business years, VAT periods, currencies, document templates. |
| `bexio_list_contacts` / `bexio_get_contact` | Customers, suppliers and persons, by name, e-mail, city or kind. |
| `bexio_create_contact` / `bexio_update_contact` *(write)* | Create or change a contact; the change answers with the old values. |
| `bexio_list_invoices` / `bexio_get_invoice` / `bexio_list_invoice_payments` | Sales invoices by status, contact or date; one invoice with lines; its payments. |
| `bexio_create_invoice` *(write)* | Create a draft invoice with lines (custom lines, item lines, text lines). |
| `bexio_update_invoice_draft` *(write)* | Change the header of a draft invoice. |
| `bexio_change_invoice_lines` / `bexio_change_quote_lines` / `bexio_change_order_lines` *(write)* | Add, change and remove up to 50 lines of a draft invoice or quote, or a pending order, in one call. |
| `bexio_cancel_invoice` *(write)* | Cancel an issued invoice that is not paid; it stays with its number and history, marked canceled. |
| `bexio_issue_invoice` / `bexio_mark_invoice_sent` *(write)* | Issue a draft invoice; mark an issued invoice as sent. |
| `bexio_send_invoice` *(write)* | E-mail an issued invoice to the contact's own address in bexio (no receiver can be given). |
| `bexio_register_invoice_payment` *(write)* | Register in the accounts a payment received on an issued invoice; moves no money. |
| `bexio_delete_invoice_draft` *(delete)* | Delete a draft invoice. |
| `bexio_list_reminders` | The payment reminders of an invoice. |
| `bexio_create_reminder` / `bexio_send_reminder` / `bexio_mark_reminder_sent` *(write)* | Create the next reminder; e-mail it to the contact's own address; mark it as sent. |
| `bexio_list_quotes` / `bexio_get_quote` | Quotes by status, contact or date. |
| `bexio_create_quote` / `bexio_update_quote_draft` *(write)* | Create a draft quote with lines; change the header of a draft. |
| `bexio_issue_quote` / `bexio_accept_quote` / `bexio_decline_quote` / `bexio_mark_quote_sent` *(write)* | Move a quote along. |
| `bexio_send_quote` *(write)* | E-mail an issued quote to the contact's own address in bexio. |
| `bexio_create_order_from_quote` / `bexio_create_invoice_from_quote` *(write)* | Turn a pending or confirmed quote into an order or a draft invoice. |
| `bexio_delete_quote_draft` *(delete)* | Delete a draft quote. |
| `bexio_list_orders` / `bexio_get_order` | Orders by status, contact or date. |
| `bexio_create_order` / `bexio_update_order` / `bexio_create_invoice_from_order` *(write)* | Create an order, change a pending one, invoice it. |
| `bexio_list_bills` / `bexio_get_bill` / `bexio_list_bill_payments` | Bills from suppliers (purchase module) and their payments; bank details left out. |
| `bexio_create_bill` / `bexio_update_bill_draft` *(write)* | Register a bill as a draft with lines (the supplier's address comes from the contact); change a draft. |
| `bexio_book_bill` *(write)* | Book a draft bill; what bexio needs to book it is checked first, and bexio's reason is given when it refuses. |
| `bexio_register_bill_payment` *(write)* | Register in the accounts a payment made outside bexio on a booked bill (type MANUAL); orders no payment, names no receiver. |
| `bexio_delete_bill_draft` *(delete)* | Delete a draft bill. |
| `bexio_list_items` / `bexio_get_item` | Items (products and services). |
| `bexio_create_item` / `bexio_update_item` *(write)* | Create or change an item. |
| `bexio_list_projects` / `bexio_get_project` | Projects. |
| `bexio_create_project` / `bexio_update_project` / `bexio_archive_project` *(write)* | Create, change, archive or reactivate a project. |
| `bexio_list_timesheets` / `bexio_get_timesheet` | Time entries by project, user or customer. |
| `bexio_create_timesheet` / `bexio_update_timesheet` *(write)* | Register time (a duration on a date), change a time entry. |
| `bexio_list_accounts` | The chart of accounts, read only. |
| `bexio_get_journal` / `bexio_list_manual_entries` | The journal for a period or an account; the manual entries. |
| `bexio_trial_balance` / `bexio_income_statement` | Trial balance (debit, credit and balance per account) and income statement (earnings, expenditures and result) for a period given as dates or as a business year (by default the current business year), computed from the journal in the currency of the general ledger. |
| `bexio_overdue_by_customer` | Who owes us money: the issued invoices past their due date today, summed per customer in the base currency (the currency of the general ledger), by age (1-30, 31-60, 61-90, over 90 days) and with the oldest due date. A fixed answer (`outputSchema`, `structuredContent`); invoices in another currency are counted, not converted. |
| `bexio_aged_receivables` / `bexio_aged_payables` | What is open on issued invoices and on booked bills from suppliers at a date, by days past due (not due, 0-30, 31-60, 61-90, over 90), per currency and per customer or supplier. |
| `bexio_create_manual_entry` *(write)* | Book a manual entry: single, group or compound (the compound lines must balance to the Rappen). |
| `bexio_list_taxes` | VAT rates, read only. |
| `bexio_list_bank_accounts` / `bexio_get_bank_account` | The company's own bank accounts, read only; full account numbers (IBAN, QR-IBAN, account number, postal account) left out. |
| `bexio_list_files` / `bexio_get_file` / `bexio_get_file_usage` | Files in the inbox and where they are used. |
| `bexio_upload_file` *(write)* | Upload a file (PDF, image, CSV, text, XML, Word or Excel; at most 10 MB) to the inbox, to attach to a bill. |

Every change to an existing record reads it first and checks its status: an issued, booked, paid or canceled document is refused with our own text, and nothing is sent. A delete answers with `deleted` and the record's number and status under `before`. Answers keep bexio's field names; a third party's bank details (the IBAN or account number of a supplier on a bill or a payment, every `receiver_*` field) and embedded images are left out, and message lists inside a successful answer (`errors`, `warnings`) are reduced to their number.

**Not in bexio's API:** credit notes ("No, currently Credit Notes are not available", bexio API FAQ). An issued invoice is corrected in bexio itself.

**Not covered yet** (issues in this repository): reverting an issued invoice to a draft, discount and subtotal lines added to an existing document, deliveries, expenses, purchase orders, outgoing payments by IBAN or QR (they order a payment and name a receiver, and stay outside this server), bank payments, notes and tasks, project milestones and work packages, files on manual entries, PDFs and file downloads, the payroll API (employees, absences, paystubs), deleting a time entry, deleting a reminder or marking it unsent, additional addresses and contact persons on a contact, and copying a document.
