# Spreadsheets

Select a cell and type. Start with `=` for a formula, or `'` to keep something as text. Press Enter or F2 to edit a cell, and Escape to cancel. Shift with the arrow keys or mouse selects a range. Copy and paste work with other spreadsheet programs.

References look like `B4` or `B2:B9`. A `$` keeps part of a reference fixed when you fill or copy, as in `$B$4`.

## Functions

| Purpose | Functions |
| --- | --- |
| Totals | `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `COUNTA`, `COUNTIF`, `SUMIF` |
| Logic | `IF`, `IFERROR`, `AND`, `OR`, `NOT` |
| Numbers | `ROUND`, `ABS`, `INT`, `MOD`, `SQRT` |
| Text | `LEN`, `UPPER`, `LOWER`, `TRIM`, `LEFT`, `RIGHT`, and `&` to join |
| Lookup | `FIND_VALUE(wanted, search range, result range, [if missing])`, exact match |
| Time | `HOURS_BETWEEN(start, end)`, `ADD_HOURS(start, hours)`, using times such as `2027-03-12T06:00Z` |
| Plan data | `PLAN("item id", "field")`; use the **Plan value** button to insert it |

`PLAN` shows `#N/A` to anyone who cannot see the item. Anything calculated from it does too.

## Errors

| Shown | Meaning |
| --- | --- |
| `#ERROR!` | The formula could not be understood |
| `#NAME?` | Unknown function or name |
| `#REF!` | A referenced cell was deleted or does not exist |
| `#VALUE!` | The wrong kind of value, such as text where a number is needed |
| `#DIV/0!` | Division by zero |
| `#N/A` | Not found, or not available to you |
| `#CYCLE!` | The formula depends on itself |
| `#LIMIT!` | Too much work for one sheet |

## Limits and export

A sheet can have 10,000 rows and 200 columns.

`.xlsx` export keeps formulas live when they use only widely supported functions. Formulas using `FIND_VALUE`, the time functions or `PLAN` are exported as values. In `.csv` files, text that another program might run as a formula gets a leading apostrophe.

## For contributors

The formula engine is original work. Do not add code, documentation text, icons or interface designs copied from other spreadsheet products, and check licenses before adding a library: several popular spreadsheet components are under GPL or commercial terms that do not fit this project.
