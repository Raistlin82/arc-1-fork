# Verifica 5 del fork — 2026-12-18

Due rami di `Raistlin82/arc-1-fork`, base `main` `4556c9090f3e5593bf0dee1664ce79f49b8df321`, verificati
in due worktree separati (più due worktree di prova per le mutazioni).

- **Ramo del rapporto:** `verifica/fork-5-2026-12-18` (parte da `2fc6ec3`).
- **Modalità:** sola lettura, test unitari con risposte SAP simulate. Nessun sistema SAP, nessun segreto,
  nessun push su rami altrui, nessun tag, nessuna PR, nessun commento, nessuna modifica a impostazioni o ruleset.

## Esito in breve

- **A (`feat/nova-transport-imports` @ `2fc6ec3`):** nessun BLOCCANTE, nessun IMPORTANTE, nessun SEGUITO
  nuovo. A-S2 **corretto**. Pronto per `main`.
- **B (`chore/pin-client-configs` @ `40466c8`):** nessun BLOCCANTE, nessun IMPORTANTE. B-B1 e B-S2
  **corretti**. Un SEGUITO nuovo (B-S3): il rilevatore accetta come «fissato» un nome di ramo che *inizia*
  con il pin (`#4556c9090f3e-evil`). Pronto per `main`; B-S3 si può correggere dopo.
- **Fusione:** `git merge-tree --write-tree` pulito (uscita 0) per A+B, A+`main`, B+`main`.

---

## A — `feat/nova-transport-imports`

**Commit verificato:** `2fc6ec37205ec68c97d300a3cba9e2dd4739ff24` (codice `6c2ce83`). Intervallo
`8cbfdca..2fc6ec3`: `6c2ce83` aggiunge solo `tests/unit/handlers/transport-imports.verifica4.test.ts`;
`2fc6ec3` aggiorna solo il passaggio. Nessun file in `src/` cambiato: nessuna regressione possibile nel codice.

### Punti precedenti

| Punto | Stato | Prova |
|---|---|---|
| A-S2 — togliendo il `+ 1` i test del ramo restavano verdi | **Corretto** (`6c2ce83`) | La prova del ramo è **identica byte per byte** alla mia di verifica 4 (`git diff` vuoto). Mutazione `maxRows: CROSS_CHECK_ROW_CAP + 1` → `CROSS_CHECK_ROW_CAP` sui soli test del ramo: **6 rossi** (R1–R6), 78 verdi. Mutazione `>` → `>=`: 4 rossi. Senza mutazioni: 84/84 verdi. |
| A-S1, N1, N2, N3 | Restano corretti | Nessun cambiamento al codice; test verdi. |

### Difetti nuovi (A)

Nessuno.

### Cosa regge (A)

- Gate su `2fc6ec3`, albero pulito, tutti uscita 0: `npm ci`, `npm test` (**490 file, 13.101 test verdi**),
  `typecheck`, `lint`, `validate:policy`, `build`, `check:sizes`, `check:skill-refs`,
  `check:clean-core-skills`. Il numero dichiarato nel passaggio (490 file, 13.101) è giusto.
- Il passaggio descrive in modo vero la correzione di A-S2.

### Non verificato (A)

- SAP vero (vietato): `rowNumber=11` su 7.50/7.51, formati TPALOG/TPSTAT. Integrazione ed E2E: servono credenziali.

---

## B — `chore/pin-client-configs`

**Commit verificato:** `40466c8ef22456ca68d093bf16bde6179676d22c` (codice `0c0fbd0`). Intervallo
`5661aeb..40466c8`: `26ea847` (commento della prova), `0c0fbd0` (rilevatore + test), `40466c8` (solo passaggio).

### Punti precedenti

| Punto | Stato | Prova |
|---|---|---|
| B-B1 — `npm test` rosso | **Corretto** (`26ea847`) | `fork-pin-scan.test.ts` con il file della prova com'era a `5661aeb`: 1 rosso; a `40466c8`: 21/21 verdi. `npm test` completo a `40466c8`, albero pulito: **491 file, 13.054 test verdi, uscita 0** (numero dichiarato giusto). L'errore del numero è ammesso nel passaggio. |
| B-S2 — `/tree/`, release `.tgz`, `blob?raw=true` passavano | **Corretto** (`0c0fbd0`) | `fork-pin-spec.verifica4.test.ts` del ramo (identico alla mia prova): con il rilevatore di `5661aeb` 4 rossi, con quello di `40466c8` 6/6 verdi. |
| I2 — ref con il nome del pin | Aperto, rischio accettato dal PO | Documentazione invariata dal giro precedente, resta onesta. |

### Difetti nuovi (B)

Nessun BLOCCANTE. Nessun IMPORTANTE.

#### SEGUITO B-S3 — Un nome di ramo che inizia con il pin passa come «fissato»

- **Dove:** `scripts/ci/fork-pin-spec.mjs:13` — `PIN = '[0-9a-f]{12}(?![0-9A-Za-z])'`. Dopo i 12
  esadecimali accetta `-`, `_`, `.`, `/`.
- **Scenario (verificato con `npm-package-arg` di npm 10.9.9):** `github:<fork>#4556c9090f3e-evil` → npm
  lo legge come git con committish `4556c9090f3e-evil`, cioè un **ramo o tag**, non un commit. Lo stesso
  per `#…_x`, `#….x`, `git+https://…git#…/x`, e `…/tarball/4556c9090f3e-x` (GitHub risolve il ref). Il
  rilevatore non li segnala. Il commento del file dice «a branch or tag name … is reported» e il passaggio
  dice «si accetta solo come `#<12 hex>`»: per queste forme non è vero.
- **Perché SEGUITO:** nessun file oggi usa queste forme; la guardia è un controllo in più; il rischio è
  della stessa famiglia di I2 (ref creato da chi ha scrittura), già accettato dal PO.
- **Prova rossa:** `docs/audit/proofs/fork-5/fork-pin-spec.verifica5.test.ts`, da copiare in
  `tests/unit/audit/` di un checkout di `40466c8` → **5 rossi** (W), 13 verdi (controlli K).
- **Correzione suggerita:** dopo il pin chiedere un carattere che chiude la specifica, per esempio
  `(?=["'\s]|::|$)` invece di `(?![0-9A-Za-z])` (e lo stesso per `/tarball|zipball/`).

### Rilevatore: falsi positivi e falsi negativi (B)

- **Falsi negativi:** nessuno sulle forme chieste dal mandato. Segnalate: maiuscole nel proprietario o nel
  repo, `git+ssh` (anche maiuscolo), `git@github.com:` stile scp, codeload su un ramo, `/tree/<ramo>`,
  `#semver:^1.0.0`, `#main`, commit di 40 caratteri. Unico falso negativo trovato: B-S3.
- **Falsi positivi (prudenti, mai pericolosi):** `/tree/<sha>`, codeload con il pin, pin esadecimale
  maiuscolo, `.GIT` maiuscolo. Un **commento** in un file non Markdown che spiega la forma vietata viene
  segnalato (test K nella prova): è una scelta voluta e scritta nel file (`Non-Markdown files therefore name
  the fork only in pinned form`); i test lo aggirano componendo il nome con `join('/')` o scrivendo
  `<owner>/<repo>`. Il costo: chi scrive un commento così vede il test rosso subito (come in B-B1), non in silenzio.
- **Limite noto (non difetto):** il rilevatore legge testo; uno script shell che compone il nome con
  variabili (`github:$OWNER/arc-1-fork`) non verrebbe visto. I file JSON delle configurazioni client non
  possono comporre stringhe.
- `#<pin>::path:sub` è accettato, ed è giusto: npm tiene il committish = pin.

### Cosa regge (B)

- Gate su `40466c8`, albero pulito, tutti uscita 0: `npm ci`, `npm test` (**491 file, 13.054 test verdi**),
  `typecheck`, `lint`, `validate:policy`, `build`, `check:sizes`, `check:skill-refs`, `check:clean-core-skills`.
- La documentazione del rischio (MCP04, guida) non è cambiata dal giro precedente e resta onesta: il pin si
  cambia su `main` con un push diretto, il controllo dei ref gira solo su PR e avvio manuale, le ruleset sono
  preparate e non attive, il PO ha accettato il rischio. `mbt` 1.2.56 tenuto.
- Nessuna regressione nell'intervallo: cambiano solo il rilevatore (più stretto), i test e il passaggio.

### Non verificato (B)

- Il job CI vero su GitHub (non lanciato: niente PR). Il comportamento di npm 11 (provato solo npm 10.9.9).
- Ruleset e impostazioni del repository (vietato toccarle).

---

## Comandi principali

- Gate: script in sequenza su worktree pulito; uscite registrate tutte a 0.
- Mutazioni A: `sed` su `src/adt/transport-imports.ts:305` e `:314`, poi `npx vitest run tests/unit/handlers/transport-imports`.
- B-B1: `git checkout 5661aeb -- tests/unit/audit/fork-pin-scan-variants.test.ts` → `fork-pin-scan.test.ts` 1 rosso.
- B-S2: `git checkout 5661aeb -- scripts/ci/fork-pin-spec.mjs` → `fork-pin-spec.verifica4.test.ts` 4 rossi.
- Fusione: `git merge-tree --write-tree` per le tre coppie, uscita 0.
- I rossi qui sono solo prove su mutazioni o sulla versione vecchia: nessun rosso da riprovare su `main`.
