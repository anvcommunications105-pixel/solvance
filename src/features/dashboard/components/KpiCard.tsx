import { CalendarClock, CircleX, HandCoins, LucideIcon, PhoneIncoming } from 'lucide-react';
import { cn, formatCompactCurrency } from '@/lib/utils';
import { KpiCardData } from '@/types';

const THEME: Record<KpiCardData['key'], { Icon: LucideIcon; color: string; tint: string }> = {
  PTP: { Icon: HandCoins, color: 'var(--success-fg)', tint: 'var(--success-soft)' },
  CBK: { Icon: PhoneIncoming, color: 'var(--info-fg)', tint: 'var(--info-soft)' },
  BPTP: { Icon: CircleX, color: 'var(--danger-fg)', tint: 'var(--danger-soft)' },
  LPTP: { Icon: CalendarClock, color: 'var(--warning-fg)', tint: 'var(--warning-soft)' },
};

/** How many accounts have an outcome, and what they owe together. */
export function KpiCard({ data, active, onClick }: { data: KpiCardData; active: boolean; onClick: () => void }) {
  const { Icon, color, tint } = THEME[data.key];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex w-full flex-col rounded-card border border-border bg-bg-surface p-3.5 text-left shadow-soft transition-colors hover:border-primary/40 active:bg-bg-muted md:p-5',
        active && 'border-primary ring-1 ring-primary',
      )}
    >
      <span className="flex w-full items-center justify-between">
        <span style={{ backgroundColor: tint, color }} className="flex h-9 w-9 items-center justify-center rounded-xl md:h-10 md:w-10">
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <span style={{ color }} className="text-xs font-bold">
          {data.key}
        </span>
      </span>
      <span className="mt-2.5 text-[26px] font-bold leading-none tabular-nums text-text md:mt-4 md:text-3xl">
        {data.count.toLocaleString('en-IN')}
      </span>
      <span className="mt-1.5 text-[13px] font-medium text-text-secondary">{data.label}</span>
      <span className="mt-0.5 text-xs tabular-nums text-text-secondary">{formatCompactCurrency(data.amount)} overdue</span>
    </button>
  );
}
