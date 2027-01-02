import { useState } from 'react';
import { ChevronRight, Compass, Crown, KeyRound, LogOut, Moon, RotateCcw, Search, Sun, Monitor } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ChangePasswordDialog } from '@/components/auth/ChangePasswordDialog';
import { NAV_GROUPS, NavItem } from '@/components/layout/navConfig';
import { useTour } from '@/components/onboarding/TourProvider';
import { triggerHaptic } from '@/hooks/useAppMode';
import { useAuthStore } from '@/store/useAuthStore';
import { useUIStore } from '@/store/useUIStore';
import { AppearanceMode } from '@/styles/themes';
import { cn } from '@/lib/utils';
import { MobileBottomSheet } from './BottomSheet';

const rowClass = 'flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm font-medium text-text active:bg-bg-muted';

/** The full menu on phones: every screen of the sidebar, then the account settings. */
export function MorePage() {
  const [query, setQuery] = useState('');
  /** A menu item with several screens, shown in a sheet. */
  const [openItem, setOpenItem] = useState<NavItem | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const myPlan = useAuthStore((s) => s.myPlan);
  const logout = useAuthStore((s) => s.logout);
  const appearance = useUIStore((s) => s.appearance);
  const setAppearance = useUIStore((s) => s.setAppearance);
  const addToast = useUIStore((s) => s.addToast);
  const { toursDisabled, resetAllTours, toggleToursDisabled } = useTour();

  const userRole = user?.role;

  const canSeeItem = (item: NavItem) =>
    (!item.superAdminOnly || userRole === 'Super Admin') &&
    (!item.agencyAdminOnly || userRole === 'Agency Admin' || userRole === 'Admin') &&
    (!item.adminOrManagerOnly ||
      userRole === 'Super Admin' ||
      userRole === 'Agency Admin' ||
      userRole === 'Admin' ||
      userRole === 'Manager' ||
      user?.canUploadAndDelete !== false);

  const appearanceOptions: { id: AppearanceMode; label: string; Icon: typeof Sun }[] = [
    { id: 'light', label: 'Light', Icon: Sun },
    { id: 'dark', label: 'Dark', Icon: Moon },
    { id: 'system', label: 'System', Icon: Monitor },
  ];

  const groups = NAV_GROUPS.map((g) => ({ title: g.title, items: g.items.filter(canSeeItem) })).filter((g) => g.items.length > 0);
  const wanted = query.trim().toLowerCase();
  const matches = groups
    .flatMap((g) => g.items)
    .flatMap((item) => (item.children ?? [item]).map((entry) => ({ label: entry.label.replace(/^\d+ /, ''), path: entry.path, parent: item.label, Icon: item.icon })))
    .filter((entry) => `${entry.label} ${entry.parent}`.toLowerCase().includes(wanted));
  const go = (path: string) => {
    triggerHaptic();
    setOpenItem(null);
    navigate(path);
  };

  return (
    <div className="space-y-5 pb-2">
      {/* User & Plan Summary Card */}
      <div className="rounded-card border border-border bg-bg-surface p-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-base font-bold text-white">
            {user?.avatarInitials || 'SA'}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold text-text">{user?.name}</p>
            <p className="truncate text-xs text-text-secondary">
              {user?.role} • {user?.email}
            </p>
          </div>
        </div>
        {myPlan && (
          <div className="mt-3 flex items-center justify-between rounded-xl bg-primary-soft/60 px-3 py-2 text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-primary">
              <Crown className="h-3.5 w-3.5" />
              {myPlan.planName} Plan
            </span>
            <span className="text-text-secondary">
              {myPlan.usedSeats}/{myPlan.maxEmployeeSeats} seats • Renews {myPlan.endDate}
            </span>
          </div>
        )}
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the menu"
          aria-label="Search the menu"
          className="min-h-[48px] w-full rounded-full border border-border bg-bg-surface pl-10 pr-4 text-text"
        />
      </div>

      {wanted ? (
        <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-bg-surface">
          {matches.length === 0 && <p className="p-4 text-sm text-text-muted">No menu item has this name.</p>}
          {matches.map(({ label, path, parent, Icon }) => (
            <button key={path} type="button" onClick={() => go(path)} className={rowClass}>
              <span className="flex items-center gap-3">
                <Icon className="h-5 w-5 text-primary" strokeWidth={1.75} />
                <span>
                  {label}
                  {parent !== label && <span className="block text-xs font-normal text-text-muted">{parent}</span>}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 text-text-muted" />
            </button>
          ))}
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h2 className="mb-2 px-1 text-sm font-bold text-text">{group.title}</h2>
            <div className="grid grid-cols-4 gap-x-1 gap-y-3 rounded-card border border-border bg-bg-surface px-1.5 py-3.5">
              {group.items.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => {
                    if (!item.children) return go(item.path);
                    triggerHaptic();
                    setOpenItem(item);
                  }}
                  className="flex flex-col items-center gap-1.5 rounded-xl px-0.5 py-1 text-center active:bg-bg-muted"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary">
                    <item.icon className="h-[22px] w-[22px]" strokeWidth={1.75} />
                  </span>
                  <span className="text-[11px] font-medium leading-tight text-text">{item.label}</span>
                </button>
              ))}
            </div>
          </section>
        ))
      )}

      <MobileBottomSheet open={openItem !== null} onClose={() => setOpenItem(null)} title={openItem?.label ?? ''} snap="full">
        <div className="-mx-5 divide-y divide-border pb-4">
          {openItem?.children?.map((sub) => (
            <button key={sub.path} type="button" onClick={() => go(sub.path)} className={rowClass}>
              {sub.label.replace(/^\d+ /, '')}
              <ChevronRight className="h-4 w-4 text-text-muted" />
            </button>
          ))}
        </div>
      </MobileBottomSheet>

      {/* Appearance Selector */}
      <div className="space-y-2">
        <p className="px-1 text-sm font-bold text-text">
          Appearance
        </p>
        <div className="grid grid-cols-3 gap-1.5 rounded-card border border-border bg-bg-surface p-1.5">
          {appearanceOptions.map(({ id, label, Icon }) => {
            const active = appearance === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  triggerHaptic();
                  setAppearance(id);
                }}
                className={cn(
                  'flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors',
                  active ? 'bg-primary text-white shadow-xs' : 'text-text-secondary',
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Guided Tours */}
      {userRole !== 'Super Admin' && (
        <div className="space-y-2">
          <p className="px-1 text-sm font-bold text-text">
            Guided Tours
          </p>
          <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-bg-surface">
            <button
              type="button"
              onClick={() => {
                triggerHaptic();
                void resetAllTours();
                navigate('/');
                addToast({ title: 'All tours restarted', variant: 'success' });
              }}
              className="flex min-h-[48px] w-full items-center justify-between px-4 text-left text-sm font-medium text-text active:bg-bg-muted"
            >
              <span className="flex items-center gap-3">
                <RotateCcw className="h-4 w-4 text-primary" />
                Restart all tours
              </span>
              <ChevronRight className="h-4 w-4 text-text-muted" />
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHaptic();
                const next = !toursDisabled;
                void toggleToursDisabled(next);
                addToast({
                  title: next ? 'Auto-tours turned off' : 'Auto-tours turned on',
                  variant: 'default',
                });
              }}
              className="flex min-h-[48px] w-full items-center justify-between px-4 text-left text-sm font-medium text-text active:bg-bg-muted"
            >
              <span className="flex items-center gap-3">
                <Compass className="h-4 w-4 text-primary" />
                Auto-tours
              </span>
              <span className="rounded-full bg-bg-muted px-2.5 py-0.5 text-xs font-semibold text-text-secondary">
                {toursDisabled ? 'OFF' : 'ON'}
              </span>
            </button>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-card border border-border bg-bg-surface">
        <button
          type="button"
          onClick={() => {
            triggerHaptic();
            setChangingPassword(true);
          }}
          className={rowClass}
        >
          <span className="flex items-center gap-3">
            <KeyRound className="h-4 w-4 text-primary" />
            Change password
          </span>
          <ChevronRight className="h-4 w-4 text-text-muted" />
        </button>
      </div>
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}

      {/* Sign Out */}
      <button
        type="button"
        onClick={() => {
          triggerHaptic();
          logout();
          navigate('/login', { replace: true });
        }}
        className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-card border border-danger/30 bg-bg-surface text-sm font-semibold text-danger-fg active:scale-[0.98]"
      >
        <LogOut className="h-4 w-4" />
        Sign out
      </button>
    </div>
  );
}
