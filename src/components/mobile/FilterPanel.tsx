import { ReactNode, useState } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { useAppMode } from '@/hooks/useAppMode';
import { cn } from '@/lib/utils';

/** Keeps filters folded on phones, so the results are visible first. On larger screens it changes nothing. */
export function FilterPanel({ label = 'Filters', children }: { label?: string; children: ReactNode }) {
  const { isMobileApp } = useAppMode();
  const [open, setOpen] = useState(false);
  if (!isMobileApp) return <>{children}</>;
  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[48px] w-full items-center gap-2.5 rounded-card border border-border bg-bg-surface px-4 text-sm font-semibold text-text"
      >
        <SlidersHorizontal className="h-4 w-4 text-primary" />
        <span className="flex-1 text-left">{label}</span>
        <ChevronDown className={cn('h-4 w-4 text-text-muted transition-transform', open && 'rotate-180')} />
      </button>
      <div hidden={!open}>{children}</div>
    </div>
  );
}
