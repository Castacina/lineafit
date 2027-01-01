# Project memory

## Product intent & audience

- Tool specificato in un contratto (specifica "V4.0"): applicazione di analisi fotografica per misurazioni con marker/calibrazione, ottimizzazione, verifica iterativa, salvataggio ed esportazioni (CSV, XLSX, PDF, PNG).
- Destinata a uso professionale; workflow guidato: caricamento foto → calibrazione → marker → misure → confronto → ottimizzazione → esportazione.

## Brand personality & voice

- Tono affidabile e trasparente: le stime automatiche devono essere sempre etichettate come tali, mai presentate come misurazioni confermate.

## Visual design & UX direction

- Correggibilità manuale obbligatoria dei marker quando la confidenza del riconoscimento è insufficiente.
- Messaggi chiari per formati non supportati (es. HEIC) con istruzioni di conversione.
- Valori configurabili (tolleranze, pesi, limiti meccanici) con predefiniti esplicitamente indicati come configurazione.

## Decisions, constraints & rationale

- Priorità dichiarate: affidabilità, privacy, architettura.
- Preferenza per elaborazione locale nel browser (nessun invio foto a servizi esterni) in attesa di conferma.
- Nessuna modifica al progetto finché le domande di chiarimento non ricevono risposta.
- Se richiesto accesso con account: mantenere requisiti di autenticazione e riferimenti a storage sicuro; mai memorizzare credenziali o codici di recupero.
- Test T09 di validazione: possibile uso di set sintetico esplicitamente marcato come demo.

## Open questions & assumptions

- Riconoscimento marker: automatico in-browser vs servizio cloud? Assunzione prudenziale: riconoscimento assistito + correzione manuale obbligatoria.
- Perimetro prima versione: spec completa V4.0 o MVP (caricamento, calibrazione, marker, misure, confronto)?
- Sessioni: account personali/privati o uso senza registrazione?
- Politica di conservazione/eliminazione definitiva delle fotografie.
- HEIC: conversione in-browser vs messaggio di istruzioni.
- Formati di esportazione prioritari; PDF scaricabile o firmato.
- Valori iniziali per tolleranze, pesi e limiti meccanici; immagini/geometrie di riferimento per T09.
- Testo del contratto/specifica V4.0 non ancora condiviso esplicitamente nel progetto.