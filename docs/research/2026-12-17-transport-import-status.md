# Import status of released requests on the target ECC — where SAP records it

**Date:** 2026-12-17 · **Context:** Nova DM plan P16 (PO decision: a CR is carried to S/4 after
release, after import into ECC QAS, or after import into ECC PRD; default «after PRD») ·
**Status:** option C chosen by the PO (2026-12-17), built as `SAPTransport action=import_status` —
[ADR-0017](../adr/0017-import-status-from-tp-import-logs.md). Not live-tested (FEAT-110).

## Question

Can ARC-1 tell, **read-only and without ABAP, RFC or function modules** (only the fixed TABLE_QUERY
route that `SAPTransport released_list source=tables` already uses), whether and when a released
request was imported into a given ECC system, and with which return code?

## Sources

- SAP Help, ABAP platform 2025 FPS02: *Log File ALOG* (loio e70db6a9f9d211d184870000e8a57770) and
  *Return Codes in the Transport Log* (loio 5738e26c4eb711d182bf0000e829fbfe).
- SAP Learning, *Technical Implementation and Operation II — Monitoring Tools*: «The import history
  is collected from the log file ALOG and is kept in the tables TPALOG and TPALOGHDR (SAP Note
  375230 – TMS: incomplete import history)»; «tp stores status information in the database before
  and after each import step» (import monitor).
- DDIC of TPALOG / TPSTAT as published by public table catalogues (sapdatasheet, se80, leanx) —
  to be confirmed on the customer ECC with SE11.
- SAP KBAs 3446257 (TRSTEP in TPALOG/ALOG) and 2578926 (TPSTAT) — titles only, login required.
- SAP Community threads (2008–2015) on TPALOG/TPALOGHDR behaviour — practitioner evidence, not
  SAP documentation.

## Findings

### TPALOG — «DB Buffer for ALOG File» (package STTO, BC-CTS)

Transparent table, **delivery class L** (temporary data, delivered empty).

| Field | Type | Meaning |
|---|---|---|
| TRTIME (key) | NUMC 14 | step time stamp `YYYYMMDDHHMMSS` (ALOG column 5) |
| TRKORR (key) | CHAR 20 | request |
| TARSYSTEM (key) | CHAR 10 | system where the step ran (`SID`, or `SID.CLI` / `SID:CLI` under extended transport control) |
| TRCLI (key) | CHAR 3 | client |
| TRSTEP (key) | CHAR 1 | tp step (domain TRTPSTEP): e.g. `H` DDIC import, `A` activation, `I` main import, `G` generation, `R` XPRAs, `V` version management, `E` main export, `P` test import |
| RETCODE | CHAR 4 | step return code |
| ALLCLI, PROJECT, TRUSER, ADMIN, HOST, TPSTAT_KEY, LINESEQUENCE | | flags, project, request owner, importing user, host, link to TPSTAT |

Return codes (SAP Help): `0000` no errors; `0004` warnings, all objects transported; `0006` severe
tool warnings, action performed; `0008` some objects not transported; `0012`+ critical error;
`0152` nothing to do; `5000+x` import started but not complete (central CTS). An import counts as
successful when the main-import step exists with RC ≤ 4 (≤ 6 with a warning); 8 and above is failed.

**Reliability problem.** TPALOG is **not written by tp**. It is a cache of the ALOG files that TMS
fills (through `TRINT_FI_FILL_ALOG_CACHE`) when a user opens or refreshes the import history in
STMS; TPALOGHDR records the time window already cached. Consequences:

1. An import done after the last STMS refresh is **absent** from TPALOG — «not found» does not
   mean «not imported».
2. After a system copy, TPALOG holds the source system's history (filter by TARSYSTEM).
3. Basis may delete/truncate TPALOG/TPALOGHDR to rebuild the history (Note 375230 / 808070).

Reading TPALOG through data preview never triggers the refresh.

### TPSTAT — «Status of tp calls» (import monitor)

Also delivery class L. Written by tp itself before and after each import step (SAP Learning), so it
is fresher than TPALOG. Fields: COMMAND, TRKORR, TARCLI, TIMESTAMP (keys), STATUS, STEP, RETCODE,
MODDATE, MODTIME, MESSAGE, LOGNAME, TARSYSTEM (on newer releases). Limits: rows are per tp call; for
an «import all» run TRKORR may be the queue and STEP/RC empty (practitioner report); entries can be
deleted from the import monitor; STATUS values are not publicly documented. Needs live checking.

### Other places (not sufficient alone)

- E070/E071 on the target: the imported request header is usually present after import, but carries
  no import time or return code.
- ALOG/SLOG files and the cofile: authoritative, but on the transport directory — reachable only via
  ABAP/RFC (`TMS_*` / `TRINT_*` function modules), which this task excludes (ADR-0009: extension).

## Options and decision

| Option | Summary | Outcome |
|---|---|---|
| A | TPALOG + TPALOGHDR only; three-state answer | Folded into C |
| B | TPSTAT only | Rejected: per tp call, semantics undocumented |
| **C** | TPALOG + TPALOGHDR + TPSTAT, filtered by target, conservative rule | **Chosen** (ADR-0017) |
| D | ABAP/RFC extension reading ALOG through TMS function modules | Rejected: outside the no-ABAP constraint (ADR-0009) |
| E | Basis schedules the STMS import-history refresh | Recommended prerequisite (Nova retrofit guide) |

Design points added while building C: TPSTAT has no system column on every release, so it decides only
when `ARC1_IDE_SYSTEM_ID` confirms the connected system is the target; RC 152 is ignored; the
accelerated main-import step `i` is shown but not counted (to confirm live); an SAP refusal of one
table degrades with `complete: false`. The `nova-retrofit` `alreadyImported` check reads TPALOG too
and inherits the same caveat.
