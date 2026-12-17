# Passaggio — ramo `chore/pin-client-configs` (configurazioni client fissate a un commit, `mbt` fissato)

Stato al 2026-12-17. Base: `main` `4556c90`. Nessun sistema SAP toccato.

## Perché

`mcp.json`, `.cursor-plugin/mcp.json` e `.claude-plugin/plugin.json` avviavano
`npx -y github:Raistlin82/arc-1-fork` senza commit: ogni avvio di un client scaricava ed eseguiva
l'ultima versione del ramo principale. Nova installa il plugin `arc-1-fork` dal marketplace, quindi
anche il suo `plugin.json` avviava la versione mobile. Gli script `btp:*` lanciavano `npx mbt`, che
scaricava l'ultima versione di mbt a ogni build.

## Cosa fa il ramo

- Le tre configurazioni avviano `github:Raistlin82/arc-1-fork#4556c9090f3e` (stesso commit di `main`
  in tutte e tre, 12 caratteri: la forma che accetta `npx` di npm 10).
- `mbt` è una devDependency esatta (`1.2.56`) nel lockfile; i binari arrivano come dipendenze
  opzionali dal registro npm (nessun download in `postinstall`).
- `docs/publishing-guide.md` («Fork: the pinned commit») spiega come aggiornare il commit fissato a
  ogni giro su `main`: un file non può contenere il proprio commit, quindi si fissa sempre un commit
  precedente già su `main`. `README.md` rimanda lì.
- Portato da `b93b460` (ramo `claude/nifty-bardeen-grmxm8`, mai entrato in `main`): cherry-pick senza
  conflitti; il commit fissato è passato da `2c31a4ea911c` a `4556c9090f3e`; messaggio del commit senza
  identificativo di modello.

## Pronto per la verifica avversariale

- **Commit da verificare:** `d93c806`. Il commit successivo aggiunge solo l'aggiornamento di questo
  documento.
- **Prima verifica:** `docs/audit/2026-12-17-verifica-pin-client-configs.md` sul ramo
  `verifica/pin-client-configs-2026-12-17`, verificato a `287b683`: 2 IMPORTANTI, 7 SEGUITI.

### Punti della verifica corretti

| Punto | Commit | Test (rosso prima, verde dopo) |
|---|---|---|
| I1 — job CI `mta-validate`: `ln -s` su `node_modules/.bin/mbt` già creato, e mbt 1.2.51 contro 1.2.56 | `0206a41` | `tests/unit/audit/pin-ci-coherence.test.ts` (prova della verifica, copiata) e `tests/unit/server/mbt-pin.test.ts` «the mta-validate CI job uses the pinned mbt»: 4 rossi sul job vecchio. Il job ora controlla solo che `npx --no-install mbt --version` sia la versione di `package.json`; rifatto in locale in una copia pulita: `npm ci --ignore-scripts`, il passo e `npm run btp:validate` escono 0. |
| S1 — «CI verde» del commit fissato non verificabile | `ebb3732` | solo documentazione: la procedura lancia `Test` (workflow_dispatch) sul commit da fissare |
| S3 — una nuova configurazione senza pin non verrebbe fermata | `c18b9ab` | `tests/unit/plugin/fork-pin-scan.test.ts`: rosso con un file di prova tracciato che contiene la specifica senza pin, verde senza |
| S7 — `docs/security-model.md` MCP04 non cita pin e mbt | `ebb3732` | solo documentazione |
| I2 — controllo CI: nessun tag o ramo con il nome del pin | `d93c806` | `tests/unit/plugin/fork-pin-ref.test.ts` (3 test). `node scripts/ci/check-fork-pin-ref.mjs .` esce 1 con un tag locale `4556c9090f3e`, 0 senza (provato). Il job `test` lo lancia su `origin`. |

### Punti aperti, e perché

- **I2 — la regola sul repository.** Decisione del PO (17/12): regola su GitHub + controllo CI. Il
  controllo CI è in `d93c806` (vedi tabella). La regola del repository e la protezione di `main` le
  attiva il PO: passi esatti nella sezione «Passi per il PO» qui sotto.
- **S2 (proteggere `main`):** la attiva il PO (passo B sotto). **S6 (età di mbt 1.2.56):** scelta
  consapevole del PO (17/12): si tiene `mbt` 1.2.56, fissata esatta, anche se la versione è uscita da
  pochi giorni (14/12/2026) e il repository non ha una regola di attesa per le versioni nuove.
- **S4 — il pin resta un giro indietro** per costruzione; l'aggiornamento è manuale (procedura nella guida).
- **S5 — aggiornamento delle installazioni esistenti** e avvio dal marketplace dentro un client vero: non
  provati in questo ambiente.
- **Il test non controlla che il commit sia su `main`** (storia parziale in CI): controllo manuale nella
  procedura.
- Integrazione ed E2E non lanciati: servono credenziali SAP e non riguardano questa modifica.

## Passi per il PO (regola sui nomi e protezione di `main`)

Le fa il PO, con un account amministratore del repository. Nessuna sessione le ha eseguite.

**A. Vietare tag e rami con nome esadecimale (I2).** Due regole, una per i rami e una per i tag.

Dall'interfaccia: repository `Raistlin82/arc-1-fork` → **Settings** → nella colonna a sinistra, sotto
«Code, planning, and automation», **Rules → Rulesets** → **New ruleset** → **New branch ruleset**.
- Ruleset name: `no-hex-branch-names`; Enforcement status: **Active**; Bypass list: vuota.
- Target branches → **Add a target** → **Include all branches**.
- Restrictions → **Restrict branch names** → Requirement «must **not** match a given regex pattern» (se l'elenco offre solo «Must match», usare la via `gh` qui sotto, che ha `negate`),
  pattern `^[0-9a-fA-F]{7,40}$` → **Add** → **Create**.
Poi di nuovo **New ruleset** → **New tag ruleset**: nome `no-hex-tag-names`, Active, **Include all
tags**, Restrictions → **Restrict tag names** con lo stesso pattern → **Create**.

Oppure con `gh` (stesso effetto; `negate: true` = la regola fallisce quando il nome corrisponde):

```bash
gh api -X POST repos/Raistlin82/arc-1-fork/rulesets --input - <<'JSON'
{
  "name": "no-hex-branch-names",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~ALL"], "exclude": [] } },
  "rules": [
    { "type": "branch_name_pattern",
      "parameters": { "name": "no commit-like names", "negate": true, "operator": "regex",
                      "pattern": "^[0-9a-fA-F]{7,40}$" } }
  ]
}
JSON
gh api -X POST repos/Raistlin82/arc-1-fork/rulesets --input - <<'JSON'
{
  "name": "no-hex-tag-names",
  "target": "tag",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~ALL"], "exclude": [] } },
  "rules": [
    { "type": "tag_name_pattern",
      "parameters": { "name": "no commit-like names", "negate": true, "operator": "regex",
                      "pattern": "^[0-9a-fA-F]{7,40}$" } }
  ]
}
JSON
```

Da sapere: la documentazione GitHub non dice per quali piani sono disponibili le regole sui nomi
(«Restrict branch/tag names») in un repository personale. Se GitHub le rifiuta (opzione assente o
errore 422), resta il controllo CI di `d93c806`, che però segnala il problema solo alla CI successiva e
non impedisce la creazione. Alternativa senza regex: una regola «Restrict creations» con target
`refs/heads/[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*` (e la stessa per
`refs/tags/…`); la documentazione accetta le classi `[...]` ma non conferma gli intervalli: va provata.
Verifica: `gh api repos/Raistlin82/arc-1-fork/rulesets` elenca le due regole; un push di un tag
`git push origin <commit>:refs/tags/abcdef1234` deve essere rifiutato; se invece passa, la regola non è attiva: cancellare il tag (`git push origin :refs/tags/abcdef1234`) e ricontrollare.

**B. Proteggere `main` (S2).** Interfaccia: **Settings → Rules → Rulesets → New ruleset → New branch
ruleset**: nome `protect-main`, Active, Bypass list vuota (o il solo PO, se deve poter intervenire),
Target branches → **Include default branch**; Branch rules: **Restrict deletions**, **Block force
pushes**, **Require a pull request before merging** (approvazioni richieste: scelta del PO, `0` se
nessun altro revisore umano è disponibile, altrimenti `1`). Con `gh`:

```bash
gh api -X POST repos/Raistlin82/arc-1-fork/rulesets --input - <<'JSON'
{
  "name": "protect-main",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request",
      "parameters": { "dismiss_stale_reviews_on_push": true, "require_code_owner_review": false,
                      "require_last_push_approval": false, "required_approving_review_count": 1,
                      "required_review_thread_resolution": true } }
  ]
}
JSON
```

Con `bypass_actors` vuoto nemmeno un amministratore scavalca la regola: per poter intervenire in
emergenza il PO aggiunge sé stesso (`{"actor_type": "RepositoryRole", "actor_id": 5, "bypass_mode":
"always"}`; 5 è l'id del ruolo Admin negli esempi GitHub, da ricontrollare nell'interfaccia «Add bypass»).

## Gate su `d93c806`

Tutti con uscita 0: `npm run typecheck`, `npm run lint`, `npm run validate:policy`, `npm run build`,
`npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`, `npm test`
(488 file, 13.020 test verdi).

## Roadmap

Controllata (`docs_page/roadmap.md`): nessuna voce riguarda queste configurazioni. Nessun impatto.
