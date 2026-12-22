# Verifica GHSA-r7hv-jxhp-8xh8 — ramo fix/ghsa-r7hv-path (2026-12-22)

**Esito: PRONTO**

- Ramo verificato: `fix/ghsa-r7hv-path` @ `7ce657a2de0ee6b93b7062a6df5592dd2a8c17b4` (da `main` 863ac0f8; 2 commit, 20 file).
- Solo mock (undici via `tests/helpers/mock-fetch.ts`), nessun sistema SAP.

## Difetti

**BLOCCANTE:** nessuno. **IMPORTANTE:** nessuno.

**SEGUITO**

1. `SAPManage objectUri` con frammento (`…/source/main#start=1,0`) o con spazi intorno viene ora rifiutato dallo schema
   (il gestore fa `trim()` dopo). Su main il frammento finiva comunque nel corpo/URL apireleases e non funzionava davvero;
   gli spazi invece venivano tolti. Possibile piccola comodità: `trim()` prima del `refine`.
2. `ctx.http` scritture: `isAdtPath` decodifica ma non risolve i `..` dopo la decodifica, quindi
   `/sap/opu/odata/x%2F..%2F..%2Fbc%2Fadt%2Fx` arriva a SAP. Sicuro solo perché SAP non tratta `%2F` come separatore
   (verificato su 7.58/8.16, commento in `assertODataPerfUrl`). Preesistente, non introdotto dal ramo.
3. `ctx.client.getObjectMetadata` / `getSourceAtObjectUrl` non impongono il prefisso `/sap/bc/adt/` (es. `/sap/opu/odata/...`).
   Nessuna escalation: `ctx.http.get` legge già ogni percorso dello stesso host con lo stesso gate. Difesa in profondità.
4. Valori a doppia codifica (`%252e%252e`) escono come un solo segmento letterale: sicuri salvo un proxy che decodifichi due volte.

## Cosa ho provato

- **Rosso/verde:** i 7 file di test del diff con `src/` di main (diff `src` applicato con `git apply -R`): 52 casi rossi;
  sul ramo 574/574 verdi.
- **Sonde ostili** (`../`, `.`, `%2e%2e`, `%2E%2E`, `%2e.`, `..%2F`, `..%2f`, `%252e%252e`, `%252F..%252F`, `%09`, `%0a`,
  tab e a capo grezzi, backslash, `/sap/opu/...` assoluto, `//host`, `http://host`, `?`, `%23`) su: SAPDiagnose dumps/traces `id`,
  SAPRead PROG/CLAS/DDLS/TABL `name`, SAPRead CHANGED_AT, SAPManage `objectUri`, `ctx.http` get/post, `ctx.client` getClass e
  getObjectMetadata. In tutti i casi l'URL uscito resta sotto il percorso ADT previsto (o la richiesta è rifiutata prima di
  partire); nessun cambio di host; nessuna query aggiunta da id/nomi.
- **Usi normali** (passano): id di dump reale con `%20` e con spazi grezzi (stesso URL), `/NS/CL_NOME` in SAPRead e CHANGED_AT,
  `objectUri` con `%2fns%2f` e con `?version=active`, OData `Items('A%2FB')?$filter=…'..'`, segmento `...`, POST OData.
- **Estensioni nova-\*** e superfici plugin: `tests/unit/extensions`, `tests/unit/plugin`, safe-http-client: 551 verdi, 1 rosso
  (fork-pin-scan, vedi sotto).
- **Controlli progetto** (dopo `npm ci`): `typecheck`, `lint`, `build`, `validate:policy`, `check:sizes` verdi;
  `npm test` 13362 verdi, 1 rosso.
- **Unico rosso:** `tests/unit/plugin/fork-pin-scan.test.ts` («no tracked non-Markdown file starts the fork without a pin»,
  `.github/workflows/main.yml`), identico su main 863ac0f8.
