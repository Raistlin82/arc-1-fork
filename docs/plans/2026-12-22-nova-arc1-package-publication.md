# Nova ARC-1: dove si pubblica il pacchetto e come lo installa nova-install

Studio del 22/12/2026, per il PO. Decisione già presa: build unica in SAP Continuous Integration and Delivery (CI/CD),
niente TMS, niente deploy dalla pipeline. Questo foglio decide solo **dove sta il `.mtar`**. Il codice si scrive dopo la risposta.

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
file e tag non si cambiano; vale solo per le release future). Lo script che carica non lancia `npm` e sta in uno stage
separato da quello che esegue le dipendenze, così queste non vedono il token.

**Tag e mirror.** Il mirror porta nella copia solo `main` e i tag contenuti in `main`; non cancella e non forza. Un tag
portato dal mirror non crea una release. Se però la release usasse un nome come `v1.13.0` e lo stesso tag arrivasse poi dal
fork su un altro commit, la copia lo rifiuterebbe e il mirror resterebbe rosso. Perciò le release usano un nome che il fork
non usa mai: `nova-arc1-1.13.0-<12 cifre del commit>`. Il commit serve anche perché due commit possono avere la stessa versione.

## Disegno per nova-install

1. **Catalogo di WOLF**, accanto a `fork.commit` in `runtime/src/arc1-actions.json`:
   `fork.package = { version, commit, file, url, sha256, size }`. Una prova è rossa se `package.commit` è diverso da `fork.commit`.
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

## Da verificare al primo giro

- Se lo stage *Release* accetta solo un comando aggiuntivo, senza deploy né TMS, e se vede il `.mtar` (SAP prevede la
  cartella `cloudcitransfer` per passare file fra stage). Se no: strada B, dopo un nuovo sì del PO.
- Se il commit costruito non è più la cima di `main` e nel frattempo sono cambiati i workflow, GitHub chiede anche il permesso
  *Workflows*. Si evita creando la release subito dopo la build; il permesso in più non si dà.
- `check:sizes` usa `git`: se nell'ambiente di SAP manca la cartella `.git`, il job si ferma lì.

## Scansione malware: spenta

Per WOLF ha preso 44 minuti per tempi scaduti; con 10 ore ogni 30 giorni per due job, una dozzina di casi così finisce
il mese. Il pacchetto di Nova ARC-1 pesa 2,5 MB e contiene solo codice nostro compilato, senza librerie: la scansione
aggiunge poco. Si riaccende con una riga (`scan: true`).

## Fonti

SAP: [dati e conservazione](https://help.sap.com/docs/CONTINUOUS_DELIVERY/99c72101f7ee40d0b2deb4df72ba1ad3/ece763abc3fb4ca39c19f908978cb69c.html),
[esecuzione dei job](https://help.sap.com/docs/CONTINUOUS_DELIVERY/99c72101f7ee40d0b2deb4df72ba1ad3/db8521cc85924f78b7e92b1ea69fdf94.html),
[job nel repository](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/configure-a-cloud-foundry-environment-job-in-your-repository-bfe48a4.md),
[comandi](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/adding-additional-commands-to-stages-c05a252.md) e
[credenziali aggiuntive](https://github.com/SAP-docs/btp-continuous-integration-and-delivery/blob/main/docs/cicd/adding-additional-credentials-to-stages-af2d1a2.md).
GitHub: [release](https://docs.github.com/en/rest/releases/releases),
[release immutabili](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases).
