import React, { useEffect, useRef } from 'react';

// In-page replacements for native confirm/alert dialogs.
//
// Native dialogs are auto-dismissed by browser automation (and are easy
// to miss for humans), which made delete confirmations silently do
// nothing — the same failure PR #67 fixed for save errors with an
// in-page role="alert" banner. These components follow that pattern:
// everything renders in the DOM, so it is visible and clickable.

type ConfirmDialogProps = {
  // Rendered only while a confirmation is pending; pass null message to hide.
  message: string | null;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  // True while the confirmed action is running: buttons disable so the
  // action cannot be fired twice, and Cancel/Escape/overlay are inert.
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({
  message,
  title = 'Are you sure?',
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  busy = false,
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Latest callbacks without re-running the focus effect on every
  // parent render (callers pass inline arrows).
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // Focus Cancel on open (destructive action: Enter must not delete),
  // and let Escape cancel like a native confirm.
  useEffect(() => {
    if (message == null) return;
    cancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onCancelRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [message]);

  if (message == null) return null;

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-4"
      onClick={() => { if (!busy) onCancel(); }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby="confirm-dialog-message"
        className="bg-white rounded-xl shadow-xl p-6 max-w-md w-full"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="text-lg font-semibold text-gray-800 mb-2">{title}</h3>
        <p id="confirm-dialog-message" className="text-sm text-gray-600 mb-6">{message}</p>
        <div className="flex justify-end gap-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-4 py-2 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-red-600 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? 'Deleting...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

type InlineNoticeProps = {
  message: string | null;
  onDismiss: () => void;
};

// Dismissible in-page banner replacing the native alert dialog, same look as the
// PR #67 save-error banner in App.tsx.
export function InlineNotice({ message, onDismiss }: InlineNoticeProps) {
  if (message == null) return null;
  return (
    <div role="alert" className="flex items-start justify-between gap-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
      <span>{message}</span>
      <button type="button" onClick={onDismiss} className="font-semibold hover:underline flex-shrink-0">Dismiss</button>
    </div>
  );
}
