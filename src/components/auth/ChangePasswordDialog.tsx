import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, X } from 'lucide-react';
import { Button } from '@/components/ui/Primitives';
import { PASSWORD_POLICY_HINT, validatePasswordClient } from '@/lib/passwordPolicy';
import { apiFetch } from '@/services/api';
import { useAuthStore } from '@/store/useAuthStore';

/** Lets the signed-in user change their own password. Mount it to open it. */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const email = useAuthStore((s) => s.user?.email);
  const clearSession = useAuthStore((s) => s.clearSession);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = validatePasswordClient(next) ?? (next === repeat ? null : 'The two new passwords are not the same.');
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await apiFetch('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      // The server has ended every session of this user, this one included.
      clearSession({ reason: 'expired', message: 'Password changed. Please sign in with your new password.' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The password could not be changed.');
      setBusy(false);
    }
  };

  const field = (id: string, label: string, value: string, onChange: (v: string) => void, autoComplete: string) => (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-text-secondary">
        {label}
      </label>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        required
        maxLength={100}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-[44px] w-full rounded-control border border-border bg-bg-surface px-3 text-sm text-text"
      />
    </div>
  );

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-password-title"
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/50 p-4"
    >
      <form onSubmit={submit} className="w-full max-w-md space-y-3 rounded-card border border-border bg-bg-surface p-5 shadow-elevated">
        <div className="flex items-center justify-between">
          <h2 id="change-password-title" className="text-base font-semibold text-text">
            Change password
          </h2>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-2 text-text-muted hover:bg-bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
        {/* Tells password managers which login the new password belongs to. */}
        <input type="email" autoComplete="username" value={email ?? ''} readOnly hidden />
        {field('current-password', 'Current password', current, setCurrent, 'current-password')}
        {field('new-password', 'New password', next, setNext, 'new-password')}
        {field('repeat-password', 'New password again', repeat, setRepeat, 'new-password')}
        <p className="text-xs text-text-muted">{PASSWORD_POLICY_HINT} You will sign in again afterwards.</p>
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="flex min-h-[36px] items-center gap-2 text-xs font-medium text-primary"
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          {visible ? 'Hide passwords' : 'Show passwords'}
        </button>
        {error && (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-xs font-medium text-danger-fg">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving...' : 'Change password'}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
