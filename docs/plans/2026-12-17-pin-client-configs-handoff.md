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

- **Commit da verificare:** `0453ed9`. Il commit successivo aggiunge solo l'aggiornamento di questo
  documento.
- **Quinta verifica (fork):** `docs/audit/2026-12-18-verifica-fork-5.md` sul ramo
  `verifica/fork-5-2026-12-18` (`481c8ba`), verificato a `40466c8`: ramo pronto per `main`, un SEGUITO
  (B-S3), corretto in `0453ed9`.
- **Quarta verifica (fork):** `docs/audit/2026-12-17-verifica-fork-4.md` sul ramo
  `verifica/fork-4-2026-12-17` (`f9c4125`), verificato a `5661aeb`: 1 BLOCCANTE (B-B1), 1 SEGUITO (B-S2),
  entrambi corretti. **Errore mio, corretto:** il passaggio dichiarava «13.045 test verdi» a `62a251f`, ma
  quel `npm test` era stato lanciato prima che `fork-pin-scan-variants.test.ts` fosse tracciato da git;
  sul ramo `npm test` era rosso (1 su 13.045). Da ora il numero viene da un `npm test` lanciato **dopo** il
  commit, su un albero pulito.
- **Terza verifica (fork):** `docs/audit/2026-12-17-verifica-fork-3.md` sul ramo
  `verifica/fork-3-2026-12-17` (`938a1df`), verificato a `0b3da4f`: 1 IMPORTANTE (B-I1), 1 SEGUITO (B-S1),
  entrambi corretti (vedi tabella).
- **Prima verifica:** `docs/audit/2026-12-17-verifica-pin-client-configs.md` sul ramo
  `verifica/pin-client-configs-2026-12-17`, verificato a `287b683`: 2 IMPORTANTI, 7 SEGUITI.

### Punti della verifica corretti

| Punto | Commit | Test (rosso prima, verde dopo) |
|---|---|---|
| I1 — job CI `mta-validate`: `ln -s` su `node_modules/.bin/mbt` già creato, e mbt 1.2.51 contro 1.2.56 | `0206a41` | `tests/unit/audit/pin-ci-coherence.test.ts` (prova della verifica, copiata) e `tests/unit/server/mbt-pin.test.ts` «the mta-validate CI job uses the pinned mbt»: 4 rossi sul job vecchio. Il job ora controlla solo che `npx --no-install mbt --version` sia la versione di `package.json`; rifatto in locale in una copia pulita: `npm ci --ignore-scripts`, il passo e `npm run btp:validate` escono 0. |
| S1 — «CI verde» del commit fissato non verificabile | `ebb3732` | solo documentazione: la procedura lancia `Test` (workflow_dispatch) sul commit da fissare |
| S3 — una nuova configurazione senza pin non verrebbe fermata | `c18b9ab` | `tests/unit/plugin/fork-pin-scan.test.ts`: rosso con un file di prova tracciato che contiene la specifica senza pin, verde senza |
| S7 — `docs/security-model.md` MCP04 non cita pin e mbt | `ebb3732` | solo documentazione |
| B-S3 (quinta verifica) — un nome di ramo che comincia con il pin (`#<pin>-evil`, `_x`, `.x`, `/x`, `tarball/<pin>-x`) passava come fissato | `0453ed9` | `tests/unit/audit/fork-pin-spec.verifica5.test.ts` (prova della verifica): 5 rossi prima, verdi dopo. Il pin ora deve chiudere la specifica (apice, spazio, `::`, delimitatore o fine del testo) |
| B-B1 (quarta verifica) — `npm test` rosso: il commento di `fork-pin-scan-variants.test.ts` conteneva la grafia del fork senza pin | `26ea847` | `fork-pin-scan.test.ts` «no tracked non-Markdown file…»: rosso su `5661aeb` (provato), verde dopo |
| B-S2 (quarta verifica) — `…/tree/<ref>`, asset di release e `blob?raw=true` passavano il rilevatore | `0c0fbd0` | `tests/unit/audit/fork-pin-spec.verifica4.test.ts` (prova della verifica): 4 rossi con il rilevatore vecchio, verdi dopo; `fork-pin-scan.test.ts`: 4 grafie in più rifiutate. Fuori dal Markdown il fork si accetta solo come `#<12 hex>` (anche dopo `.git`) o `/tarball|zipball/<12 hex>` |
| B-I1 (terza verifica) — MCP04 e guida non dicevano che il pin si cambia su `main` con un push diretto senza revisione (e che `protect-main` non lo impedirebbe), né che il controllo dei ref gira solo su PR e avvio manuale | `62a251f` | `tests/unit/audit/pin-residual-risk-docs.test.ts` (prova della verifica): 4 rossi prima, verdi dopo |
| B-S1 (terza verifica) — la guardia S3 riconosceva una sola grafia | `7d236bd` | `tests/unit/audit/fork-pin-scan-variants.test.ts` (prova della verifica, ora importa il rilevatore condiviso `scripts/ci/fork-pin-spec.mjs`): 4 rossi sulla guardia vecchia, verdi dopo; `fork-pin-scan.test.ts` con 10 grafie rifiutate e 7 accettate |
| I2 — controllo CI: nessun tag o ramo con il nome del pin | `d93c806` | `tests/unit/plugin/fork-pin-ref.test.ts` (3 test). `node scripts/ci/check-fork-pin-ref.mjs .` esce 1 con un tag locale `4556c9090f3e`, 0 senza (provato). Il job `test` lo lancia su `origin`. |

### Punti aperti, e perché

- **I2 e S2 — regole su GitHub non attive (rischio basso accettato).** Decisione del PO (17/12, 20:20
  UTC): le tre regole (`no-hex-branch-names`, `no-hex-tag-names`, `protect-main`) per ora **non** si
  attivano, perché oggi sul fork scrivono solo il PO e le sessioni Claude. Resta il controllo CI di
  `d93c806`, che **segnala** un tag o ramo con il nome del pin alla CI successiva ma **non impedisce**
  di crearlo; e `main` resta senza protezione da cancellazione e force push. I passi sono pronti nella
  sezione «Passi per il PO», per quando il PO vorrà attivarle. Il controllo CI gira solo sulle PR verso
  `main` e sull'avvio manuale; chi può scrivere sul fork può cambiare il pin su `main` con un push diretto
  senza revisione, e nessun controllo lo vede. Decisione del PO (17/12, 21:20 UTC): il controllo resta
  com'è, solo sulle pull request verso `main` e sull'avvio manuale; niente push, niente orario.
- **S6 (età di mbt 1.2.56):** scelta
  consapevole del PO (17/12): si tiene `mbt` 1.2.56, fissata esatta, anche se la versione è uscita da
  pochi giorni (14/12/2026) e il repository non ha una regola di attesa per le versioni nuove.
- **S4 — il pin resta un giro indietro** per costruzione; l'aggiornamento è manuale (procedura nella guida).
- **S5 — aggiornamento delle installazioni esistenti** e avvio dal marketplace dentro un client vero: non
  provati in questo ambiente.
- **Il test non controlla che il commit sia su `main`** (storia parziale in CI): controllo manuale nella
  procedura.
- Integrazione ed E2E non lanciati: servono credenziali SAP e non riguardano questa modifica.

## Passi per il PO (regola sui nomi e protezione di `main`)

**Non attive (decisione del PO del 17/12, rischio basso accettato).** Pronte per quando il PO vorrà
attivarle; le fa il PO, con un account amministratore del repository. Nessuna sessione le ha eseguite.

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
ruleset**: nome `protect-main`, Enforcement status **Active**, Bypass list vuota, Target branches →
**Add a target** → **Include default branch**; Branch rules: solo **Restrict deletions** e **Block force
pushes** → **Create**. Nessun «Require a pull request» (decisione del PO, 17/12): i giri su `main`
restano senza PR, con il via del PO. Con `gh`:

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
    { "type": "non_fast_forward" }
  ]
}
JSON
```

Con `bypass_actors` vuoto nemmeno un amministratore può cancellare `main` o riscriverne la storia
(force push); i push normali su `main` restano possibili.

## Gate su `0453ed9`

Tutti con uscita 0: `npm run typecheck`, `npm run lint`, `npm run validate:policy`, `npm run build`,
`npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`, `npm test`
(492 file, 13.070 test verdi; uscita 0; lanciato dopo il commit, albero pulito).

## Roadmap

Controllata (`docs_page/roadmap.md`): nessuna voce riguarda queste configurazioni. Nessun impatto.
