# Verifica 4 del fork — 2026-12-17

Due rami di `Raistlin82/arc-1-fork`, base `main` `4556c9090f3e5593bf0dee1664ce79f49b8df321`, verificati
uno alla volta in due worktree separati.

- **Ramo del rapporto:** `verifica/fork-4-2026-12-17` (parte da `8cbfdca`).
- **Modalità:** sola lettura, test unitari con risposte SAP simulate, prove locali. Nessun sistema SAP
  toccato, nessun segreto letto, nessun push su rami altrui, nessun tag, nessuna PR, nessun commento,
  nessuna modifica alle impostazioni o alle ruleset del repository.

## Esito in breve

- **A (`feat/nova-transport-imports` @ `8cbfdca`):** nessun BLOCCANTE, nessun IMPORTANTE. A-S1 **corretto**.
  Un SEGUITO nuovo (A-S2): i test del ramo non si accorgono se il `+ 1` viene tolto.
- **B (`chore/pin-client-configs` @ `5661aeb`):** **un BLOCCANTE (B-B1): `npm test` è rosso sul ramo**
  (1 test su 13.045). Lo fa diventare rosso la prova copiata dal ramo stesso: il suo commento contiene la
  grafia del fork senza pin e la guardia nuova la trova. B-I1 **corretto**; B-S1 **corretto in parte**
  (SEGUITO B-S2: tre forme valide per npm passano ancora).
- **Fusione:** `git merge-tree --write-tree` pulito per A+B, A+`main`, B+`main`.

---

## A — `feat/nova-transport-imports`

**Commit verificato:** `8cbfdca684684a66d495e4ba8a03ac4de92c5e89` (codice `e575e4d`; `8cbfdca` aggiunge solo il
passaggio). Intervallo: `3f3acda..8cbfdca`.

### Punti precedenti

| Punto | Stato | Prova |
|---|---|---|
| A-S1 — 10 righe complete trattate come tagliate | **Corretto** (`e575e4d`, `src/adt/transport-imports.ts:305`, `:314`). Il controllo incrociato chiede `CAP + 1` = 11 righe e conta tagliata solo una risposta di più di 10. | La prova S1 originale di verifica 3 (che fissava il vecchio comportamento) ora è **rossa**, come deve. Le prove nuove R1–R9 (sotto) sono verdi. |
| N1 / W1 | Corretto, nessuna regressione. | W1 verde. |
| N2 / W2, K3–K6 | Corretto, nessuna regressione. Il ramo ha adattato W2 e K6 da 10 a 11 righe: è giusto, perché ora «tagliata» vuol dire che SAP ha restituito 11 righe. | 24/24 verdi (`transport-imports.verifica{,2,3,4}.test.ts`). |
| N3 — `AdtApiError`→`err` | Resta preso. | Mutazione su `readContradictingSids`: 3 rossi. Mutazione su `readCacheEnd`: 2 rossi. |

### Prova nuova: `tests/unit/handlers/transport-imports.verifica4.test.ts` (9 verdi)

Qui la risposta SAP simulata è **realistica**: filtra tutta la tabella TPALOG con la lista `IN` e il
`NOT LIKE` della query e restituisce solo le prime `rowNumber` righe che l'URL chiede, come fa SAP.

- **R1** — 10 righe vere non a forma di SID: chiede 11 (`rowNumber=11`), risposta completa, attribuzione tenuta, `imported`.
- **R2** — 11 righe non a forma di SID: tagliata, attribuzione tolta.
- **R3** — 11 righe e poi una `PRD` che SAP non restituisce: tagliata, mai `imported`.
- **R4** — 10 righe e `PRD` come undicesima: contraddizione vista, `PRD` nominato, mai `imported`.
- **R5** — due blocchi, ciascuno con esattamente 10 righe: tutti e due completi (`[11, 11]`), attribuzione tenuta.
- **R6** — due blocchi, il primo da 10 (completo), il secondo da 11 (tagliato): attribuzione tolta, nessun `imported`.
- **R7** — due blocchi, `PRD` come decima riga del primo, secondo tagliato: vince la contraddizione.
- **R8** — budget dati per chiamata troppo piccolo: la chiamata **fallisce** («exceed the server
  data-response budget»), niente `imported`. Il budget non taglia le righe in silenzio: lancia
  `AdtResponseLimitError`, che non è `AdtApiError` e quindi non viene trasformato in «unavailable».
- **R9** — budget sufficiente: 10 righe restano complete e attribuite.

### Mutazioni (tutte prese con R1–R9)

| Mutazione | Test rossi |
|---|---|
| togliere `+ 1` (`maxRows: CROSS_CHECK_ROW_CAP`) | 6 |
| `>` → `>=` | 4 |
| togliere il controllo del taglio | 6 |
| `AdtApiError` → `err` nel controllo incrociato | 3 |
| `AdtApiError` → `err` in `readCacheEnd` | 2 |

### Difetti nuovi

Nessun BLOCCANTE. Nessun IMPORTANTE.

#### SEGUITO A-S2 — I test del ramo non vedono se il `+ 1` sparisce

- **Dove:** test del ramo `tests/unit/handlers/transport-imports*.test.ts`; codice `src/adt/transport-imports.ts:305`.
- **Scenario:** se qualcuno toglie il `+ 1` e lascia `>`, SAP restituisce al massimo 10 righe e il taglio
  non viene **mai** riconosciuto: una risposta tagliata senza contraddizione tornerebbe a decidere
  (la regressione di N2). Con i soli test del ramo (senza `verifica4`) questa mutazione dà **75/75
  verdi**, perché le risposte simulate ignorano `rowNumber`.
- **Perché SEGUITO:** il codice di oggi è giusto; manca solo la protezione contro la regressione.
- **Correzione suggerita:** tenere `transport-imports.verifica4.test.ts` (o almeno R1 e R3) nel ramo.

### Cosa regge (A)

- Gate su `8cbfdca` (con la prova `verifica4` aggiunta), tutti con uscita 0: `npm ci`, `npm test`
  (490 file, 13.101 test verdi: 13.092 del ramo + 9 miei), `typecheck`, `lint`, `validate:policy`,
  `build`, `check:sizes`, `check:skill-refs`, `check:clean-core-skills`. (Il primo `lint` era rosso solo
  per la formattazione del mio file di prova; dopo `biome format` e senza il file: uscita 0.)
- ADR-0017 §4 e il passaggio descrivono il cambiamento in modo vero.
- La lettura principale TPALOG/TPSTAT usa ancora `>= ROW_CAP` con `maxRows: ROW_CAP`: una risposta di
  esattamente 100 righe diventa `incomplete`. Direzione prudente, comportamento già noto, non nuovo.

### Non verificato (A)

- SAP vero (vietato): che `rowNumber=11` sia rispettato su 7.50/7.51, formati TPALOG/TPSTAT, `NOT LIKE`.
  Integrazione ed E2E: servono credenziali.

---

## B — `chore/pin-client-configs`

**Commit verificato:** `5661aeb917f056e06b22490ba0e7628b6d221e80` (codice `62a251f`; sopra solo
documentazione). Intervallo: `0b3da4f..5661aeb` (`7d236bd`, `62a251f`, `cac4604`, `5661aeb`).

### Punti precedenti

| Punto | Stato | Prova |
|---|---|---|
| B-I1 — rischio residuo non scritto in modo chiaro | **Corretto** (`62a251f`). MCP04 e la guida ora dicono: chi può scrivere può cambiare il pin su `main` con un push diretto senza revisione e nessun job lo vede; il controllo dei ref gira **solo** su PR verso `main` e avvio manuale (non su push, non a orario, non alla creazione di un tag); un ref creato tra due avvii resta non visto; il controllo segnala ma non impedisce; le ruleset non sono attive e anche attive `protect-main` non fermerebbe un push normale; il PO ha accettato il rischio (17/12). Coerente con la decisione del PO (controllo solo su PR e avvio manuale). | La prova di verifica 3 `pin-residual-risk-docs.test.ts`, **copiata identica** (solo a capo diversi) dal ramo di verifica 3 e lanciata su `5661aeb`: **5/5 verdi** (erano 4 rossi). |
| B-S1 — guardia S3 con una sola grafia | **Corretto in parte** (`7d236bd`, rilevatore condiviso `scripts/ci/fork-pin-spec.mjs`). Riconosce maiuscole/minuscole, `git+https`, `git+ssh`, `owner/repo`, URL tarball e codeload su un ramo, con e senza `.git`, con `#ref`. Tre forme valide per npm passano ancora: SEGUITO B-S2. | Il ramo ha adattato la prova (importa il rilevatore invece della regex copiata): 4/4 verdi. La prova originale, che contiene la regex **vecchia**, resta rossa per costruzione (prova la guardia vecchia, non il codice). |
| I2 — ref con il nome del pin | Aperto, rischio accettato dal PO; ora scritto bene (vedi B-I1). Ruleset non toccate. | Lettura. |

### Difetti nuovi

#### BLOCCANTE B-B1 — `npm test` rosso sul ramo

- **Dove:** `tests/unit/plugin/fork-pin-scan.test.ts` «no tracked non-Markdown file starts the fork
  without a pin», per colpa di `tests/unit/audit/fork-pin-scan-variants.test.ts:3` (aggiunto in `7d236bd`).
- **Cosa succede:** il commento della prova copiata contiene la grafia del fork senza pin tra apici
  inversi. Il file è tracciato e non è Markdown, quindi la guardia nuova (giustamente) lo segnala.
- **Prova rossa:** `npm test` su `5661aeb` → **1 fallito | 13.044 verdi (13.045)**, uscita 1.
  `npx vitest run tests/unit/plugin/fork-pin-scan.test.ts` → 1 rosso. Il CI della PR sarebbe rosso.
- **Attribuzione:** su `main` `4556c90` `npm test` è verde (484 file, 13.007 test, uscita 0) e il file non esiste; nel ramo, cambiando solo quella riga di
  commento il test diventa verde (18/18). Il passaggio dichiara «13.045 test verdi»: è falso
  (probabilmente il test è stato lanciato prima che il file fosse tracciato: `git ls-files` non lo vedeva).
- **Correzione suggerita:** togliere la grafia dal commento (o comporla come negli altri test), poi
  rilanciare `npm test` **dopo** il commit.

#### SEGUITO B-S2 — Il rilevatore lascia passare tre forme valide per npm

- **Dove:** `scripts/ci/fork-pin-spec.mjs:15` (`/blob|tree|…|releases…` accettati come link di documentazione).
- **Scenario (verificato con `npm-package-arg` di npm 10):**
  - `https://github.com/<owner>/<repo>/tree/main` → npm lo legge come git ospitato con committish `main`
    (punta del ramo); anche con `#<pin>` in coda npm usa `main`.
  - `…/releases/download/<tag>/x.tgz` e `…/blob/main/x.tgz?raw=true` → tarball remoti, che cambiano.
  Tutte e tre avviano il fork senza pin; il rilevatore non le segnala.
- **Perché SEGUITO:** oggi nessun file le usa; la guardia è un controllo in più (S3 era già SEGUITO).
- **Prova rossa:** `docs/audit/proofs/fork-4/fork-pin-spec.verifica4.test.ts`, da copiare in
  `tests/unit/audit/` di un checkout di `5661aeb` → **4 rossi**, 2 verdi (controlli).
- **Falsi positivi (innocui, prudenti):** pin esadecimale maiuscolo (`#4556C9090F3E`, npm lo accetta),
  `.GIT` maiuscolo, codeload con commit fissato, `gitlab:` con lo stesso nome. Nessun falso positivo che
  faccia passare una forma senza pin.
- **Correzione suggerita:** accettare `/tree/` solo se seguito da 12 esadecimali e fine; non accettare
  `/releases/download/` né `/blob/…?raw=`; oppure accettare i link solo nei file Markdown (già esclusi).

### Cosa regge (B)

- Gate su `5661aeb`: `npm ci`, `typecheck`, `lint`, `validate:policy`, `build`, `check:sizes`,
  `check:skill-refs`, `check:clean-core-skills` con uscita 0. **`npm test` uscita 1** (B-B1).
- La documentazione è onesta: non fa credere che il rischio sia impedito; dice che il controllo non gira
  da solo, che un push diretto su `main` o un tag con il nome del pin non sono impediti, che le ruleset
  non sono attive e che il PO ha accettato il rischio.
- Il rilevatore non dà falsi negativi sulle forme elencate dal mandato (maiuscole/minuscole, `git+https`,
  `git+ssh`, `owner/repo`, URL tarball, con e senza `.git`, con `#ref`, 40 caratteri, `#semver:`).
- `mbt` 1.2.56 tenuto (scelta del PO).

### Non verificato (B)

- Il job su GitHub Actions vero (vietato aprire PR). Creazione di tag sul fork (vietata).
- Le forme `/tree/` e tarball con un `npx` vero contro GitHub (verificate solo con il parser di npm).

---

## Fusione

`git merge-tree --write-tree`: A+B pulito (`0986533`), A+`main` pulito (`056945a`), B+`main` pulito
(`e1f48d7`). Sull'albero fuso A+B il BLOCCANTE B-B1 resterebbe (il file arriva da B).

## Prove su questo ramo

- `tests/unit/handlers/transport-imports.verifica4.test.ts` — A, 9 verdi (R1–R9).
- `docs/audit/proofs/fork-4/fork-pin-spec.verifica4.test.ts` — B-S2, da copiare in `tests/unit/audit/`
  di un checkout di `5661aeb`: 4 rossi, 2 verdi. Sta sotto `docs/` perché questo ramo parte da A e non ha
  `scripts/ci/fork-pin-spec.mjs`.
- B-B1 non ha bisogno di un file: è `npm test` del ramo.
