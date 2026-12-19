# Verifica indipendente — nova-spau, inventario delle modifiche (decisione PO 36)

- **Commit verificato:** `e67f7c3a43686e381a417fd64a206aa20971f341` (ramo `feat/nova-spau-idee`)
- **Base:** `origin/main` `166be5c3235c99de94b8a253cdae2b976228b593` (6 commit, 12 file)
- **Ramo della verifica:** `verifica/nova-spau-idee-2026-12-19`
- **Prove:** `tests/unit/extensions/verifica-nova-spau-idee.test.ts` (19 prove: 4 rosse, 15 verdi). Solo dati simulati.

## Giudizio: pronto per main — **NO**

Tre falsi «reset» (perdita di dati del cliente secondo i criteri del PO). La sicurezza è a posto.

## Difetti

### IMPORTANTE I1 — una versione del cliente senza numero leggibile sparisce anche dalla regola R1

- **Dove:** `src/extensions/nova-spau/modifications.ts`, `classifyEntry` usa `storedVersions(...)`, che
  dal commit `a25562e` scarta le versioni senza numero leggibile. Lo scarto era pensato per la base SAP,
  ma vale anche per il controllo R1 «versione del cliente seguita da una versione SAP più nuova».
- **Come si riproduce:** versioni `SAP 00001` → `DEV1 (senza numero)` → `SAP 00003`; sorgente attivo
  uguale a `00003` (il caso tipico dopo un upgrade: SAP ha sovrascritto la modifica, che resta solo
  nella versione del cliente). Esito: `reset_candidate` (R2), invece di `conflict` (R1).
- **Effetto:** a SPAU si propone il reset proprio dell'oggetto la cui modifica va riapplicata.
- **Prove rosse:** «[I1, RED on e67f7c3a] a customer version WITHOUT a readable number …» (strumento) e
  «[I1, RED on e67f7c3a] same case on the pure rule …» (regola pura).
- **Correzione suggerita:** per R1 contare tutte le versioni con autore non SAP (anche senza numero),
  oppure: una versione non identificata nella lista vieta R2 (classe che chiede a una persona).

### IMPORTANTE I2 — oggetto con sola nota: R1 non guarda le versioni

- **Dove:** `classifyEntry`, ramo `if (!input.isNote)`: per gli oggetti con sole righe `NOTE` il
  controllo «cliente poi SAP» non viene fatto.
- **Come si riproduce:** riga SMODILOG `OPERATION=NOTE` con numero di nota; versioni `SAP 00001` →
  `DEV1 00002` (nota applicata e poi cambiata a mano) → `SAP 00003`; attivo = `00003`. Esito:
  `reset_candidate`.
- **Effetto:** se la versione del cliente contiene anche modifiche a mano (non solo la nota), il reset
  le perde; la nota si può riscaricare, le righe a mano no. Il ramo lo dichiara «by design»
  (handoff, «Open points»), ma la regola del PO è: caso incerto → classe che chiede a una persona.
- **Prova rossa:** «[I2, RED on e67f7c3a] a note object with a later customer (manual) version …».
- **Decisione richiesta al PO:** se tenere il comportamento attuale, deve essere scritto come eccezione
  accettata; altrimenti R1 vale anche per le note.

### IMPORTANTE I3 — versione del cliente dopo l'ultima SAP, attivo uguale a SAP

- **Come si riproduce:** versioni `SAP 00001` → `DEV1 00002`; attivo = `00001`; SMODILOG ha ancora la
  riga di modifica. Esito: `reset_candidate`.
- **Perché è incerto:** la modifica del cliente è registrata ma non è nel sorgente attivo. Può essere
  un ritorno a mano allo standard (reset corretto) o una sovrascrittura senza nuova versione SAP
  visibile nella lista ADT (reset = perdita). Non si sa: deve chiedere a una persona (R6), non reset.
- **Prova rossa:** «[I3, RED on e67f7c3a] a modification whose newest stored version is the customer one …».

Tutti e tre toccano codice nuovo del ramo (assente su `main`): non c'è un confronto verde su `main`.

### SEGUITO

- S1: l'ordinamento per data usa `localeCompare` se una data non è leggibile; con date miste l'ordine
  può essere sbagliato. Nei casi provati l'errore va verso la prudenza (conflitto), non verso il reset.
- S2: l'«autore SAP» è solo il nome utente `SAP`; un utente cliente chiamato `SAP` sarebbe preso per
  SAP. Da confermare con le verifiche dal vivo FEAT-104.

## Cosa è stato verificato ed è a posto

- **Sicurezza:** lettura solo tramite `ctx.data.tableQuery` → `createPluginDataReader` → `runTableQuery`
  del core. Provato: rifiuto con `SAP_ALLOW_PLUGIN_DATA_READ` spento, con `SAP_ALLOW_DATA_PREVIEW`
  spento (il core si ferma prima di ogni chiamata HTTP), con `SAP_DENY_ACTIONS=SAPRead.TABLE_QUERY`,
  con una tabella fuori da `dataTables`. Blocklist e limite in byte stanno nel core (`runTableQuery`:
  `enforceSources`, `AdtResponseLimitError` lancia un errore, non tronca in silenzio). Scope `data` e
  rifiuto senza scope: prova del ramo con il dispatcher vero (`nova-spau-boundary.test.ts`).
- **Iniezione:** `objectType` `^[A-Za-z0-9]{1,4}$`, `objectName` `^[A-Za-z0-9_/]{1,40}$`, schema
  `.strict()`, `maxRows` ≤ 5000 (sotto il limite 10 000 del core, quindi il controllo «letto = limite»
  è affidabile); i valori della WHERE sono comunque quotati dal core. I nomi per le URL ADT vengono da
  SMODILOG e passano da `encodeURIComponent`/`canonicalRevisionSourcePath`.
- **Niente `ctx.run`, `ctx.http`, scritture** nei due file nuovi (prova sul sorgente). Il core non
  importa `src/extensions` (prova). ADR-0009 rispettata.
- **Trappole SMODILOG:** righe doppie → un oggetto; `NOTE` separate sul client; `00000`/`99999` mai base;
  autore `DDIC` non è SAP; CCIMP + METH con una lettura fallita → niente reset; sorgente attivo non
  leggibile → niente reset; versione SAP non ultima → niente reset; spazi interni o righe vuote in mezzo
  → «diverso». Modifica + nota sullo stesso oggetto → R1 prima di tutto.
- **Documentazione:** `docs_page/nova-spau.md` e l'ADR-0013 emendata descrivono R1–R6 come il codice;
  roadmap FEAT-104 aggiornata con le verifiche dal vivo. Schema degli strumenti core e snapshot non
  toccati (strumento estensione). `src/authz/policy.ts` non serve: la policy è nella definizione
  dello strumento (`scope: 'data'`).

## Controlli eseguiti (sul commit verificato + il file di prova)

| Controllo | Esito |
|---|---|
| `npm ci` | 0 |
| `npm run typecheck` | 0 |
| `npm run lint` | 0 |
| `check:sizes`, `validate:policy`, `check:skill-refs`, `check:clean-core-skills` | 0 |
| `npm test` (completo) | 500 file, 13 256 prove: 13 252 verdi, 4 rosse = solo le prove I1–I3 di questo rapporto |

## Non verificato

- Nulla dal vivo su SAP (nessun sistema toccato): semantica dei campi SMODILOG, autore `SAP` e numeri
  nelle liste ADT, metodi nella lista `main`, spazi interni conservati da `TABLE_QUERY` (FEAT-104).
- Il comportamento reale di SAP alla sovrascrittura in upgrade (se crea sempre una versione `SAP`
  visibile): decide quanto è frequente I3.
- La prova del dispatcher con blocklist reale e limite in byte reale è indiretta (lettura del codice del
  core, non una prova end-to-end dello strumento).
