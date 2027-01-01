import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutosaver, type SaveStatus } from './autosave';

interface Doc { n: number }
function setup(options: { failTimes?: number; saveMs?: number } = {}) {
  const saves: Doc[] = [];
  const statuses: SaveStatus[] = [];
  let failuresLeft = options.failTimes ?? 0;
  const autosaver = createAutosaver<Doc>({
    debounceMs: 650,
    retryMs: 5000,
    save: async (doc) => {
      if (options.saveMs) await new Promise((resolve) => setTimeout(resolve, options.saveMs));
      if (failuresLeft > 0) { failuresLeft -= 1; throw new Error('disco pieno'); }
      saves.push(doc);
    },
    onStatus: (status) => { if (statuses[statuses.length - 1] !== status) statuses.push(status); },
  });
  return { autosaver, saves, statuses };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('salvataggio automatico', () => {
  it('attende il debounce, poi salva una sola volta l\'ultima versione', async () => {
    const { autosaver, saves, statuses } = setup();
    autosaver.setBaseline({ n: 0 });
    autosaver.update({ n: 1 });
    autosaver.update({ n: 2 });
    autosaver.update({ n: 3 });
    expect(autosaver.hasUnsaved()).toBe(true);
    await vi.advanceTimersByTimeAsync(649);
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(saves).toEqual([{ n: 3 }]);
    expect(autosaver.hasUnsaved()).toBe(false);
    expect(statuses).toEqual(['saved', 'pending', 'saving', 'saved']);
  });

  it('flush salva subito, senza aspettare il debounce (chiusura pagina)', async () => {
    const { autosaver, saves } = setup();
    autosaver.setBaseline({ n: 0 });
    autosaver.update({ n: 1 });
    await autosaver.flush();
    expect(saves).toEqual([{ n: 1 }]);
    expect(autosaver.hasUnsaved()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves).toHaveLength(1); // nessun salvataggio doppio dal timer
  });

  it('una modifica arrivata durante un salvataggio viene salvata subito dopo', async () => {
    const { autosaver, saves } = setup({ saveMs: 300 });
    autosaver.setBaseline({ n: 0 });
    autosaver.update({ n: 1 });
    await vi.advanceTimersByTimeAsync(650); // parte il salvataggio di n=1
    autosaver.update({ n: 2 });             // arriva mentre salva
    expect(autosaver.hasUnsaved()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(saves.map((doc) => doc.n)).toEqual([1, 2]);
    expect(autosaver.hasUnsaved()).toBe(false);
  });

  it('dopo un errore le modifiche restano "non salvate", stato "error", e riprova da solo', async () => {
    const { autosaver, saves, statuses } = setup({ failTimes: 1 });
    autosaver.setBaseline({ n: 0 });
    autosaver.update({ n: 1 });
    await vi.advanceTimersByTimeAsync(650);
    expect(statuses[statuses.length - 1]).toBe('error');
    expect(autosaver.hasUnsaved()).toBe(true);
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves).toEqual([{ n: 1 }]);
    expect(statuses[statuses.length - 1]).toBe('saved');
    expect(autosaver.hasUnsaved()).toBe(false);
  });

  it('non segnala modifiche se lo stato coincide con quello già salvato', async () => {
    const { autosaver, saves } = setup();
    const doc = { n: 0 };
    autosaver.setBaseline(doc);
    autosaver.update(doc);
    expect(autosaver.hasUnsaved()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves).toHaveLength(0);
  });

  it('dispose annulla i salvataggi programmati', async () => {
    const { autosaver, saves } = setup();
    autosaver.setBaseline({ n: 0 });
    autosaver.update({ n: 1 });
    autosaver.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(saves).toHaveLength(0);
  });
});
