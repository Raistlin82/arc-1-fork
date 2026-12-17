# Verifica 2026-12-17 — `SAPTransport action=import_status` (ramo `feat/nova-transport-imports`)

- **Commit verificato:** `e09bdd2c8473930f57b87f8047fc80ef623dd4da` (base `main` `4556c9090f3e5593bf0dee1664ce79f49b8df321`, 4 commit).
- **Ramo verifica:** `verifica/transport-imports-2026-12-17` (parte dal commit verificato).
- **Prove rosse:** `tests/unit/handlers/transport-imports.verifica.test.ts` (V1, V2, V3 rossi; C1, C2 verdi = controlli).
- **Modalità:** sola lettura, test unitari con risposte SAP simulate. Nessun sistema SAP vero toccato; nessuna prova qui è una prova dal vivo.
- Le prove rosse usano codice che esiste solo sul ramo: su `main` 4556c90 il file non si può eseguire (l'azione non esiste ancora). I gate del ramo sono tutti verdi, quindi non serviva rifare nessun gate su `main`.

## Difetti, in ordine di gravità

Nessun BLOCCANTE trovato.

### IMPORTANTE 1 — Una lettura TPALOG tagliata dà comunque uno stato certo («imported»)

- **Dove:** `src/adt/transport-imports.ts:223-226` (lettura a blocchi di 10 richieste, massimo 1.000 righe, filtro solo su `TRKORR`) e `:278` (decide la importazione principale più recente tra le righe lette).
- **Scenario:** TPALOG non è filtrata per `TARSYSTEM` nella query, quindi le righe di **tutti** i sistemi del dominio di trasporto (più mandanti, import ripetuti) contano per il tetto di 1.000 righe. In un dominio grande il tetto si raggiunge davvero. La query non ha ORDER BY (non lo permettono 7.50/7.51), quindi quali righe SAP scarta è casuale. Se la riga scartata è un re-import più recente andato male (RC 8), la regola del codice («decide l'importazione principale più recente», test esistente `decides on the newest main import`) non si può applicare. Il codice risponde lo stesso `status: "imported"`; l'unico segnale è `stepsComplete: false` / `complete: false`.
  Questo va contro il criterio della verifica: una risposta incompleta non deve mai diventare un «importato» certo.
- **Prova:** `npx vitest run tests/unit/handlers/transport-imports.verifica.test.ts -t V2`
  → `expected 'imported' not to be 'imported'` (stepsComplete è `false`, ma lo stato resta `imported`).
- **Correzione suggerita:** con `stepsComplete: false` non dare uno stato che decide (per esempio `no_evidence`/`incomplete`, oppure al massimo «at least one clean import seen»). Filtrare anche `TARSYSTEM` lato server (`LIKE 'QAS%'`) riduce molto la probabilità di arrivare al tetto.

### IMPORTANTE 2 — Destinazione `SID` con più mandanti: il codice non fa quello che dicono ADR e documentazione

- **Dove:** `src/adt/transport-imports.ts:278` (la più recente vince in tutti i mandanti), contro ADR-0017 §5 e `docs_page/tools.md` (`import_status`): «A `SID` target counts an (main) import into at least one client».
- **Scenario:** destinazione `QAS`. Import principale in `QAS.100` con RC 0000 il 10/12, poi in `QAS.200` con RC 0008 l'11/12. Secondo ADR e documentazione la richiesta conta come importata (almeno un mandante). Il codice risponde `failed`.
  L'errore va nella direzione prudente (ritarda il carry-over, non lo anticipa). Però il contratto scritto su cui si basa Nova (P16) dice un'altra cosa: va corretto il codice o il testo.
- **Prova:** `npx vitest run tests/unit/handlers/transport-imports.verifica.test.ts -t V1` → `Expected: "imported"  Received: "failed"`.

### SEGUITO 1 — Una lettura tagliata può dare anche un «failed» certo

- Stessa causa dell'IMPORTANTE 1 (`:223-226`, `:278`). Se la riga scartata è un import pulito più recente, la risposta è `failed`. Direzione prudente (ritarda soltanto), per questo resta SEGUITO.
- **Prova:** `npx vitest run tests/unit/handlers/transport-imports.verifica.test.ts -t V3` → `expected 'failed' not to be 'failed'`.

### SEGUITO 2 — La regola «solo gli errori SAP abbassano a "unavailable"» non è protetta da nessun test

- **Dove:** `src/adt/transport-imports.ts:233` (`if (err instanceof AdtApiError)`); test `tests/unit/handlers/transport-imports.test.ts:552`.
- **Mutazione:** ho sostituito la condizione con `if (err)`, cioè «ingoia anche gli errori dei gate di ARC-1». I 184 test dei file coinvolti restano **tutti verdi**. Il test della blocklist passa per un altro motivo: con la blocklist attiva la verifica di provenienza (lineage) di **TPALOG** e **TPALOGHDR** fallisce già nel mock (`DATA_LINEAGE_UNRESOLVED … Source path: TPALOGHDR`) prima di arrivare a TPSTAT. Quindi non dimostra che un blocco solo su TPSTAT fa fallire la chiamata.
- Il comportamento del codice vero è corretto (gli errori di blocklist e di budget non sono `AdtApiError`). Manca solo il test. Non c'è una prova rossa sul codice vero, per questo è SEGUITO.
- Altre mutazioni sopravvissute (sempre e solo mancanza di test, codice vero corretto): `opType` della policy portato da `Query` a `Read` (protetto comunque da `runTableQuery`, che controlla `Query` da sé); controllo `isActionDenied` nel gestore eliminato (resta quello di `dispatch` attraverso `deny-actions.ts`); `overallReturnCode` che conta anche 152/5000+ (`:312`), nessun test.

### SEGUITO 3 — TPSTAT: la colonna `TARSYSTEM` non viene letta, l'attribuzione si basa solo su `ARC1_IDE_SYSTEM_ID`

- **Dove:** `src/adt/transport-imports.ts:386` (colonne TPSTAT) e `:408`.
- Lo studio dice che TPSTAT ha `TARSYSTEM` «on newer releases». Il codice non la legge, quindi non la usa né per decidere né per controllare. Il rischio che resta (un `ARC1_IDE_SYSTEM_ID` sbagliato, oppure una copia di sistema PRD→QAS che porta con sé il TPSTAT di PRD) è dichiarato nell'ADR, ma si potrebbe ridurre leggendo la colonna quando c'è. È una scelta di progetto da qualificare dal vivo (FEAT-110), non un difetto dimostrabile.

### SEGUITO 4 — `origin` = primi 3 caratteri del numero della richiesta

- **Dove:** `src/adt/transport-history.ts:324` e `:455`; `docs_page/tools.md` («the system that created it»).
- Il prefisso è il SID per convenzione, non per garanzia. Dopo una copia o una rinomina del sistema le richieste locali possono avere un prefisso diverso dal SID attuale. Il testo dovrebbe dire «prefisso del numero della richiesta (di norma il SID di origine)». Solo documentazione.

### SEGUITO 5 — Differenze minori tra documentazione e codice

- ADR §3 e `tools.md` dicono `in_progress` per «a TPSTAT main import without a code». Il codice dà `in_progress` anche a una riga **TPALOG** senza RC (`decideImportStatus`, `rc === null`). È prudente, ma il testo è incompleto.
- `tools.md` elenca come `imported` solo `0000/0004/0006`. Il codice accetta ogni RC sotto 8, quindi anche 0005 e 0007.
- `import_status` compare nell'enum anche quando `SAP_ALLOW_TRANSPORT_HISTORY_READ` è spento e a chi non ha lo scope `data` (come `released_list`). La chiamata poi viene rifiutata: costa solo token e un giro a vuoto.

## Cosa regge

- **Gate sul commit verificato** (tutti con uscita 0): `npm ci`, `npm run typecheck`, `npm run lint`, `npm run validate:policy`, `npm run build`, `npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`, `npm test` (485 file, 13.050 test verdi).
- **Scope e gate:** `SAPTransport.import_status` = scope `data`, `OperationType.Query`, featureGate `transport` (`src/authz/policy.ts:196`), coerente con `released_list_tables`. Interruttore `SAP_ALLOW_TRANSPORT_HISTORY_READ` nel gestore. `SAP_ALLOW_DATA_PREVIEW` imposto da `runTableQuery`. La blocklist passa da `runTableQuery`. Per i divieti, `deny-actions.ts` collega `SAPRead.TABLE_QUERY` / `SAP.read` a `import_status`. Lo scope `data` vale anche attraverso lo strumento iperfocalizzato `SAP` (test esistente).
- **Nessuna SQL libera, nessuna iniezione:** gli id passano da `TRKORR_PATTERN` `^[A-Z0-9]{3}K\d{6}$`, al massimo 100, prima di qualsiasi SQL. `target` passa da `^[A-Z][A-Z0-9]{2}(\.\d{3})?$` e non finisce mai in SQL (si filtra lato client). Tabelle e colonne sono fisse. Il controllo C2 (verde) prova che apici, `%`, `*`, client a 4 cifre e 101 id vengono rifiutati senza nessuna chiamata SQL.
- **Multi-target:** `import_status` non è nella lista ammessa per `SAPTransport` (`src/server/multi-target-tools.ts`), quindi è rifiutata sulle rotte pinned e aggregate (test esistente). Nessuna mutazione: il test esistente controlla che le sole chiamate non GET siano POST di data-preview. ADR-0014 è rispettato (non si scrive mai sul sistema letto).
- **Esiti prudenti (controllo C1 e mutazioni uccise dai test esistenti):** RC 152 ignorato; 5000+ e RC vuoto = `in_progress`; `i` minuscola non conta; RC ≥ 8 = `failed`; RC illeggibile non diventa mai `imported`; `no_evidence` non dice mai «non importato» e non promette «up to» se TPALOG non è stata letta tutta. Mandante vuoto = solo contesto. TPSTAT decide solo se attribuita al sistema e senza contraddizioni da TPALOG. Righe di un altro sistema scartate. Un rifiuto di una sola tabella abbassa a `complete:false`; il rifiuto di entrambe fa fallire la chiamata. Il budget dati porta a un errore guidato.
  Mutazioni uccise: M1 (RC 8), M2 (152), M3/M5 (attribuzione e contraddizione), M4 (mandante vuoto), M7 (tetto), M8 (5000), M9 (passo I), M10 («up to»), M11 (altro sistema), M12 (`ALL`), M13 (entrambe rifiutate), M14 (scope), M16 (deny), M18 (interruttore), M19/M20 (`origin`).
- **Sincronia dei tre file:** enum in `tools.ts` e `schemas.ts`, `superRefine` che rifiuta i parametri solo di `released_list`, gestore. `ids`/`target` sono riusati. Gli snapshot delle 6 fixture `tests/fixtures/tool-definitions` cambiano solo per enum e descrizioni. L'accorciamento della descrizione di `list` toglie anzi una contraddizione con `summary` (che vale `true` di default). `clean-core-tool-coverage.json` classifica la nuova azione. Il budget di `check:sizes` è aggiornato con motivazione.
- **Roadmap:** FEAT-110 aggiunta, con priorità, sforzo, stato, categoria e condizione di ripresa coerenti tra panoramica e dettaglio.
- **Documentazione:** ADR-0017, studio e roadmap dicono in modo esplicito «not live-tested» / «pending live qualification». Non ho trovato affermazioni di prove dal vivo.

## Non verificato

- **Comportamento SAP vero** (vietato toccare sistemi SAP): formati di TPALOG/TPALOGHDR/TPSTAT nella risposta XML di data-preview; significato di `TRCLI` (mandante di arrivo o di origine) quando `TARSYSTEM` non ha suffisso; `TPSTAT_KEY` = `TIMESTAMP`; base oraria comune; righe TPSTAT per «import all»; autorizzazioni `S_TABU_*`; come si aggiorna TPALOG. Tutto questo è già in FEAT-110.
- **Correttezza del testo dello studio** rispetto alle note e KBA SAP citate: richiedono login SAP e non le ho lette.
- **Integrazione ed E2E:** non lanciati, servono credenziali.
- **Comportamento della blocklist con metadati SAP veri** (provenienza risolta per TPALOG/TPSTAT): nel mock la provenienza non si risolve, quindi il percorso «blocco solo su TPSTAT» non si esercita (vedi SEGUITO 2).
