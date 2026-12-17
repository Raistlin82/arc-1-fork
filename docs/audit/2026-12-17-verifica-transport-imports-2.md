# Seconda verifica 2026-12-17 — `SAPTransport action=import_status` (ramo `feat/nova-transport-imports`)

- **Commit verificato:** `2d4f681d32bf8aafc615c7e68c4904a71df9f4dd` (codice e test a `be28cee`, più un
  commit di sola documentazione). Base `main` `4556c9090f3e5593bf0dee1664ce79f49b8df321`. Prima verifica
  fatta su `e09bdd2`.
- **Ramo verifica:** `verifica/transport-imports-2-2026-12-17` (parte da `2d4f681`).
- **Prove:** `tests/unit/handlers/transport-imports.verifica2.test.ts` (W1, W2 rossi; K1, K2 verdi =
  controlli) e `tests/unit/handlers/transport-imports.verifica-v1orig.test.ts` (copia esatta delle prove
  della prima verifica, rilanciate qui).
- **Modalità:** sola lettura, test unitari con risposte SAP simulate. Nessun sistema SAP vero toccato;
  nessuna prova qui è una prova dal vivo.

## Esito in breve

Nessun BLOCCANTE, nessun IMPORTANTE nuovo. I due IMPORTANTI della prima verifica sono chiusi come ha
deciso il PO. Tutte le mutazioni della prima verifica ora fanno diventare rosso almeno un test. Restano
tre SEGUITI nuovi (documento per Nova senza `incomplete`, controllo di attribuzione con tetto a 10
righe, due guardie senza test) e il SEGUITO 3 della prima verifica, aperto con un motivo.

## Punti della prima verifica

| Punto | Stato | Prova |
|---|---|---|
| IMPORTANTE 1 — lettura TPALOG tagliata dava `imported` | **Corretto** (`b593be6`). Nuovo stato `incomplete`: `importedAt`, `returnCode`, `evidence` nulli, `stepsComplete:false`, `complete:false`. TPALOG filtrata in SQL con `TARSYSTEM LIKE '<SID>%'`. | V2 originale ora verde. Mutazioni N2 (il taglio non conta), N9 (`>=` → `>`), N12 (`incomplete` → `imported`): 4–5 test rossi ciascuna. K2 (nuovo): `incomplete` arriva anche attraverso lo strumento iperfocalizzato `SAP`. |
| IMPORTANTE 2 — `SID` con più mandanti: codice e testo diversi | **Corretto come ha deciso il PO** (vale il codice: decide l'import principale più recente su tutti i mandanti). ADR-0017 §5, `docs_page/tools.md`, commento del codice e roadmap allineati (`1c23c0a`). | V1 originale **rosso, come atteso**: chiede «almeno un mandante», regola scartata dal PO. V1 riscritto nel ramo è una prova vera della regola: `QAS` → `failed`/`0008`, `QAS.100` → `imported`, `QAS.200` → `failed`, `QAS.300` → `no_evidence`; con la regola «almeno un mandante» il primo controllo diventa rosso. Usa anche la forma `QAS:200`. |
| SEGUITO 1 — lettura tagliata dava `failed` | **Corretto** (`b593be6`). | V3 originale ora verde (ora `incomplete`). |
| SEGUITO 2 — guardie senza test | **Corretto** (`b593be6`, `be28cee`). | Ripetute le mutazioni: `if (err instanceof AdtApiError)` → `if (err)` in `readEvidence`: 2 test rossi; `opType` `Query` → `Read`: 1 rosso; `isActionDenied` tolto dal gestore: 1 rosso; `overallReturnCode` che conta 152/5000+: 1 rosso. Resta un buco simile su due letture nuove o vecchie, vedi SEGUITO N3. |
| SEGUITO 3 — TPSTAT `TARSYSTEM` non letto | **Aperto, con motivo** scritto in ADR-0017 §4 e in FEAT-110 (colonna assente su alcuni rilasci: chiederla farebbe rifiutare a SAP tutta la lettura TPSTAT). Motivo ragionevole; da decidere dopo la qualifica dal vivo. | — |
| SEGUITO 4 — `origin` descritto come SID | **Corretto** (`1c23c0a`): «prefisso del numero della richiesta, di norma il SID, non garantito dopo copia o rinomina» in codice, `tools.md`, ADR. | Lettura del testo. |
| SEGUITO 5 — testo incompleto; azione nell'enum quando non può girare | **Corretto.** `tools.md` e ADR §3 citano `in_progress` anche da TPALOG e RC `0005`–`0007` (`1c23c0a`). `import_status` compare solo con `SAP_ALLOW_TRANSPORT_HISTORY_READ` **e** `SAP_ALLOW_DATA_PREVIEW` (`dd57bb2`). | Mutazione N7 (sempre visibile): 4 rossi (snapshot `*-readonly-*`, `tools.test.ts`, test dedicato). Mutazione N8 (senza data preview): 1 rosso. |

Nessun punto è sparito in silenzio.

## Difetti nuovi

Nessun BLOCCANTE. Nessun IMPORTANTE.

### SEGUITO N1 — La guida per Nova non conosce `incomplete` e suggerisce `target="QAS"`

- **Dove:** `docs_page/nova-retrofit.md:137-146` (sezione «When a change request is carried over»).
  Anche `skills/sap-transport-overview/SKILL.md:93-96` cita solo `no_evidence`.
- **Scenario:** la guida è il contratto per chi integra Nova (regola P16). Elenca quattro stati
  (`imported`, `failed`, `in_progress`, `no_evidence`); manca `incomplete`, che il codice restituisce
  dopo la correzione IMPORTANTE 1. Chi scrive il client su quella guida non sa che esiste un quinto
  stato. Inoltre l'esempio usa `target="QAS"`, mentre ADR-0017 §5 e la roadmap dicono che Nova, quando
  conosce il mandante, passa `SID.CLIENT`; la guida non lo dice.
- **Perché è solo SEGUITO:** il codice non dà mai `imported` per una lettura tagliata (K2 verde) e
  l'`outcome` dice «Not decided». Un client che tratta ogni stato sconosciuto come «non ancora» resta
  prudente. È un buco del contratto scritto, non del comportamento.
- **Prova:** `npx vitest run tests/unit/handlers/transport-imports.verifica2.test.ts -t W1` →
  `nova-retrofit.md misses \`incomplete\``.
- **Correzione suggerita:** aggiungere `incomplete` all'elenco della guida (e alla skill) e scrivere
  che Nova passa `SID.CLIENT` per il mandante che la regola P16 aspetta.

### SEGUITO N2 — Il controllo incrociato dell'attribuzione TPSTAT decide anche quando ha raggiunto il tetto di 10 righe

- **Dove:** `src/adt/transport-imports.ts:280` (`CROSS_CHECK_ROW_CAP = 10`) e `:294-307`
  (`readContradictingSids`): conta solo le righe con `TARSYSTEM` a forma di SID; non controlla se SAP ha
  tagliato la risposta.
- **Scenario:** se le 10 righe che SAP restituisce per le chiavi tp hanno tutte un `TARSYSTEM` che non
  ha la forma di un SID (vuoto o diverso), una riga davvero contraddittoria (per esempio `PRD`) oltre
  la decima non viene letta. Il codice conclude «nessuna contraddizione» e TPSTAT decide (`imported`).
  È lo stesso schema che il PO ha vietato per TPALOG (una lettura tagliata non decide).
- **Perché è solo SEGUITO:** serve insieme (a) un `ARC1_IDE_SYSTEM_ID` sbagliato (con quello giusto le
  righe TPSTAT sono davvero del sistema e il controllo è solo una rete in più) e (b) righe TPALOG con
  `TARSYSTEM` non a forma di SID, che non so se esistono su un sistema vero. Da qualificare dal vivo.
- **Prova:** `npx vitest run tests/unit/handlers/transport-imports.verifica2.test.ts -t W2` →
  `expected true to be false` (`tpstatAttributed` resta `true`).
- **Correzione suggerita:** se la risposta del controllo arriva al tetto senza aver trovato una
  contraddizione, togliere l'attribuzione (come per un controllo rifiutato), oppure filtrare in SQL
  anche le righe senza forma di SID.

### SEGUITO N3 — Due letture degradano senza test che protegga la regola «solo gli errori SAP degradano»

- **Dove:** `src/adt/transport-imports.ts:273` (`readCacheEnd`, TPALOGHDR) e `:310`
  (`readContradictingSids`, controllo incrociato).
- **Mutazioni sopravvissute:** `if (err instanceof AdtApiError)` → `if (err)` in ciascuna delle due
  funzioni: i 330 test dei file coinvolti restano tutti verdi (N5, N6).
- Il codice vero è corretto, e l'errore andrebbe comunque nella direzione prudente (senza intestazione
  non c'è la frase «up to»; un controllo fallito toglie l'attribuzione). Però un blocco della blocklist
  o un budget superato su queste due letture verrebbe nascosto invece di far fallire la chiamata, contro
  ADR-0017 §6. Manca solo il test, per questo è SEGUITO.

## Variante «full» — cosa cambia (da far confermare al PO)

La «decisione del PO del 17/12 sera» registrata nel ramo (ADR-0017, «PO decisions» punto 3) riguarda
**solo i test**, non il server in esercizio.

- **Cosa è:** `FULL` in `tests/unit/handlers/handler-test-config.ts` è il profilo di test «tutto
  acceso» usato da `fullConfig()` e dalle fixture `tests/fixtures/tool-definitions/*-full-*`. Il ramo
  ci aggiunge `allowTransportHistoryRead: true` (`dd57bb2`). Prima conteneva `allowWrites`,
  `allowTransportWrites`, `allowGitWrites`, `allowDataPreview`, `allowFreeSQL`.
- **Cosa impone il nuovo test** `tests/unit/handlers/full-profile.test.ts` (`be28cee`): ogni
  interruttore booleano `allow*` di `DEFAULT_CONFIG` deve essere acceso in `FULL`, tranne
  `allowHttpNoAuth`, `allowPluginExecute`, `allowPluginRawWrites`, `allowPluginDataRead` (non cambiano gli
  strumenti integrati). Oggi quindi: `allowWrites`, `allowDataPreview`, `allowFreeSQL`,
  `allowTransportWrites`, `allowTransportHistoryRead`, `allowGitWrites`. Controlla anche che con `FULL`
  `SAPTransport` mostri `import_status` su on-prem e BTP. Un interruttore nuovo in futuro dovrà entrare in
  `FULL` (o nell'elenco delle eccezioni), altrimenti il test è rosso. Verificato: togliendo
  `allowTransportHistoryRead` da `FULL` diventano rossi 7 test (mutazione N14).
- **Effetto visibile:** le 4 fixture `*-full-*` (on-prem e `btp-full-textsearch-on`) mostrano
  `import_status`; le 2 fixture `*-readonly-*` no.
- **Cosa NON cambia:** nessun valore predefinito. `SAP_ALLOW_TRANSPORT_HISTORY_READ` resta spento per
  default (`src/server/types.ts:327`); `src/server/config.ts` non è toccato; i profili delle chiavi API
  (`API_KEY_PROFILES`: viewer, viewer-data, …) non sono toccati e non contengono l'interruttore; nessuna
  variabile o profilo «full» esiste a runtime. Scope, gate (`SAP_ALLOW_DATA_PREVIEW`, blocklist, budget,
  divieti) e regole multi-target restano quelli di `import_status`. Nessun test esistente che usa `FULL`
  provava lo stato «interruttore spento» (controllato con `grep`), quindi l'aggiunta non nasconde prove.
- **Da sapere per la conferma:** `btp-full-textsearch-on` mostra `import_status` anche su BTP. Su ABAP
  Cloud la lettura di TPALOG/TPSTAT verrà quasi certamente rifiutata da SAP (l'azione risponde allora con
  l'errore «Neither TPALOG nor TPSTAT is readable»). È coerente con `released_list source=tables`, ma ADR-0017
  non parla di BTP.

## Cosa regge

- **Gate sul commit verificato** (tutti con uscita 0, quindi nessun rosso da riprovare su `main`):
  `npm ci`, `npm run typecheck`, `npm run lint`, `npm run validate:policy`, `npm run build`,
  `npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`, `npm test`
  (13.076 test verdi, come dichiarato nel passaggio).
- **Filtro `TARSYSTEM`:** in SQL va solo il SID (`LIKE 'QAS%'`), anche per un target `QAS.100`; il
  mandante si confronta lato client. K1 (verde): `QAS:100`, `QAS` + `TRCLI 100`, `QAS.ALL` decidono per
  `QAS.100`; `QAS` con mandante vuoto resta contesto. Il valore viene da `target` già validato
  (`^[A-Z][A-Z0-9]{2}`), quindi non può contenere `'`, `%` o `_`. Un SID ha sempre 3 caratteri: `QAS%`
  non può prendere un altro SID valido (`QAS1` non è un SID; `QA1` non comincia con `QAS`), e la regex lato
  client scarta comunque tutto ciò che non è `SID`, `SID.CLI`, `SID:CLI`. Mutazioni N1 (filtro tolto) e
  N10 (filtro del controllo incrociato tolto): rosse.
- **Input verso SQL:** id da `TRKORR_PATTERN` (max 100); `ARC1_IDE_SYSTEM_ID` va in SQL solo quando è
  uguale al target validato; le chiavi TPSTAT dal sistema passano da `buildInList`, che mette ogni valore
  tra apici con l'escape. Nessuna SQL libera: tabelle e colonne fisse, `runTableQuery` con
  `OperationType.Query`.
- **Scope e gate:** `SAPTransport.import_status` = `data`/`Query`/`transport`; interruttore nel gestore;
  `SAP_ALLOW_DATA_PREVIEW` da `runTableQuery`; divieti `SAPRead.TABLE_QUERY`/`SAPRead`/`SAP.read` in
  `deny-actions.ts` (mutazione N13: 3 rossi) e nel gestore; enum ridotto per scope da
  `filterToolsByAuthScope`; lo strumento iperfocalizzato non elenca sotto-azioni.
- **Visibilità coerente** tra `tools.ts` (enum e descrizioni solo con interruttore + data preview),
  `schemas.ts` (accetta sempre l'azione; il gestore rifiuta con un messaggio chiaro), policy,
  iperfocalizzato, snapshot. **Multi-target:** `import_status`, `ids`, `target` fuori dalla lista
  ammessa di `SAPTransport` (`src/server/multi-target-tools.ts`), test esistente `forbidden`.
- **Taglio sui TPSTAT attribuiti:** anche un TPSTAT attribuito e tagliato dà `incomplete` (mutazione N3:
  rossa). Controllo incrociato rifiutato da SAP → nessuna attribuzione (mutazione N4: rossa); controllo
  saltato → rosso (N11).
- **Documentazione:** ADR-0017, `tools.md`, studio, roadmap FEAT-110 coerenti con il codice sulle due
  decisioni; nessuna affermazione di prova dal vivo (tutti dicono «not live-tested» / «pending live
  qualification»). FEAT-110 elenca come aperti la colonna TPSTAT `TARSYSTEM` e il filtro `LIKE`/`NOT LIKE`
  su 7.50/7.51.

## Non verificato

- **Comportamento SAP vero** (vietato toccare sistemi SAP): che `LIKE`/`NOT LIKE` sul campo chiave
  `TARSYSTEM` funzionino nel data preview di 7.50/7.51; che `TARSYSTEM` sia sempre in maiuscolo (con valori
  in minuscolo il filtro SQL perderebbe righe che la regex lato client accetterebbe); che TPALOG
  `TPSTAT_KEY` = TPSTAT `TIMESTAMP`; se esistono righe TPALOG con `TARSYSTEM` non a forma di SID (SEGUITO
  N2) o righe del passo `<` con il SID del sistema successivo (toglierebbero l'attribuzione: direzione
  prudente); costo della query di controllo su `TPSTAT_KEY` senza `TRKORR` su una TPALOG grande. Tutto
  rientra in FEAT-110.
- **Integrazione ed E2E:** non lanciati, servono credenziali.
- **Client Nova reale:** non è in questo repository; non so come tratta uno stato sconosciuto.
