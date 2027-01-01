# LineaFit — Trasferimento del Bike Fitting (Specifica Tecnica V4.0)

Applicazione web locale (React 18 + TypeScript + Vite) per trasferire il posizionamento di un atleta tra due biciclette usando esattamente quattro fotografie statiche (90° e 180° per Bici 1 e Bici 2). Nessuna analisi video, nessun server obbligatorio, nessuna API a pagamento.

## Avvio e build

```bash
npm install
npm run dev        # sviluppo locale
npm test           # suite di test automatici (Vitest)
npm run typecheck  # controllo TypeScript (tsc -b)
npm run build      # build di produzione in dist/
```

## Privacy e persistenza

- Tutti i dati (parametri, marker, calibrazioni, regolazioni, iterazioni e fotografie originali) vengono salvati localmente nel browser tramite **IndexedDB**.
- È disponibile **Esporta / Importa sessione** in formato `.lineafit.json` (con validazione completa prima della sostituzione).
- Le foto **non vengono mai inviate** a servizi esterni.
- Il modello di pose estimation (**MediaPipe Pose Landmarker lite**, ~5,8 MB) viene scaricato **solo su richiesta**, previa conferma dell'utente, ed eseguito interamente nel browser in modalità `IMAGE` (foto statiche).

## Algoritmi e assunzioni esplicite

1. **Sistema di riferimento (§5)**: origine nel centro del movimento centrale (`MC = (0, 0)`), `X` positivo verso l'anteriore della bici, `Y` positivo verso l'alto, coordinate in mm. Supporta bici rivolte sia a destra sia a sinistra, con rotazione di livellamento (`+` = parte anteriore più alta).
2. **Calibrazione ruota e Hough (§3)**: trasformata di Hough circolare guidata dal gradiente in TypeScript puro (`src/lib/wheelDetect.ts`), con filtro gaussiano, soppressione non-massimi, affinamento ai minimi quadrati (Kåsa) e selezione dell'anello esterno dello pneumatico. Segnala occlusioni parziali e affidabilità bassa; non sovrascrive mai valori manuali senza conferma.
3. **Marker anatomici (§4)**: riconoscimento opzionale con MediaPipe Pose Landmarker (`src/lib/poseDetect.ts`), filtrando i punti sotto la soglia di visibilità (`0.35`). I punti occlusi o mancanti non vengono inventati. Ogni marker è inseribile, trascinabile, rimovibile/segnabile come «non visibile» e accompagnato dalla definizione anatomica standard.
4. **Controlli geometrici di qualità (§2, §3, §11)**: `src/lib/checks.ts` verifica direzione e lunghezza della pedivella, plausibilità della scala, eventuale scorcio tra 90° e 180°, diametro effettivo obbligatorio (nessun fallback silenzioso sul nominale) e coerenza delle lunghezze apparenti dei segmenti tra le foto.
5. **Simulazione vincolata (§7)**: `src/lib/geometry.ts` mantiene fissa la posizione piede/pedale e preserva le lunghezze misurate di femore, tibia, busto, braccio e avambraccio tramite intersezione di circonferenze. Configurazioni impossibili vengono segnalate senza deformare i segmenti e sempre etichettate «simulate».
6. **Ottimizzazione (§8)**: minimizza la funzione obiettivo pesata `J` su entrambe le pose (90° e 180°), rispettando i limiti meccanici impostati, con regolazione manuale, valore di `J` iniziale/attuale e ripristino sia dello stato iniziale sia di quello ottimizzato.
7. **Verifica iterativa (§9, T07)**: consente di caricare nuove coppie di foto della Bici 2, calibrarle, modificarne i marker e confrontare i tre stati (`Bici 1`, `Bici 2 iniziale`, `Bici 2 corretta`) evidenziando miglioramenti e peggioramenti.

## Copertura criteri di accettazione (T01–T09)

| Test | Copertura |
|------|-----------|
| T01 | Scala indipendente per foto, allineamento su MC e PNG coerente (`src/lib/overlay.test.ts`) |
| T02 | Marker manuali, rimozione/non visibile, non sovrascrittura delle stime AI (`src/lib/poseDetect.test.ts`) |
| T03 | Ruote, ETRTO, diametro effettivo obbligatorio e pedivelle indipendenti (`src/lib/checks.test.ts`) |
| T04 | Pose 90° e 180° separate in tabelle, overlay ed export (`src/lib/geometry.test.ts`) |
| T05 | Simulazione vincolata che preserva le lunghezze segmentali (`src/lib/geometry.test.ts`) |
| T06 | Ottimizzazione globale con vincoli, `J`, pesi configurabili e avvisi (`src/lib/geometry.test.ts`) |
| T07 | Verifica post-regolazione a tre stati con modifica marker/calibrazione (`src/App.tsx`) |
| T08 | Export CSV, XLSX, PDF completo e PNG coerente; persistenza IndexedDB (`src/lib/storage.test.ts`) |
| T09 | Test automatici con geometrie note, specchiate, ruotate e raster sintetici (`src/lib/*.test.ts`) |

## Limiti noti

- **Misure 2D fotografiche**: prospettiva, differenza di piano tra ruota e articolazioni, distorsione ottica e rotazione del bacino non sono determinabili da una singola fotografia laterale.
- **HEIC/HEIF**: il formato viene riconosciuto e segnalato con istruzioni di conversione; i browser basati su Chromium non lo decodificano nativamente.
- **Collaudo su foto reali**: i test automatici (`T09`) utilizzano geometrie e immagini sintetiche; prima dell'uso pratico occorre validare le soglie di segnalazione su casi reali fotografati dal vivo.
- **Sessione singola per browser**: è possibile gestire più sessioni tramite i pulsanti **Esporta / Importa** `.lineafit.json`.
