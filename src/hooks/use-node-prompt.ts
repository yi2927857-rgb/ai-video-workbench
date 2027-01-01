import { useEffect, useRef, useState } from 'react';

/** Keep keystrokes and IME composition inside one node; publish only settled text. */
export function useNodePrompt(value: string, onCommit: (next: string) => void, delay = 450, onDirtyChange?: (dirty: boolean) => void) {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const propRef = useRef(value);
  const committedRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const composingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(onCommit);
  const dirtyChangeRef = useRef(onDirtyChange);
  commitRef.current = onCommit;
  dirtyChangeRef.current = onDirtyChange;

  if (value !== propRef.current) {
    propRef.current = value;
    if (committedRef.current === value) committedRef.current = null;
    else if (!dirtyRef.current && !composingRef.current) {
      draftRef.current = value;
      setDraft(value);
    }
  }

  const clearTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  const flush = (explicit?: string) => {
    clearTimer();
    if (composingRef.current && explicit === undefined) return;
    const next = explicit ?? draftRef.current;
    if (explicit !== undefined) {
      draftRef.current = next;
      setDraft(next);
    }
    if (!dirtyRef.current && next === propRef.current) return;
    if (dirtyRef.current) dirtyChangeRef.current?.(false);
    dirtyRef.current = false;
    if (next !== propRef.current) {
      committedRef.current = next;
      commitRef.current(next);
    }
  };
  const schedule = () => {
    clearTimer();
    if (!composingRef.current) timerRef.current = setTimeout(() => flush(), delay);
  };
  const update = (next: string) => {
    if (next === draftRef.current) {
      // IME may emit the final value twice. End-of-composition must still
      // schedule an existing dirty draft, but never invent a new dirty edit.
      if (dirtyRef.current) schedule();
      return;
    }
    draftRef.current = next;
    if (!dirtyRef.current) dirtyChangeRef.current?.(true);
    dirtyRef.current = true;
    setDraft(next);
    schedule();
  };
  const onCompositionStart = () => { composingRef.current = true; clearTimer(); };
  const onCompositionEnd = (next: string) => {
    composingRef.current = false;
    update(next);
  };

  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(draftRef.current), []);
  return { draft, update, flush, composingRef, onCompositionStart, onCompositionEnd };
}
