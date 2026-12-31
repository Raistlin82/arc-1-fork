# Nova ARC-1: dove si pubblica il pacchetto e come lo installa nova-install

> **Superato il 31/12/2026 (product owner: «Sì, prova interna»).** Il job non crea più la bozza di release: carica il `.mtar` in SAP
> Cloud Transport Management, nodo `ARC1_PROVA`. Il token GitHub non serve più. Lo script della bozza è stato tolto (resta nella storia, `acf82b922`). La procedura è nella guida di Nova WOLF, `docs/deploy/cicd-tms-nova-devops-2026-12-19.md`, §5.7.

Studio del 22/12/2026, per il PO. Decisioni prese: build unica in SAP Continuous Integration and Delivery (CI/CD), niente
TMS, niente deploy dalla pipeline; il 22/12 il PO ha scelto la **strada A** di questo foglio, scritta in
`scripts/ci/nova-draft-release.mjs` e `.sap_cid/config.yaml`. La bozza vera, con il token, non è ancora stata provata.

## Raccomandazione

**Il job di CI/CD costruisce il pacchetto e lo carica come bozza di release GitHub nella copia aziendale; una persona
controlla l'impronta e pubblica.** Nova WOLF tiene nel catalogo versione, commit e impronta sha256.

## Perché non basta CI/CD

La documentazione SAP descrive lo scarico del **solo log**, non del `.mtar`. Non dice in modo esplicito che lo scarico
del pacchetto non esiste: è un'assenza, da confermare guardando la prima build. In ogni caso build e log restano da 1 a
28 giorni (7 se non si cambia nulla), al massimo 99 build. Non è un posto da cui installare.

## Le strade

| | A. Release creata dal job SAP | B. Release creata da GitHub Actions nella copia |
|---|---|---|
| Che cosa si installa | il file costruito da SAP: una build sola | un secondo file, costruito da GitHub |
| Credenziale | token GitHub a grana fine, **solo** su `nova-arc-1`, *Contents: Read and write*, con scadenza; sta in CI/CD come *Secret Text* | nessuna da custodire: il token dura quanto il job |
| Punto debole | con quel token si possono anche scrivere rami e tag della copia | la build SAP diventa solo un controllo: non è quello che il PO ha deciso |

Due build dello stesso commit danno gli stessi file ma un archivio con **impronta diversa** (provato: cambiano le date
interne). Quindi l'impronta vale per un file solo, e B non può «ritrovare» quella di SAP. B resta la riserva se A non funziona.

**Se il token viene rubato:** nova-install rifiuta comunque un pacchetto con un'impronta diversa da quella del catalogo.
Per limitare il resto: `main` della copia protetto da un ruleset e *release immutability* accesa (dopo la pubblicazione
file e tag non si cambiano; vale solo per le release future). Lo script che carica non usa
`npm` e sta in uno stage separato da quello che esegue le dipendenze.

**Tag e mirror.** Il mirror porta nella copia solo `main` e i tag contenuti in `main`; non cancella e non forza. Un tag
portato dal mirror non crea una release. Se però la release usasse un nome come `v1.13.0` e lo stesso tag arrivasse poi dal
fork su un altro commit, la copia lo rifiuterebbe e il mirror resterebbe rosso. Perciò le release usano un nome che il fork
non usa mai: `nova-arc1-1.13.0-<12 cifre del commit>`. Il commit serve anche perché due commit possono avere la stessa versione.

## Disegno per nova-install

1. **Catalogo di WOLF**, accanto a `fork.commit` in `runtime/src/arc1-actions.json`:
   `fork.package = { version, commit, sha256, size }`; l'indirizzo si ricava da questi, sempre nella copia aziendale. Una prova
   è rossa se `package.commit` è diverso da `fork.commit`. Senza `package` tutto resta com'è oggi.
2. **Scarico** senza credenziali (la copia è pubblica), con un limite di peso; poi sha256 del file **prima** di ogni `cf deploy`.
3. **Esiti:**

| Caso | Che cosa fa |
|---|---|
| impronta giusta | installa quel file con l'estensione del cliente (`cf deploy <file> -e …`) |
| impronta o peso diversi | **si ferma**, non installa e non costruisce |
| pacchetto assente dal catalogo, o risposta 404 | avvisa e costruisce sul posto dal commit fissato, come oggi |
| rete assente o altro errore | si ferma e chiede di riprovare |

4. Resta il controllo finale di oggi: `/health` con la versione attesa e `NOVA_ARC1_COMMIT`.

**Che cosa si guadagna:** lo stesso file controllato da tutti i clienti, senza `npm` e `mbt` sul computer di chi installa.
Il tempo risparmiato è poco: qui installazione delle dipendenze e build durano meno di mezzo minuto.
**Che cosa non cambia:** le librerie non sono nel pacchetto. Le scarica Cloud Foundry durante l'installazione, alle versioni
del `package-lock.json` che sta nel pacchetto. L'impronta copre quindi il nostro codice e quell'elenco, non i file delle librerie.

## Come passa il token (documentazione SAP)

`credentialVariables` in uno stage mette il contenuto di una credenziale *Secret Text* in una variabile d'ambiente dei suoi
comandi. Il token è chiesto solo nello stage *Release*. Attenzione: nei job configurati nel repository SAP passa **alla build
tutte le credenziali del servizio**, se nel job non c'è una *Credential List*. La lista va quindi creata, in questo job e in
quello di Nova WOLF. La credenziale si chiama `novaarc1release`: solo lettere minuscole e cifre, perché le pagine SAP danno
regole diverse per i nomi.

Nella copia su cui lavora il job manca `.git`: lo script trova il commit confrontando i file, nei due versi, con gli ultimi 10
commit di `main` della copia. Non contano i file che crea la build e quelli che Jenkins toglie (`.gitignore` e simili). Se nessun
commit corrisponde, o se più commit con contenuto diverso non si distinguono, non crea la bozza. Due commit con gli stessi
identici file (una fusione che non cambia niente) valgono come uno: prende il più nuovo.

## Che cosa ha detto la build #3 (23/12/2026, senza token)

Dal log della build, letto dalla coordinatrice: verde, e lo stage *Release* parte anche senza deploy né TMS. Tre cose da
sistemare, corrette dopo:

- **Il pacchetto pesava 40 MB.** Il job scrive nella cartella in cui lavora `mbt` i suoi file: `piper` (il suo programma),
  `.mvn`, `.pipeline`, `output.json`, `telemetry`. Ora `mta.yaml` li esclude e il pacchetto torna a 2,5 MB. Le esclusioni sono per
  nome, quindi un file nuovo di SAP rientrerebbe: `prepare`, alla fine di *Build*, apre il pacchetto e si ferma se contiene altro
  che `bin/`, `dist/` e i pochi file previsti, o se supera 10 MiB (quattro volte il peso di oggi). `upload` lo ricontrolla.
- **La bozza non sarebbe nata:** quattro di quei nomi restano nella cartella di *Release* e non sono in nessun commit. Lo script
  ora non li conta, solo nella radice e con quel nome esatto.
- **Lo stage *Release* vede `dist`.** È atteso: SAP passa agli stage successivi il risultato della build. Lo script non legge
  `dist` e usa solo moduli di Node. `node_modules` invece non arriva; se un giorno comparisse, il log avvisa e il token va rivisto.

**Lo script che riceve il token è quello del commit:** il comando ne controlla l'impronta sha256, scritta in `.sap_cid/config.yaml`,
prima di avviarlo. Il log della build #3, letto dalla coordinatrice, mostra che anche il comando è quello del commit: SAP
legge `.sap_cid/config.yaml` dal checkout (16:55:49) e mette da parte i sorgenti una volta sola, nello stage *Init* (16:56:37),
prima che parta *Build* (16:56:38). *Release* parte in un container nuovo e riapre, in quest'ordine, `buildDescriptor`,
`buildResult`, `deployDescriptor`, `source` e `cloudcitransfer`. SAP non documenta questo ordine: se cambiasse, il controllo
dell'impronta resta. Chi cambia lo script aggiorna l'impronta; una prova lo ricorda. **Che cosa resta fuori:** il pacchetto nasce nello stage *Build*, dove girano le dipendenze di
sviluppo; il controllo guarda quali file contiene, non se il loro codice è stato alterato lì.

## Che cosa ha detto la build #4 (23/12/2026, senza token)

Rossa alla fine di *Build*: il controllo ha trovato nel pacchetto `url-log.json`, un altro file scritto dal job e mai visto prima.
Il controllo ha fatto il suo lavoro, ma escludere un nome alla volta costa una build per ogni nome. Ora:

- **Nel pacchetto entra solo un elenco chiuso.** `scripts/ci/stage-mta-server.mjs`, che `mbt` lancia da solo dopo la build, copia
  nella cartella `mta-server` i file dell'app (`dist/`, gli script di `bin/` e cinque file) e `mta.yaml` impacchetta solo quella
  (`path`). Un file estraneo, qualunque nome abbia, resta fuori. Vale uguale per il deploy a mano e per GitHub Actions:
  i comandi non cambiano. Chi aggiunge un file che serve all'app lo aggiunge lì e, se serve, nel controllo (`ALLOWED`).
- **Il controllo di `prepare` resta**, come seconda barriera.
- **Nello stage *Release*** un file o una cartella che il job scrive nella radice non ferma più la bozza, se sono vere tre cose:
  il nome non è nel commit; non è un file che `npm`, `tsc` o `mbt` leggono da soli (`.npmrc`, `npm-shrinkwrap.json`,
  `binding.gyp`, `tsconfig*`, `*.mtaext`…); `main` non l'ha mai avuto, chiesto alla storia su GitHub. Il log ne scrive i nomi. Un
  file in più dentro una cartella del repository, o uno che `main` ha avuto e cancellato, resta un errore: così un commit non
  si scambia per un altro.

## Da verificare ancora

- Che cosa succede se la credenziale non esiste. Finché contiene il testo `da-creare` lo script dice «BOZZA NON CREATA» e la build
  resta verde.
- Se il commit costruito non è più la cima di `main` e nel frattempo sono cambiati i workflow, GitHub chiede anche il permesso
  *Workflows* e la bozza fallisce. Si rilancia la build sulla cima; il permesso in più non si dà.

## Scansione malware: spenta

Per WOLF ha preso 44 minuti per tempi scaduti; con 10 ore ogni 30 giorni per due job, una dozzina di casi così finisce
il mese. Il pacchetto di Nova ARC-1 pesa 2,5 MB e contiene solo codice nostro compilato, senza librerie: la scansione
aggiunge poco. Si riaccende con una riga (`scan: true`).

## Fonti

SAP: [dati e conservazione](https://help.sap.com/docs/CONTINUOUS_DELIVERY/99c72101f7ee40d0b2deb4df72ba1ad3/ece763abc3fb4ca39c19f908978cb69c.html),
[esecuzione dei job](https://help.sap.com/docs/CONTINUOUS_DELIVERY/99c72101f7ee40d0b2deb4df72ba1ad3/db8521cc85924f78b7e92b1ea69fdf94.html),
[job nel repository](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/configure-a-cloud-foundry-environment-job-in-your-repository-bfe48a4.md),
[comandi](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/adding-additional-commands-to-stages-c05a252.md) e
[credenziali aggiuntive](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/adding-additional-credentials-to-stages-af2d1a2.md),
[elenco delle credenziali](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/configure-a-credential-list-907b44a.md).
GitHub: [release](https://docs.github.com/en/rest/releases/releases),
[release immutabili](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases).
