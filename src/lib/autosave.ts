/**
 * Salvataggio automatico con stato osservabile. Indipendente da React per poterlo testare.
 * Confronto per identità: lo stato di React è immutabile, quindi "stesso oggetto" = "nessuna modifica".
 *  - update(): registra una modifica e programma il salvataggio (debounce)
 *  - flush(): salva subito (usato alla chiusura della pagina e quando la scheda va in background)
 *  - hasUnsaved(): true se esistono modifiche non ancora scritte (anche dopo un errore)
 * Se il salvataggio fallisce lo stato resta "error", le modifiche restano in attesa e si riprova da soli.
 */
export type SaveStatus = 'saved' | 'pending' | 'saving' | 'error';
export interface SaveStatusInfo { savedAt?: Date; error?: unknown }
export interface Autosaver<T> {
  update(value: T): void;
  setBaseline(value: T): void;
  flush(): Promise<void>;
  hasUnsaved(): boolean;
  dispose(): void;
}
export interface AutosaverOptions<T> {
  save: (value: T) => Promise<void>;
  onStatus: (status: SaveStatus, info: SaveStatusInfo) => void;
  debounceMs?: number;
  retryMs?: number;
}

export function createAutosaver<T>(options: AutosaverOptions<T>): Autosaver<T> {
  const debounceMs = options.debounceMs ?? 650;
  const retryMs = options.retryMs ?? 5000;
  let latest: { value: T } | null = null;
  let saved: { value: T } | null = null;
  let savedAt: Date | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let disposed = false;

  const unsaved = (): boolean => latest !== null && (saved === null || latest.value !== saved.value);
  const emit = (status: SaveStatus, info: SaveStatusInfo = {}): void => { if (!disposed) options.onStatus(status, info); };
  const clearTimer = (): void => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  const schedule = (ms: number): void => { clearTimer(); timer = setTimeout(() => { timer = null; void run(); }, ms); };

  function run(): Promise<void> {
    if (running) return running;
    running = (async () => {
      try {
        while (!disposed && unsaved()) {
          const snapshot = latest as { value: T };
          emit('saving');
          try {
            await options.save(snapshot.value);
          } catch (error) {
            emit('error', { error });
            schedule(retryMs);
            return;
          }
          saved = snapshot;
          savedAt = new Date();
        }
        emit('saved', { savedAt });
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    update(value) {
      latest = { value };
      if (!unsaved()) { clearTimer(); if (!running) emit('saved', { savedAt }); return; }
      if (!running) emit('pending');
      schedule(debounceMs);
    },
    setBaseline(value) {
      latest = { value };
      saved = { value };
      clearTimer();
      emit('saved', { savedAt });
    },
    async flush() { clearTimer(); await run(); },
    hasUnsaved: unsaved,
    dispose() { disposed = true; clearTimer(); },
  };
}
