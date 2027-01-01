import { useCallback, useLayoutEffect, useRef } from 'react';

/** Preserve the native edit position across controlled-value commits without fighting mouse drag selection. */
export function useStableTextarea(value: string, isComposing?: () => boolean) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const prevValueRef = useRef(value);
  const pointerSelectingRef = useRef(false);
  const edit = useRef<{ value: string; start: number; end: number; direction: 'forward' | 'backward' | 'none'; top: number; left: number } | null>(null);
  const pending = useRef<{ value: string; caret: number; top: number; left: number } | null>(null);
  const queueSelection = useCallback((nextValue: string, caret: number, top = 0, left = 0) => {
    pending.current = { value: nextValue, caret, top, left };
  }, []);
  const capture = (input: HTMLTextAreaElement) => {
    edit.current = { value: input.value, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection, top: input.scrollTop, left: input.scrollLeft };
  };
  const beginPointerSelect = useCallback(() => {
    pointerSelectingRef.current = true;
    const end = () => {
      pointerSelectingRef.current = false;
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  }, []);
  useLayoutEffect(() => {
    const valueChanged = prevValueRef.current !== value;
    prevValueRef.current = value;
    const input = ref.current;
    const requested = pending.current;
    if (input && requested?.value === value && !isComposing?.()) {
      pending.current = null;
      input.focus({ preventScroll: true }); input.setSelectionRange(requested.caret, requested.caret);
      input.scrollTop = requested.top; input.scrollLeft = requested.left; capture(input);
      return;
    }
    if (!valueChanged || pointerSelectingRef.current) return;
    const saved = edit.current;
    if (!input || !saved || saved.value !== value || document.activeElement !== input || isComposing?.()) return;
    if (input.selectionStart !== saved.start || input.selectionEnd !== saved.end) input.setSelectionRange(saved.start, saved.end, saved.direction);
    if (input.scrollTop !== saved.top) input.scrollTop = saved.top;
    if (input.scrollLeft !== saved.left) input.scrollLeft = saved.left;
  });
  return { ref, capture, queueSelection, beginPointerSelect };
}
