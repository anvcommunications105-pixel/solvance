import { useState } from 'react';
import { ArrowLeft, Bell, Search } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { NAV_GROUPS } from '@/components/layout/navConfig';
import { useRealtimeStore } from '@/store/useRealtimeStore';
import { apiFetch } from '@/services/api';
import { NotificationItem } from '@/types';
import { formatTimeAgo, cn } from '@/lib/utils';
import { triggerHaptic } from '@/hooks/useAppMode';
import { MobileBottomSheet } from './BottomSheet';

const EXTRA_TITLES: Record<string, string> = {
  '/': 'Home',
  '/more': 'Menu',
  '/dashboard/accounts': 'Filtered accounts',
  '/allocations': 'Accounts',
};

const ROOT_PATHS = new Set(['/', '/allocations', '/tasks', '/more']);

/** The name of a screen, as the menu shows it. */
function titleOf(pathname: string): string {
  if (EXTRA_TITLES[pathname]) return EXTRA_TITLES[pathname];
  const items = NAV_GROUPS.flatMap((g) => g.items);
  const entry =
    items.find((i) => i.path === pathname) ??
    items.flatMap((i) => i.children ?? []).find((c) => c.path === pathname) ??
    items.find((i) => i.path !== '/' && pathname.startsWith(`${i.path}/`));
  // History entries are numbered, such as "02 Call History".
  return entry?.label.replace(/^\d+ /, '') ?? 'Solvance';
}

export function MobileHeader() {
  const location = useLocation();
  const navigate = useNavigate();
  const badgeCounts = useRealtimeStore((s) => s.badgeCounts);
  const setBadgeCounts = useRealtimeStore((s) => s.setBadgeCounts);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const isRoot = ROOT_PATHS.has(location.pathname);

  const openNotifications = async () => {
    triggerHaptic();
    setNotifOpen(true);
    try {
      const res = await apiFetch<{
        notifications: NotificationItem[];
        badgeCounts: typeof badgeCounts;
      }>('/topbar/panels');
      setNotifications(res.notifications || []);
      setBadgeCounts(res.badgeCounts);
    } catch {
      // ignore
    }
  };

  return (
    <>
      <header
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
        className="sticky top-0 z-30 bg-navy-900 text-white shadow-[0_2px_8px_rgba(11,42,47,0.25)]"
      >
        <div className="flex h-14 items-center gap-1 pl-2 pr-1.5">
          {isRoot ? (
            <img src="/brand/solvance-icon.svg" alt="" className="ml-1.5 mr-1.5 h-8 w-8 rounded-lg" />
          ) : (
            <button
              type="button"
              aria-label="Go back"
              onClick={() => {
                triggerHaptic();
                // Opened from a link or the home screen, there is no earlier screen to go back to.
                if (location.key === 'default') navigate('/more');
                else navigate(-1);
              }}
              className="flex h-11 w-11 items-center justify-center rounded-full active:bg-white/10"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <h1 className="min-w-0 flex-1 truncate text-[18px] font-semibold">{titleOf(location.pathname)}</h1>
          <div id="app-bar-actions" className="flex" />
          <button
            type="button"
            aria-label="Search accounts"
            onClick={() => {
              triggerHaptic();
              navigate('/search-ac');
            }}
            className="flex h-11 w-11 items-center justify-center rounded-full active:bg-white/10"
          >
            <Search className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label="Notifications"
            onClick={() => void openNotifications()}
            className="relative flex h-11 w-11 items-center justify-center rounded-full active:bg-white/10"
          >
            <Bell className="h-5 w-5" />
            {badgeCounts.notifications > 0 && (
              <span className="absolute right-2.5 top-2.5 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-navy-900" />
            )}
          </button>
        </div>
      </header>

      <MobileBottomSheet
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        title="Notifications"
      >
        <div className="space-y-2 pb-4">
          {notifications.length === 0 ? (
            <p className="py-6 text-center text-sm text-text-muted">
              You&apos;re all caught up — no notifications.
            </p>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                className={cn(
                  'rounded-2xl border p-3.5 text-sm',
                  n.read ? 'border-border bg-bg/50 opacity-75' : 'border-primary/30 bg-primary-soft/40',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-text">{n.title}</p>
                  <span className="shrink-0 text-[11px] text-text-muted">
                    {formatTimeAgo(n.createdAt)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-text-secondary">{n.message}</p>
              </div>
            ))
          )}
        </div>
      </MobileBottomSheet>
    </>
  );
}
