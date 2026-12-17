# Verifica avversariale — configurazioni client fissate a un commit (`chore/pin-client-configs`)

- **Commit verificato:** `287b6834c761d93c5beaaeb79aad356f3d6c183c` (codice in `bfada6f`, più un commit con il solo passaggio).
- **Base:** `main` `4556c9090f3e5593bf0dee1664ce79f49b8df321`.
- **Ramo del rapporto:** `verifica/pin-client-configs-2026-12-17`.
- Nessun sistema SAP toccato, nessun segreto letto o scritto. Verifica in sola lettura sul ramo verificato.

## Esito in breve

Due IMPORTANTI, nessun BLOCCANTE. Il pin funziona davvero con `npx` e i tre file sono allineati e
protetti da un test. Però (1) la modifica a `mbt` fa fallire il job CI `mta-validate` alla prima PR, e
(2) un tag o ramo che si chiami come i 12 caratteri del pin scavalca il pin senza revisione.

## IMPORTANTE

### I1 — Il job CI `mta-validate` fallisce: `node_modules/.bin/mbt` esiste già

- **File:** `.github/workflows/test.yml:39-60` (non toccato dal ramo) contro `package.json:168` (`"mbt": "1.2.56"`).
- **Scenario:** il job fa `npm ci --ignore-scripts`. Con `mbt` ora devDependency, npm crea il link
  `node_modules/.bin/mbt -> ../mbt/bin/mbt` (i link dei bin si creano anche con `--ignore-scripts`). Il passo
  «Install verified MTA build tool» poi esegue, con `set -euo pipefail`,
  `ln -s "$mbt_dir/mbt" node_modules/.bin/mbt`, che fallisce con «File exists»: il job si ferma prima di
  `npm run btp:validate`. Su `main` il link non c'è (`mbt` assente da `package.json` e lockfile), quindi il
  problema nasce dal ramo. In più il job scarica **1.2.51** mentre gli script `btp:*` ora usano **1.2.56**:
  due versioni di `mbt` per la stessa validazione.
- **Perché non è stato visto:** la CI `Test` gira solo su `pull_request` e `workflow_dispatch`; per `bfada6f`
  non c'è nessuna esecuzione (nessuna PR). I gate locali del passaggio non simulano questo passo.
- **Prova:**
  ```
  $ bash docs/audit/proofs/mta-validate-ln.sh
  ln: failed to create symbolic link 'node_modules/.bin/mbt': File exists
  FAIL: the mta-validate step 'Install verified MTA build tool' exits non-zero (node_modules/.bin/mbt already exists)
  exit=1
  ```
- **Test rosso:** `npx vitest run tests/unit/audit/pin-ci-coherence.test.ts` → 2 falliti
  («does not symlink a second mbt…», «validates with the same mbt version…: expected '1.2.51' to be '1.2.56'»).
- **Correzione suggerita:** togliere dal job il download e il `ln -s` (il binario arriva dal registro npm
  come dipendenza opzionale con integrità nel lockfile) e lasciare un controllo esplicito
  `npx --no-install mbt --version | grep 1.2.56`, oppure, se si vuole tenere il binario verificato da
  sha256, usare `ln -sf` e la stessa versione 1.2.56. Il commento «The npm mbt installer can exit
  successfully after a failed binary download» non vale più per 1.2.56 (nessun `postinstall`).

### I2 — Un tag o ramo con il nome del pin scavalca il pin

- **File:** `mcp.json:7`, `.cursor-plugin/mcp.json:5`, `.claude-plugin/plugin.json:141` (`#4556c9090f3e`).
- **Scenario:** npm (pacote `lib/git.js`, `#resolvedFromRepo`) risolve il committish prima come **nome di
  ref** (`remoteRefs.refs[committish]`) e solo dopo come SHA. Chi ha diritto di push su
  `Raistlin82/arc-1-fork` può creare un tag o ramo chiamato `4556c9090f3e` che punta a un altro commit:
  da quel momento ogni nuovo avvio dei client esegue quel commit, senza alcuna modifica ai file e senza
  revisione. È proprio il «riferimento mobile» che il ramo voleva eliminare. Sul repository oggi non ci
  sono rulesets (`gh api repos/Raistlin82/arc-1-fork/rulesets` → `[]`) e `main` non è protetto, quindi
  nulla impedisce la creazione di quel nome.
- **Prova (repository git locale, nessuna rete):**
  ```
  $ node docs/audit/proofs/pin-ref-shadow.mjs
  pinned f9d5d34aca24363ad7ee21c442ab1fbb501a985f
  resolved git+file:///tmp/pin-shadow-…/bare.git#5e3c10fcf733eb9df9ab57aaf0aa78c8c5e1954c
  FAIL: pin #f9d5d34aca24 resolved to 5e3c10fc… (tag/branch named like the pin), not f9d5d34a…
  exit=1
  ```
- **Vincolo vero:** la forma a 40 caratteri non è un'alternativa con npm 10. Provato:
  `npx -y github:Raistlin82/arc-1-fork#<40 caratteri>` e `npx -y git+https://github.com/Raistlin82/arc-1-fork.git#<40>`
  terminano entrambi con «GitFetcher requires an Arborist constructor to pack a tarball».
- **Correzione suggerita:** una ruleset del repository che vieti la creazione di tag e rami con nome
  `^[0-9a-f]{7,40}$` (o almeno del pin corrente), più un controllo CI che fallisca se `git ls-remote`
  mostra un ref con il nome del pin; documentare il rischio in `docs/publishing-guide.md` e in
  `docs/security-model.md` (riga MCP04).

## SEGUITO

- **S1 — «CI verde» del commit fissato non è verificabile come scritto** (`docs/publishing-guide.md:381`).
  La CI `Test` non gira sui push a `main`: per `4556c90` esistono solo «Release» e «Deploy Docs» (quest'ultima
  fallita). La procedura dovrebbe dire di lanciare `Test` con `workflow_dispatch` su quel commit, o di
  fissare solo commit arrivati da una PR con CI verde.
- **S2 — Il pin vale quanto la protezione di `main`.** Il plugin Claude arriva dal marketplace che è questo
  stesso repository (`"source": "./"`), quindi `plugin.json` e il suo pin vengono letti dalla punta di
  `main`. Con `main` non protetto, chi ha il push cambia il pin quanto prima cambiava il codice; il pin
  aggiunge visibilità (serve un commit che lo cambi), non una revisione obbligatoria. Proteggere `main`.
- **S3 — Nuove configurazioni non coperte.** Il test di `plugin-manifest.test.ts` controlla i tre file
  noti; una futura configurazione client (es. `.vscode/mcp.json`, `gemini-extension.json`) con
  `github:Raistlin82/arc-1-fork` senza pin non verrebbe fermata. Un test che cerchi la stringa in tutti
  i file tracciati chiuderebbe il buco. Non è rosso oggi: nessun altro file la contiene.
- **S4 — Il pin resta sempre un giro indietro**, per costruzione (un file non contiene il proprio commit). La
  procedura lo dice; l'aggiornamento è manuale e non c'è un promemoria (es. un test che avvisi quando il pin
  non è più un antenato recente di `main`, impossibile in CI con storia parziale, come dice il passaggio).
- **S5 — Aggiornamento delle installazioni esistenti.** Non verificato con un client vero: un plugin già
  installato riceve il nuovo `plugin.json` solo quando il marketplace viene aggiornato sul client; la nuova
  stringa con `#commit` è una specifica diversa, quindi `npx` crea una nuova voce di cache. Dopo il prossimo
  aggiornamento del pin, il `prepare` installerà anche `mbt` e i suoi binari (più dati scaricati al primo avvio).
- **S6 — `mbt` 1.2.56 è di 3 giorni fa** (pubblicato 2026-12-14). Il repository non ha una regola di
  «cooldown», quindi non è una violazione; la segnalo solo per scelta consapevole.
- **S7 — `docs/security-model.md` (MCP04)** non cita il pin delle configurazioni client né `mbt`.

## Cosa regge

- **Avvio con il pin:** `npx -y github:Raistlin82/arc-1-fork#4556c9090f3e --help` (cache npm pulita, nessuna
  credenziale SAP) installa, esegue `prepare`, costruisce e mostra l'aiuto in ~32 s; il lock della cache npx
  registra `resolved: git+ssh://git@github.com/Raistlin82/arc-1-fork.git#4556c9090f3e5593bf0dee1664ce79f49b8df321`,
  cioè proprio il commit atteso. Il commit fissato contiene `bin/arc1.js` e `prepare.mjs`.
- **Completezza del pin:** gli unici file che avviano il fork sono `mcp.json`, `.cursor-plugin/mcp.json` e
  `.claude-plugin/plugin.json`, tutti con lo stesso valore. Gli altri riferimenti a `Raistlin82/arc-1-fork`
  sono link di documentazione (`blob/main/...`) o comandi `gh`, non avvii. `README.md` usa il segnaposto
  `<commit>`. `plugin.json` della radice non contiene server (usa `mcp.json`). `server.json` e
  `mcpb-manifest.json` puntano al pacchetto npm upstream / a `node`, non al fork.
- **Guardia contro divergenze e ritorno a un riferimento mobile:** `tests/unit/plugin/plugin-manifest.test.ts:35,87-90`
  richiede `#[0-9a-f]{12}` e lo stesso valore nei tre file.
- **`mbt` 1.2.56:** esatto in `package.json`, stessa versione e integrità sha512 nel lockfile per `mbt` e i
  cinque `@mbt-binaries/*`; nessun `postinstall`. `npx --no-install mbt --version` → 1.2.56;
  `npm run btp:validate` passa in locale. Gli unici usi di `npx mbt` sono gli script `btp:*` e
  `scripts/ci/check-target-authorization-mta.mjs` (`npx --yes mbt`, che trova la copia locale).
- **Procedura di aggiornamento:** corretta ed eseguibile per i tre file (stesso valore, test, controllo
  `merge-base --is-ancestor`), con le lacune S1/S2.
- **Gate su `287b683`, tutti con uscita 0:** `npm ci`, `typecheck`, `lint`, `validate:policy`, `build`,
  `check:sizes`, `check:skill-refs`, `check:clean-core-skills`, `npm test` (13.011 test verdi).
- Nessun segreto nei file modificati. Roadmap: nessuna voce su queste configurazioni (coerente con il passaggio).

## Non verificato

- Il job `mta-validate` su GitHub Actions vero (nessuna PR, nessuna esecuzione): I1 è riprodotto in locale
  con gli stessi comandi.
- L'avvio dal marketplace dentro Claude Code / Cursor e l'aggiornamento di installazioni esistenti (S5).
- Il comportamento di npm 11/12 (forma a 40 caratteri) e di altre versioni di `npx`.
- La creazione reale di un tag con il nome del pin su GitHub (I2 è provato su un repository locale con la
  stessa logica di pacote usata da npm 10.9.9).

## Prove su questo ramo

- `docs/audit/proofs/mta-validate-ln.sh` — I1, esce 1.
- `tests/unit/audit/pin-ci-coherence.test.ts` — I1, 2 test rossi.
- `docs/audit/proofs/pin-ref-shadow.mjs` — I2, esce 1.
