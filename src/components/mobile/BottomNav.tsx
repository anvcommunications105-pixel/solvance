import { useEffect, useState } from 'react';
import { CheckSquare, Home, Menu, Phone, Users } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { triggerHaptic } from '@/hooks/useAppMode';
import { cn } from '@/lib/utils';
import { useTelephonyStore } from '@/store/useTelephonyStore';

const TABS = [
  { label: 'Home', path: '/', Icon: Home },
  { label: 'Accounts', path: '/allocations', Icon: Users },
  { label: 'Tasks', path: '/tasks', Icon: CheckSquare },
  { label: 'Menu', path: '/more', Icon: Menu },
];

/** The on-screen keyboard makes the page much shorter. */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    let tallest = view.height;
    const onResize = () => {
      tallest = Math.max(tallest, view.height);
      setOpen(view.height < tallest - 150);
    };
    view.addEventListener('resize', onResize);
    return () => view.removeEventListener('resize', onResize);
  }, []);
  return open;
}

export function BottomNav() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const sipStatus = useTelephonyStore((s) => s.sipStatus);
  const setSoftphoneOpen = useTelephonyStore((s) => s.setSoftphoneOpen);
  const keyboardOpen = useKeyboardOpen();
  // Every other screen is opened from the menu.
  const active = TABS.find((t) => (t.path === '/' ? pathname === '/' || pathname.startsWith('/dashboard') : pathname.startsWith(t.path)))?.path ?? '/more';

  const tab = ({ label, path, Icon }: (typeof TABS)[number]) => (
    <button
      key={path}
      type="button"
      aria-current={active === path ? 'page' : undefined}
      onClick={() => {
        triggerHaptic();
        navigate(path);
      }}
      className={cn(
        'flex h-full flex-1 flex-col items-center justify-center gap-1 text-[11px]',
        active === path ? 'font-bold text-primary' : 'font-medium text-text-secondary',
      )}
    >
      <span className={cn('flex h-7 w-14 items-center justify-center rounded-full transition-colors', active === path && 'bg-primary-soft')}>
        <Icon className="h-5 w-5" strokeWidth={active === path ? 2.25 : 1.75} />
      </span>
      {label}
    </button>
  );

  if (keyboardOpen) return null;
  return (
    <nav
      aria-label="Primary"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bg-surface shadow-[0_-2px_12px_rgba(15,36,39,0.06)]"
    >
      <div className="flex h-[var(--nav-h)] items-stretch px-1">
        {TABS.slice(0, 2).map(tab)}
        <div className="flex w-[72px] shrink-0 justify-center">
          <button
            type="button"
            aria-label="Open dialer"
            onClick={() => {
              triggerHaptic(12);
              setSoftphoneOpen(true);
            }}
            className="relative -mt-5 flex h-[60px] w-[60px] items-center justify-center rounded-full border-4 border-bg-surface bg-primary text-white shadow-[0_6px_16px_rgba(13,148,136,0.4)] active:scale-95"
          >
            <Phone className="h-6 w-6" strokeWidth={2} />
            <span
              className={cn(
                'absolute right-0.5 top-0.5 h-3 w-3 rounded-full border-2 border-bg-surface',
                sipStatus === 'registered' ? 'bg-[var(--ptp)]' : sipStatus === 'error' ? 'bg-red-500' : 'bg-amber-400',
              )}
            />
          </button>
        </div>
        {TABS.slice(2).map(tab)}
      </div>
    </nav>
  );
}
