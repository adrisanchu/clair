# Bank statement parsers

This directory turns a user-uploaded bank export (CSV or Excel) into a list of
`NormalizedTransaction`s ready for dedup + import.

## How it fits together

```
uploadAndParse(file)              index.ts   ← single entry point
  ├─ detect file type (csv / xls / xlsx)
  ├─ pick a profile
  │     • profileIdHint (stored on the account)        ← primary path
  │     • detectProfile / detectXLSXProfile (fingerprint)
  │     • else → detectAdaptiveProfile (detector.ts)   ← generic fallback
  ├─ parseCSV / parseXLSX  ── strict profile parse
  │     └─ if >50% rows skipped → re-run with adaptive detection
  └─ per row: normalizeRow (normalizer.ts) → POST_NORMALIZE hook → preCategorize
```

- **`types.ts`** — `BankParserProfile` (the declarative shape a profile fills in) and
  `NormalizedTransaction` (the output row).
- **`normalizer.ts`** — `normalizeRow()` maps a raw row → `NormalizedTransaction` using the
  profile's column names. Shared helpers: `parseAmount()` (handles both `1.234,56` comma-decimal
  and `1,234.56` dot-decimal), `parseDateField()`, `resolveDateFormat()` (the profile's
  `dateFormat` is a hint; the real format is detected from the file), `classifyStatus()`.
- **`detector.ts`** — the adaptive fallback: charset / delimiter / skip-rows / semantic-column /
  date-format detection for files with no matching profile.
- **`index.ts`** — profile registry, fingerprint auto-detection, file-type routing, and the
  `POST_NORMALIZE` per-profile escape hatch.

## Adding a profile — checklist

1. Add `profiles/<id>.ts` exporting the `BankParserProfile` + a `*_HEADER_FINGERPRINT`.
2. Register it in the `PROFILES` map in `index.ts`.
3. Wire fingerprint auto-detection: `detectProfile` (CSV header line) or `detectXLSXProfile`
   (the header row index). Not strictly required — accounts store the `bankProfileId` and pass
   it as `profileIdHint` — but it lets uploads to the wrong/new account still be recognised.
4. If a column needs handling the generic mapping can't express, add a `POST_NORMALIZE[<id>]`
   hook (runs after `normalizeRow`, before `preCategorize`). If the bank always uses one number
   locale and drops decimals on round amounts (`10.000`), set `decimalSeparator` on the profile
   instead of relying on `parseAmount`'s per-value auto-detection. If the export has a unique id
   per row, set `externalIdColumn`: dedup then matches on it first. If a header collides with the
   category/notes/city/id synonyms but means something else, list it in `ignoredColumns`.
5. A profile is surfaced in the account-creation dropdowns and accepted by the API
   automatically via `getAllProfiles()` — no UI change needed beyond an optional `BankLogo`
   colour.
6. Drop a reference export in `tests/data/` and add the profile's hypotheses below.

Everything else (dedup, balance, enrichment, AI tagging) is profile-agnostic.

## Parser hypotheses

Each profile encodes assumptions about one bank's export. Documented here so a future export
that drifts from them is easy to diagnose. Verify against a fresh reference file before trusting.

### `revolut_eu` — Revolut (CSV)

- **Format:** UTF-8 CSV, `,`-delimited, header on line 0 (`skipRows: 0`).
  Auto-detected by `REVOLUT_EU_HEADER_FINGERPRINT` (exact or subset match).
- **Dates:** `Started Date` (`yyyy-MM-dd HH:mm:ss`), with `Completed Date` as the value date.
- **Amounts:** single signed `Amount` column + a separate `Fee` column, folded into the net
  amount by the generic `feeColumn` handling. Multi-currency: `Currency` + original-amount
  columns are populated.
- **Status/type:** has both `State` (COMPLETED/PENDING/REVERTED…) and `Type` (TRANSFER,
  EXCHANGE, …) → drives transfer/FX candidate flags.
- **Fragile if:** Revolut renames columns, or a re-saved export localises the date format
  (mitigated by `resolveDateFormat`).

### `bankinter_es` — Bankinter (XLSX)

- **Format:** modern `.xlsx`; 8 metadata/blank rows then the header at **row index 8**
  (`skipRows: 8`). Auto-detected by matching `BANKINTER_ES_HEADER_FINGERPRINT` at that row.
- **Dates:** `Fecha contable` (booking, `dd/MM/yyyy`) + `Fecha valor` (value).
- **Amounts:** single signed `Importe`; running `Saldo`; `Divisa` currency column. No fees
  column (baked into amount), no status/type column (all rows posted).
- **Fragile if:** Bankinter changes the number of leading metadata rows (shifts the header
  index) or the column labels.

### `caixabank_es` — CaixaBank (legacy `.xls`)

- **Format:** **legacy binary `.xls`** (OLE2/BIFF), _not_ modern `.xlsx`. SheetJS reads it
  through the same path, so `fileType: 'xlsx'`; the only special-casing is routing `.xls` /
  `application/vnd.ms-excel` to the spreadsheet path in `uploadAndParse`. Row 0 = title with
  IBAN, row 1 = "Importes expresados en euros", header at **row index 2** (`skipRows: 2`).
  Auto-detected by `CAIXABANK_ES_HEADER_FINGERPRINT` at that row.
- **Dates:** `Fecha` (booking, `dd/MM/yyyy`) + `Fecha valor` (value). Read as SheetJS formatted
  strings (`raw: false`), so the DD/MM/YYYY display is what `parseDateField` sees.
- **Amounts:** single signed `Importe`, **US-formatted** (`-1,056.32` — comma thousands, dot
  decimal); `parseAmount`'s dot-decimal branch strips the commas. Running `Saldo`. All EUR
  (no currency column), no fee/status/type column.
- **Description vs notes:** `Movimiento` is truncated to ~17 chars → used verbatim as the
  description. The richer `Más datos` context (counterparty, concept) is folded into `notes`
  by the `caixabank_es` `POST_NORMALIZE` hook, which drops the `Fecha de operación: DD-MM-YYYY`
  noise present in ~70% of rows. That card-operation date has no slot in the model and is
  discarded.
- **Fragile if:** CaixaBank changes the two leading metadata rows, switches the amount format
  to Spanish comma-decimal (would still parse — `parseAmount` detects both), or exports as
  real `.xlsx` (still fine — same SheetJS path).
- **Known limitation:** transfers ("TRANSFER INMEDIATA", "TRANSF. A SU FAVOR", …) live in the
  description with no type column, so they aren't auto-flagged as transfer candidates; the
  amount/date-based transfer-detector still pairs them.

### `myinvestor_es` — MyInvestor (CSV)

- **Format:** UTF-8 CSV, **`;`-delimited**, CRLF, header on line 0 (`skipRows: 0`).
  Auto-detected by `MYINVESTOR_ES_HEADER_FINGERPRINT` (exact or subset match after splitting on
  `;`; a leading BOM is stripped first).
- **Dates:** `Fecha de operación` (booking, `dd/MM/yyyy`) + `Fecha de valor` (value — sometimes
  _earlier_ than the operation date, e.g. interest and dividends).
- **Amounts:** single signed `Importe` in **Spanish format**, with decimals only when needed
  (`-1840,73`, `840,7`, `1000`) and a dot thousands separator on round amounts (`10.000`). Per-value
  auto-detection would read `10.000` as 10, so the profile pins `decimalSeparator: ','`. `Divisa`
  currency column. No fee/status/type column.
- **No balance:** there is no running-balance column, so the preview has no closing balance; the
  user types the current cash balance on upload to anchor the ledger.
- **Placeholder row:** the oldest line is the account opening (`;;0;EUR` — empty concept, amount
  0). The strict parsers drop empty-description zero-amount rows silently (not counted as skipped).
- **Transfers:** `Transferencia desde MyInvestor` is flagged by `preCategorize`; incoming
  `A INVERTIR …` concepts are free text written by the sender and aren't flagged — the
  amount/date transfer-detector pairs them.
- **Fragile if:** MyInvestor switches to `,` as delimiter, renames columns, or starts exporting
  US-format amounts (the pinned separator would then misread them).

### `traderepublic` — Trade Republic (CSV)

- **Format:** UTF-8 CSV, `,`-delimited, **every field quoted**, header on line 0, oldest first.
  Auto-detected by `TRADEREPUBLIC_HEADER_FINGERPRINT` (`detectProfile` strips the quotes).
- **Dates:** `date` is the local booking day. `datetime` is UTC and can fall on the day before
  (`2026-11-30T23:05Z` = 1 Dec), so only its time of day is used, converted to Europe/Madrid.
- **Amounts:** dot decimals. `amount` is **gross**; `fee` and `tax` are separate signed columns, so
  net = `amount + fee + tax`. A positive `tax` is read as a refund (not seen yet).
- **No balance:** the user types the current cash balance on upload, as with MyInvestor.
- **Ids:** `transaction_id` is unique per row and becomes `external_id`.
- **`category`** holds `CASH` / `TRADING`, the bank's own split. It's in `ignoredColumns`, or it
  would create two junk categories.
- **Securities:** `BUY`, `SELL` and `DIVIDEND` rows fill `transaction_securities`. `price` is the
  execution price, never a market value. `shares` is negative on sells (stored positive) and, on
  dividends, is the quantity **held**: never add it to a position. Any other type with an ISIN is
  stored as `other`.
- **Transfers:** every `TRANSFER_*` type is a transfer candidate. Only incoming ones have been seen;
  outgoing is assumed to follow the same naming. The other party's name is kept, and only the
  **last 4 digits** of their IBAN, which the transfer matcher compares with the account's.
- **Descriptions** are rewritten (`Buy trade · Acme`, `Transfer from … (··1234)`), because the
  originals carry UUIDs and full IBANs.
- **Not imported:** `payment_reference` and `mcc_code` (empty in the reference file), `fx_rate`
  (derivable from the original amount).
- **Fragile if:** the export language changes the column names or type codes.

### `pluxee_es` — Pluxee restaurant card (XLSX)

- **Not a bank:** the "Tarjeta Restaurante" meal card. Its export has a running balance, so it
  imports like a bank account (no IBAN).
- **Format:** modern `.xlsx`, one sheet. A card-holder block (card number, name, DNI) and a balance
  summary sit above the header on Excel row 15. The sheet's used range starts at **A2**, so the
  header is absolute row index 14 (`skipRows: 14`) but index 13 when counted from the used range.
  `detectXLSXProfile` reads with `range: 0` so its indexes are absolute, like `skipRows`.
  Auto-detected by `PLUXEE_ES_HEADER_FINGERPRINT` at that row.
- **Dates:** `F. Movimiento` (the purchase day, `dd/MM/yyyy`) + `Fecha Cargo` (charged, usually the
  next day) as the value date. Stored as Excel serials; read through their display format.
- **Amounts:** split columns. `Debito` is exported **negative** and, read as text, in accounting
  style (`(19.50)`): `parseAmount` reads parentheses as negative and `normalizeRow` ignores the sign
  of a debit column. `Credito` holds the monthly `CARGA` top-up. `Movimiento` has always been 0; the
  `pluxee_es` `POST_NORMALIZE` hook adds it as exported, so `Saldo Inicial + Debito + Credito +
Movimiento = Saldo Final` keeps holding. EUR only, no fee/status column.
- **Balance:** `Saldo Final` is the balance after the row. `Saldo Inicial` repeats the previous row's.
- **Type:** `Tipo` = `CONSUMO` (purchase), `CARGA` (top-up), `SALDO` (summary). A `CARGA` is paid by the
  employer: income, not a transfer (no counterpart account).
- **SALDO rows:** the first and last rows are opening/closing summaries with no merchant and 0
  amounts, dropped silently as placeholders. The closing one is self-inconsistent in the reference
  file (19.16 → 124.86, matching the summary block's "Saldo Final"), so neither it nor the summary
  block is trusted; the row chain is.
- **Fragile if:** Pluxee adds or removes a line above the header (shifts row 15), renames columns,
  or starts using `Movimiento` with a meaning that isn't "signed adjustment".

## API sources (bank sync)

A bank can also be read through Enable Banking (`src/lib/server/bank-sync/`). The API is a second
source of `NormalizedTransaction`s, next to the file parsers: `normalize.ts` converts each API row,
then the rows go through the same `preCategorize` and the same import core
(`src/lib/server/import/ingest.ts`) as an upload. Per-bank behaviour lives in `bank-sync/hints.ts`
(the API's `POST_NORMALIZE`), and only profiles listed in `BANK_SYNC_PROFILES`
(`$lib/constants/bank-sync.ts`) offer Connect.

> ⚠️ **Unverified until real responses are recorded.** Everything below comes from Enable
> Banking's documented schema; no Bankinter or CaixaBank response has been seen yet. Record them as
> `tests/data/enablebanking_<bank>_*.json` and adjust the hints and this section.

### Field mapping

| `NormalizedTransaction` | Enable Banking | How it differs from the export |
|---|---|---|
| `accountingDate` | `booking_date`, else `transaction_date`, else `value_date` (UTC midnight) | Date only (Revolut and Trade Republic exports carry a time) |
| `valueDate` | `value_date` | Same |
| `amount` | `abs(transaction_amount.amount)`, negative when `credit_debit_indicator = DBIT` | Net only: `fee` = 0, no `tax` |
| `amountOriginal` / `currencyOriginal` | `exchange_rate.instructed_amount` when in another currency | No type column, so no FX candidate flag yet (#30) |
| `description` | per bank (hints), from `remittance_information` | **Never the export's wording**, see dedup below |
| `notes` | remaining remittance lines (hints) + the user's `note` | |
| `runningBalance` | `balance_after_transaction` (posted rows only) | Often absent: the ledger is anchored with `GET /balances` instead (booked types first: CLBD, ITBD…) |
| `status` | `BOOK` → posted · `PDNG`/`HOLD`/`SCHD` → pending · `CNCL`/`RJCT` dropped; 0 € rows dropped (card checks, which exports leave out; the preview lists them with `skipReason`) | The Bankinter and CaixaBank exports only have posted rows |
| `rawType` | `bank_transaction_code` code-sub_code-description | ISO credit-transfer codes (`ICDT`/`RCDT`) flag transfer candidates; income wording still wins |
| `counterpartyName` | `creditor.name` on a debit, `debtor.name` on a credit | New for most banks |
| `counterpartyIbanLast4` | the other side's `*_account.iban`, last 4 digits only | New for most banks: the strongest transfer evidence |
| `providerRef` | `entry_reference` | Separate from `externalId` on purpose (dedup) |
| — | `merchant_category_code` | Not used yet (a future AI tagging hint) |
| `security` | — | Not available: Trade Republic stays a file import |

### Dedup between a file and the API

The API never words a row like the export, so a synced row must still find its file twin
(`classifyBatch`, `server/dedup.ts`):

- **Phase 0c:** same `providerRef` → the same row (and pending → posted updates its status).
- Phases 1–3 as for files. A same-day + amount match between the two sources keeps the file's
  description.
- **Phase 4 (synced rows only):** same amount, booking or value day within
  `CROSS_SOURCE_DAY_TOLERANCE` (2 days) of a stored row without a `providerRef`, description
  ignored. One candidate → the same row; several → `review`.
- On any match with a file row, the import stores the `providerRef` and fills in the counterparty
  and value date the file lacked (`applyProviderRef`), never user fields.

### Account objects (verified on Bankinter, 2026-12-28)

`name` is the **account holder's** name, not the account's. Bankinter fills `product`
("CUENTA NÓMINA", "Cuenta Inteligente Promoción"), `cash_account_type` (`CACC`), `currency`,
`account_id.iban` and `account_servicer.bic_fi`; `details`, `usage` and the servicer's name are
null. Clair titles an account by `product`, then `details`, then its type
(`bankAccountTitle()` in `$lib/bank-sync.ts`), and reads each account's balance at the callback
so the picker can show it.

### History depth

Enable Banking: "Most ASPSPs provide access to at least one year of transactions", but many limit
it to the last 90 days once about an hour has passed since the bank login. Clair asks for everything
(`strategy=longest`, no `date_from`) on the first sync and on "Fetch older history", within that
hour. Bankinter's real depth is recorded per account in `bank_account_links.history_from` after a
history run.

### `bankinter_es` (API hypotheses)

- **Verified 2026-12-28:** every remittance line starts with `/TXT/D|` (debit) or `/TXT/H|`
  (credit), a Redsys marker the export doesn't have. `remittanceLines()` strips it: with it, two
  same-day, same-amount transfers couldn't be told apart from their file rows and went to review.
- Description = the first remittance line (expected to match the export's `Descripción`, e.g.
  `TRANSF NOMIN /…`); further lines go to notes. Check that payslips still match
  `INCOME_DESCRIPTION_PATTERN` once real rows are seen.
- Login: no app switch, even with Bankinter Móvil installed.

### `revolut_eu` (API hypotheses)

- Enable Banking lists Revolut under ES (and LT), personal accounts, 180-day consent (checked
  2026-12-28). Each currency pocket is its own bank account, **all with the same IBAN**: the
  picker suggests by currency first (`suggestPick`), and the stable `identification_hash` includes
  the currency, so a reconnect maps every pocket back.
- Date = `transaction_date` first (`dateField: 'transaction'`): the export dates a row by
  "Fecha de inicio", when it started, not when it was booked.
- **History window: minutes, not an hour** (seen 2026-12-29): a SEK pocket's 9-month-old rows
  came back 2 and 3 minutes after the login, nothing older than 90 days 9 minutes after it
  (`historyWindowMin: 5`). A pocket with no movements in 90 days then comes back empty.
- **Older than 90 days → use the CSV export.** The API can go further back only in those first
  minutes, and how far is unknown (the EUR pocket only came back to 90 days). Ongoing syncs need
  no more: each reads from the last one, as long as the account is synced at least every 90
  days. A longer gap is filled from the CSV (dedup matches the overlap).
- **Verified on the EUR pocket** (2026-12-29): 81 of 99 rows matched their CSV twins; the rest
  were new. Revolut's API sends 0 € card checks the export leaves out (now skipped).
- Exchanges: the API has no type column, so the export profile's
  `fxCandidateDescriptionPattern` ("Conversión a…", "Exchanged to…") sets `isFxCandidate`.
- Unknown until recorded: whether `transaction_amount` is net of the fee (the export folds the
  `Comisión` into the amount), how the merchant appears (remittance or `creditor.name`), and how
  card payments and top-ups word their remittance. Use the Preview before the first sync.

### `caixabank_es` (API hypotheses)

- Description = the first remittance line, **whole**: the export truncates `Movimiento` to ~17
  characters. Further lines go to notes through `caixabankContext()`, the same "Fecha de
  operación" noise filter as the file hook.
- Login: switches to the CaixaBankNow app.
