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
- **Adding a fixture:** drop it in `tests/data/`, add a row below (structure + purpose + users),
  and reference it with `fixturePath()`.

## Revolut (`revolut_eu`)

All Spanish-locale Revolut exports share this base header:
`Tipo | Producto | Fecha de inicio | Fecha de finalización | Descripción | Importe | Comisión | Divisa | State | Saldo`.
Dates come in two formats depending on where the export was made: `dd/MM/yyyy HH:mm[:ss]` or
`yyyy-MM-dd HH:mm:ss`.

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `revolut_eur_20260810.csv` | EUR export, 134 rows, Jul 2025 → Aug 2026. UTF-8 **with BOM**, `dd/MM/yyyy HH:mm` (no seconds). Extra columns `Categoría \| Info \| Ciudad`, partly filled (bank categories in mixed case). Every `Tipo` value (Depósito, Comisión, Pago con tarjeta, Transferencia, Cajero automático, Cambio, Recargas, Transferir), states COMPLETADO / REVERTED / PENDIENTE, rows with fees. | `reimport_roundtrip` (cross-date-format re-import), seed (`Rev`) |
| `revolut_from_phone.csv` | EUR export from the **mobile app**, 68 rows, Aug → Sep 2026. **Double-encoded UTF-8** (`ó` → `Ã³`, including in headers). `yyyy-MM-dd H:mm:ss`. | `npm test` (`verify-import-safety`: mojibake repair), seed (`Rev`) |
| `revolut_same_minute.csv` | Hand-made, 4 rows on one day: three identical card payments in the **same minute**, told apart only by seconds (`dd/MM/yyyy HH:mm:ss`). Has empty `Categoría \| Info \| Ciudad` columns. | `reimport_roundtrip` (part 2: same-minute dedup), seed (`Rev`) |
| `revolut_1.csv` | EUR export, 25 rows, Dec 2025 → Mar 2026, ISO dates. Includes PENDIENTE rows. The "first upload" for dedup. | `dedup_detector` (run + db-test) |
| `revolut_2.csv` | EUR export, 26 rows, 25 → 30 Mar 2026, ISO dates. The "second upload": overlaps `revolut_1.csv`, with rows that went from pending to completed. Includes a `Cambio` EUR → SEK leg and `Recargas` top-ups from Bankinter. | `dedup_detector` (run + db-test), `transfer_counterpart`, `multiple_currencies` (EUR side of the SEK conversion), seed (`Rev`) |
| `revolut_balance.csv` | EUR export, 21 rows, Dec 2025 → Mar 2026, ISO dates. Used to derive opening, closing and period balances from the running `Saldo` column alone. | `opening_balance` |
| `revolut_SEK.csv` | **SEK** export, 25 rows, Mar → Apr 2026. Three extra columns `Conversion \| EUR \| Saldo EUR`, which the parser ignores. The `Cambio` row is the SEK side of the conversion in `revolut_2.csv`. | `multiple_currencies`, seed (`Revolut (SEK)`) |
| `revolut_SEK.numbers` | Apple Numbers workbook: the working copy behind `revolut_SEK.csv` (likely where the extra EUR columns came from). **Not read by any script.** | — |
| `revolut_VND.csv` | **VND** export, 31 rows, Aug → Sep 2025, ISO dates. Includes DEVUELTO (refunded) rows. A clean file with no encoding problems. | `npm test` (`verify-import-safety`: clean files pass through untouched), seed (`Revolut (VND)`) |
| `revolut-fake-fees-and-returned.csv` | **Synthetic** **JPY** file, 8 rows. Covers fees (`Comisión` ≠ 0) and every state (COMPLETADO / PENDIENTE / DEVUELTO). Summing posted rows reconciles to the final `Saldo`. | `fees`, seed (`Revolut (JPY)`) |
| `revolut_wrong_dateformat.csv` | EUR subset, 8 rows, `dd/MM/yyyy HH:mm:ss`. The date format is the case under test for the adaptive detector. | `detector` |
| `revolut-with-categories.csv` | EUR export, 102 rows, Jul 2025 → Apr 2026, with `Categoría \| Info` filled on about a third of rows (lowercase English bank categories). | **Unused**: candidate for a category-mapping test or seed |

## Bankinter (`bankinter_es`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `bankinter_Q1-2026.xlsx` | XLSX export, 55 rows, Jan → Apr 2026. 8 metadata rows above the header (header on Excel row 9): `Fecha contable \| Fecha valor \| Descripción \| Importe \| Saldo \| Divisa`. Contains the counterparts of the Revolut `Recargas` in `revolut_2.csv`, plus payroll and transfers out. | `bankinter_parser` (parse + balance reconciliation), `transfer_counterpart`, seed (`Bankinter`) |

## CaixaBank (`caixabank_es`)

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `Caixabank_eur.xls` | **Legacy binary `.xls`** (OLE2/BIFF), 802 rows, Sep 2024 → Sep 2026, newest first. 2 rows above the header: `Fecha \| Fecha valor \| Movimiento \| Más datos \| Importe \| Saldo`. US-formatted signed amounts (`-1,056.32`). | seed (`Caixa`); no dedicated parser test yet |

## Generic / adaptive detector

| File | Structure & notable content | Used by |
| --- | --- | --- |
| `semicolon_bank.csv` | **Synthetic** fictitious bank ("Banco Ejemplo"), 8 lines: 2 preamble lines, then `;`-delimited `Fecha;Descripcion;Importe;Saldo`, `dd/MM/yyyy`. Tests delimiter detection and skipping the preamble. | `detector` |

## Outside this folder

`tests/backup/data/` is not part of this layout yet. It holds `revolut-old-data.csv` (read by the
seed for the `Rev` account) and two spreadsheet working copies (`_revolut_with_cats.xlsx`,
`_revolut_2_with_cats.numbers`).
