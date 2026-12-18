# Passaggio — ramo `feat/nova-transport-imports` (`SAPTransport import_status`, ADR-0017, FEAT-110)

Stato al 2026-12-17. Base: `main` `4556c90`. Nessun sistema SAP vero toccato: tutte le prove sono test
unitari con risposte SAP simulate, nessuna è una prova dal vivo.

## Cosa fa il ramo

- `SAPTransport(action="import_status")`: dice se e quando le richieste rilasciate sono state importate
  in un sistema (QAS/PRD), leggendo TPALOG/TPALOGHDR/TPSTAT attraverso TABLE_QUERY. Sola lettura;
  scope `data`, `SAP_ALLOW_TRANSPORT_HISTORY_READ` + `SAP_ALLOW_DATA_PREVIEW`; non ammessa sulle rotte
  multi-target. Contratto: [ADR-0017](../adr/0017-import-status-from-tp-import-logs.md).
- `released_list` riporta `origin` (prefisso del numero della richiesta).
- L'azione compare nello strumento solo quando può girare (interruttore + data preview accesi).

## Decisioni del PO del 2026-12-17 (registrate in ADR-0017)

1. Una lettura tagliata non decide mai: stato `incomplete`.
2. Destinazione `SID`: decide l'importazione principale più recente su tutti i mandanti (regola
   prudente). Chi conosce il mandante passa `SID.CLIENT`.
3. **Un solo profilo «full»**: `FULL` in `tests/unit/handlers/handler-test-config.ts` accende tutto,
   storico dei trasporti compreso. Il ramo non aveva aggiunto varianti parallele: aveva solo esteso
   `FULL` (commit `dd57bb2`). Nessuna variante in più; `tests/unit/handlers/full-profile.test.ts` lo
   impone.

## Pronto per la verifica avversariale

- **Commit da verificare:** `6c2ce83` (codice e test). Il commit successivo aggiunge solo
  l'aggiornamento di questo documento.
- **Quarta verifica (fork):** `docs/audit/2026-12-17-verifica-fork-4.md` sul ramo
  `verifica/fork-4-2026-12-17` (`f9c4125`), verificato a `8cbfdca`: ramo pronto per `main`, un SEGUITO
  (A-S2: togliendo il `+ 1` i test del ramo restavano verdi). Corretto in `6c2ce83`: la prova
  `tests/unit/handlers/transport-imports.verifica4.test.ts` (risposte simulate come SAP: filtro `IN` e
  `NOT LIKE`, al massimo `rowNumber` righe) entra nel ramo; con il `+ 1` tolto 6 test diventano rossi
  (R1–R6, provato), con il codice vero 9/9 verdi.
- **Terza verifica (fork):** `docs/audit/2026-12-17-verifica-fork-3.md` sul ramo
  `verifica/fork-3-2026-12-17` (`938a1df`), verificato a `3f3acda`: ramo pronto per `main`, un SEGUITO
  (A-S1), corretto in `e575e4d`: il controllo incrociato chiede 11 righe e solo più di 10 contano come
  risposta tagliata, quindi una risposta completa di esattamente 10 righe non toglie più
  un'attribuzione giusta. Prova `tests/unit/handlers/transport-imports.verifica3.test.ts` S1 (rossa
  prima, verde dopo); S1b nuova (11 righe = tagliata); K3–K6 verdi; W2 e K6 ora modellano la risposta
  tagliata con 11 righe, come la restituisce SAP con la nuova richiesta.
- **Seconda verifica:** `docs/audit/2026-12-17-verifica-transport-imports-2.md` sul ramo
  `verifica/transport-imports-2-2026-12-17`, verificato a `2d4f681`: 0 BLOCCANTI, 0 IMPORTANTI, tre
  SEGUITI nuovi (N1–N3), tutti corretti qui sotto.
- **Prima verifica:** `docs/audit/2026-12-17-verifica-transport-imports.md` sul ramo
  `verifica/transport-imports-2026-12-17` (`dd155ca`), verificato a `e09bdd2`.

### Punti della seconda verifica corretti

| Punto | Commit | Test (rosso prima, verde dopo) |
|---|---|---|
| N1 — guida Nova e skill senza `incomplete`, esempio `target="QAS"` | `36dcd2b` | `transport-imports.verifica2.test.ts` W1 |
| N2 — controllo incrociato TPSTAT tagliato a 10 righe decideva lo stesso | `b6a58db` (anche ADR-0017 punto 4) | `transport-imports.verifica2.test.ts` W2 |
| N3 — «solo gli errori SAP degradano» senza test in `readCacheEnd` e `readContradictingSids` | `f7b52d8` | `transport-imports.test.ts` «an ARC-1 error on the TPALOGHDR / cross-check read fails the call» (rossi con le mutazioni N5/N6, provato) e «an AdtApiError on the … read degrades» |

K1 e K2 (controlli) restano verdi. Le prove W1, W2, K1, K2 sono nel ramo
(`tests/unit/handlers/transport-imports.verifica2.test.ts`, copiate dal ramo di verifica).

### Punti della prima verifica corretti

| Punto | Commit | Test (rosso prima, verde dopo) |
|---|---|---|
| IMPORTANTE 1 — lettura TPALOG tagliata dava `imported` | `b593be6` | `transport-imports.verifica.test.ts` V2; `transport-imports.test.ts` «marks a request whose steps hit the row cap as incomplete», «filters TPALOG by the target system in SQL…» |
| IMPORTANTE 2 — `SID` con più mandanti: codice e testo diversi | `b593be6` (test), `1c23c0a` (ADR e `tools.md` corretti alla regola del codice, decisione PO) | `transport-imports.verifica.test.ts` V1 (riscritto sulla regola decisa) |
| SEGUITO 1 — lettura tagliata dava `failed` | `b593be6` | `transport-imports.verifica.test.ts` V3 |
| SEGUITO 2 — guardie senza test | `b593be6` (solo `AdtApiError` degrada; `overallReturnCode` ignora 152/5000+), `be28cee` (voce `ACTION_POLICY` = `data`/`Query`; divieto `SAPRead.TABLE_QUERY` nel gestore) | `transport-imports.test.ts` «only SAP-side refusals…», «overallReturnCode ignores 152 and 5000+…», «import_status defense-in-depth guards» (rossi con le mutazioni del rapporto, provato) |
| SEGUITO 4 — `origin` descritto come SID | `1c23c0a` | solo documentazione |
| SEGUITO 5 — testo incompleto (`in_progress` da TPALOG, RC 0005/0007); azione nell'enum quando non può girare | `1c23c0a` (testo), `dd57bb2` (enum) | `tools.test.ts`; fixture `*-readonly-*` di `tests/fixtures/tool-definitions/` |
| Decisione PO «un solo profilo full» | `be28cee` | `full-profile.test.ts` (rosso togliendo `allowTransportHistoryRead` da `FULL`, provato) |

### Punti aperti, e perché

- **SEGUITO 3 — TPSTAT `TARSYSTEM` non letto.** Scelta di progetto spiegata in ADR-0017 (colonna
  presente solo su alcuni rilasci; l'attribuzione resta su `ARC1_IDE_SYSTEM_ID` più il controllo
  incrociato su TPALOG). Da decidere dopo la qualifica dal vivo (FEAT-110).
- **Qualifica dal vivo (FEAT-110).** Formati, autorizzazioni `S_TABU_*`, aggiornamento di TPALOG,
  passo accelerato `i`: niente di questo è provato su un sistema vero.
- **Integrazione ed E2E** non lanciati: servono credenziali SAP.
- **Variante «full» su BTP** (nota della seconda verifica): `btp-full-textsearch-on` mostra
  `import_status`; su ABAP Cloud SAP rifiuterà quasi certamente TPALOG/TPSTAT e l'azione risponde con un
  errore. Coerente con `released_list source=tables`; la conferma della variante è del PO.

## Gate su `6c2ce83`

Tutti con uscita 0: `npm run typecheck`, `npm run lint`, `npm run validate:policy`, `npm run build`,
`npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`, `npm test`
(490 file, 13.101 test verdi; uscita 0; lanciato dopo il commit, albero pulito).

## Roadmap

FEAT-110 già aggiornata dal ramo; la decisione sul profilo «full» riguarda solo i test: nessun altro
impatto.
