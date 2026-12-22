# Test data glossary

What every file in `tests/data/` holds and which tests use it. This file is committed; the data
itself is **not**: `tests/**/data/` is gitignored because most fixtures are real bank exports
with personal information (counterparty names, IBAN fragments, balances).

## Rules

- **One flat folder, one copy per file.** All test input lives in `tests/data/`. A file used by
  several tests is still stored once. Scripts never read from their own folder.
- **Always resolve through the helper.** Harnesses use `fixturePath('<name>')` from
  `tests/fixtures.ts`. If the file is missing it exits and points here, instead of failing with a
  bare `ENOENT`. Scripts under `scripts/` that run from the repo root use `tests/data/<name>`.
- **Moving to another machine:** copy the whole `tests/data/` folder, nothing else. This glossary
  says what should be in it.
- **Naming:** `<bank>_<currency>_<what-it-exercises>.<ext>`, all lowercase, kebab-case inside each
  part (e.g. `revolut_eur_dedup-first.csv`). `generic_` is used for files that don't belong to a real
  bank, and `fake` in the last part marks synthetic data.
- **Adding a fixture:** drop it in `tests/data/`, add a row below (structure + purpose + users),
  and reference it with `fixturePath()`.
- **Running the tests:** `npm run test:all` rebuilds the test DB and runs every harness
  (`--no-reset` to skip the rebuild, `--filter=<text>` to run a subset). A harness is found
  automatically if it lives at `tests/<name>/run.ts` or `db-test.ts`, and it fails by exiting non-zero.

## Revolut (`revolut_eu`)

All Spanish-locale Revolut exports share this base header:
`Tipo | Producto | Fecha de inicio | Fecha de finalización | Descripción | Importe | Comisión | Divisa | State | Saldo`.
Dates come in two formats depending on where the export was made: `dd/MM/yyyy HH:mm[:ss]` or
`yyyy-MM-dd HH:mm:ss`.

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `revolut_eur_full-history.csv` | EUR export, 134 rows, Jul 2025 → Aug 2026. UTF-8 **with BOM**, `dd/MM/yyyy HH:mm` (no seconds). Extra columns `Categoría \| Info \| Ciudad`, partly filled (bank categories in mixed case). Every `Tipo` value (Depósito, Comisión, Pago con tarjeta, Transferencia, Cajero automático, Cambio, Recargas, Transferir), states COMPLETADO / REVERTED / PENDIENTE, rows with fees. | `reimport_roundtrip` (cross-date-format re-import), seed (`Rev`) |
| `revolut_eur_mobile-mojibake.csv` | EUR export from the **mobile app**, 68 rows, Aug → Sep 2026. **Double-encoded UTF-8** (`ó` → `Ã³`, including in headers). `yyyy-MM-dd H:mm:ss`. | `npm test` (`verify-import-safety`: mojibake repair), seed (`Rev`) |
| `revolut_eur_same-minute.csv` | Hand-made, 4 rows on one day: three identical card payments in the **same minute**, told apart only by seconds (`dd/MM/yyyy HH:mm:ss`). Has empty `Categoría \| Info \| Ciudad` columns. | `reimport_roundtrip` (part 2: same-minute dedup), seed (`Rev`) |
| `revolut_eur_dedup-first.csv` | EUR export, 25 rows, Dec 2025 → Mar 2026, ISO dates. Includes PENDIENTE rows. The "first upload" for dedup. | `dedup_detector` (run + db-test) |
| `revolut_eur_dedup-second.csv` | EUR export, 26 rows, 25 → 30 Mar 2026, ISO dates. The "second upload": overlaps `revolut_eur_dedup-first.csv`, with rows that went from pending to completed. Includes a `Cambio` EUR → SEK leg and `Recargas` top-ups from Bankinter. | `dedup_detector` (run + db-test), `transfer_counterpart`, `multiple_currencies` (EUR side of the SEK conversion), seed (`Rev`) |
| `revolut_eur_opening-balance.csv` | EUR export, 21 rows, Dec 2025 → Mar 2026, ISO dates. Used to derive opening, closing and period balances from the running `Saldo` column alone. | `opening_balance` |
| `revolut_sek_conversion.csv` | **SEK** export, 25 rows, Mar → Apr 2026. Three extra columns `Conversion \| EUR \| Saldo EUR`, which the parser ignores. The `Cambio` row is the SEK side of the conversion in `revolut_eur_dedup-second.csv`. | `multiple_currencies`, seed (`Revolut (SEK)`) |
| `revolut_sek_conversion.numbers` | Apple Numbers workbook: the working copy behind `revolut_sek_conversion.csv` (likely where the extra EUR columns came from). **Not read by any script.** | — |
| `revolut_vnd_clean.csv` | **VND** export, 31 rows, Aug → Sep 2025, ISO dates. Includes DEVUELTO (refunded) rows. A clean file with no encoding problems. | `npm test` (`verify-import-safety`: clean files pass through untouched), seed (`Revolut (VND)`) |
| `revolut_jpy_fake-fees-and-states.csv` | **Synthetic** **JPY** file, 8 rows. Covers fees (`Comisión` ≠ 0) and every state (COMPLETADO / PENDIENTE / DEVUELTO). Summing posted rows reconciles to the final `Saldo`. | `fees`, seed (`Revolut (JPY)`) |
| `revolut_eur_wrong-dateformat.csv` | EUR subset, 8 rows, `dd/MM/yyyy HH:mm:ss`. The date format is the case under test for the adaptive detector. | `detector` |
| `revolut_eur_bank-categories.csv` | EUR export, 102 rows, Jul 2025 → Apr 2026, with `Categoría \| Info` filled on about a third of rows (lowercase English bank categories). | **Unused**: candidate for a category-mapping test or seed |

## Bankinter (`bankinter_es`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `bankinter_eur_q1-2026.xlsx` | XLSX export, 55 rows, Jan → Apr 2026. 8 metadata rows above the header (header on Excel row 9): `Fecha contable \| Fecha valor \| Descripción \| Importe \| Saldo \| Divisa`. Contains the counterparts of the Revolut `Recargas` in `revolut_eur_dedup-second.csv`, plus payroll and transfers out. | `bankinter_parser` (parse + balance reconciliation), `transfer_counterpart`, seed (`Bankinter`) |

## CaixaBank (`caixabank_es`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `caixabank_eur_full-history.xls` | **Legacy binary `.xls`** (OLE2/BIFF), 802 rows, Sep 2024 → Sep 2026, newest first. 2 rows above the header: `Fecha \| Fecha valor \| Movimiento \| Más datos \| Importe \| Saldo`. US-formatted signed amounts (`-1,056.32`). | `caixabank_parser` (auto-detection, row-by-row `Saldo` chain, US thousands format, `Más datos` → notes), seed (`Caixa`) |

## MyInvestor (`myinvestor_es`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `myinvestor_eur_full-history.csv` | CSV export of the investment cash account, 88 data lines, Apr 2025 → Dec 2026, newest first. UTF-8 (no BOM), CRLF, `;`-delimited: `Fecha de operación \| Fecha de valor \| Concepto \| Importe \| Divisa`, `dd/MM/yyyy`. **No balance column.** Spanish signed amounts (`-1840,73`), including a dot-thousands amount with no decimals (`10.000` = 10000). Last line is an account-opening placeholder (empty concept, amount `0`), dropped silently. Has a pair of identical same-day twins (31/03/2026), `ANUL.` dividend reversals, interest (`PERIODO …`), securities buys/sells, and incoming transfers from Bankinter/Revolut. Amounts sum to the closing cash, 0.02. | `myinvestor_parser` (auto-detection, Spanish number format, placeholder row, twins), seed (`MyInvestor`) |

## Trade Republic (`traderepublic`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `traderepublic_eur_full-history.csv` | CSV export of the cash and securities account, 23 rows, Sep → Dec 2026, oldest first. UTF-8, every field quoted, dot decimals, 23 columns (`datetime`, `date`, `type`, `symbol`, `shares`, `price`, `amount`, `fee`, `tax`, `transaction_id`, `counterparty_iban`…). **No balance column.** 9 BUY, 2 SELL, 3 DIVIDEND (paid in USD), 2 INTEREST_PAYMENT, 1 REFERRAL, 6 incoming transfers, two of them 1000 on the same day from different IBANs. One row's UTC timestamp falls on the day before its booking date. Net amounts sum to 4542.44. **Contains full IBANs and the owner's name.** | `traderepublic_parser` (run + db-test), seed (`Trade Republic`) |

## Pluxee (`pluxee_es`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `pluxee_eur_2026-full-year.xlsx` | XLSX export of the Pluxee restaurant card, 209 rows, 1 Jan → 18 Dec 2026, oldest first. The sheet's used range starts at A2; a card-holder block and a balance summary sit above the header on Excel row 15: `F. Movimiento \| Fecha Cargo \| Comercio \| Tipo \| Saldo Inicial \| Debito \| Credito \| Movimiento \| Saldo Final`. Dates are Excel serials shown as `dd/MM/yyyy`. 196 `CONSUMO` (debits exported negative, read as `(19.50)`), 11 `CARGA` (+170 top-ups), 2 `SALDO` summary rows (the closing one is self-inconsistent: 19.16 → 124.86). `Movimiento` is always 0. 11 groups of identical same-day twins. Amounts sum to −93.83; balance 112.99 → 19.16. **Contains the card number, the holder's name and DNI.** | `pluxee_parser` (auto-detection, signs, SALDO rows dropped, balance chain, twins), seed (`Pluxee`) |

## Generic / adaptive detector

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `generic_eur_semicolon-preamble.csv` | **Synthetic** fictitious bank ("Banco Ejemplo"), 8 lines: 2 preamble lines, then `;`-delimited `Fecha;Descripcion;Importe;Saldo`, `dd/MM/yyyy`. Tests delimiter detection and skipping the preamble. | `detector` |

## Outside this folder

`tests/backup/data/` is not part of this layout yet. It holds `revolut-old-data.csv` (read by the
seed for the `Rev` account) and two spreadsheet working copies (`_revolut_with_cats.xlsx`,
`_revolut_2_with_cats.numbers`).
