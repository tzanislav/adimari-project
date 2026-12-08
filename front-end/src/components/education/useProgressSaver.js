import { useCallback, useEffect, useRef } from 'react';
import { educationApi } from '../../utils/education';

// Sends one save at a time and only keeps the newest position while waiting.
export function useProgressSaver(itemId, onSaved) {
  const state = useRef({ pending: null, sending: false, lastPosition: null });
  const onSavedRef = useRef(onSaved);
  useEffect(() => { onSavedRef.current = onSaved; }, [onSaved]);

  return useCallback(async (position, total) => {
    const current = state.current;
    if (!Number.isFinite(total) || total <= 0 || current.lastPosition === position) return;
    current.lastPosition = position;
    current.pending = { position, total };
    if (current.sending) return;

    current.sending = true;
    while (current.pending) {
      const body = current.pending;
      current.pending = null;
      try {
        // keepalive lets the last save finish while the page is closing.
        const result = await educationApi(`/items/${itemId}/progress`, { method: 'PUT', body, keepalive: true });
        onSavedRef.current?.(itemId, { ...body, finished: result.finished });
      } catch {
        // The next save carries a newer position, so a lost one does not matter.
        current.lastPosition = null;
      }
    }
    current.sending = false;
  }, [itemId]);
}
