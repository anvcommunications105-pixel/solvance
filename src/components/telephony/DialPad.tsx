import { Delete, X } from 'lucide-react';

export const DIAL_KEYS: { digit: string; sub?: string }[] = [
  { digit: '1' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*' },
  { digit: '0', sub: '+' },
  { digit: '#' },
];

export function DialNumberInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative">
      <input
        type="tel"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Enter 10-digit or +91..."
        aria-label="Phone number to dial"
        className="min-h-[50px] w-full rounded-xl border border-border bg-bg-muted px-3.5 pr-16 font-mono text-base font-semibold tabular-nums tracking-wide text-text placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:tracking-normal placeholder:text-text-placeholder focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
      />
      {value && (
        <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
          <button
            type="button"
            onClick={() => onChange(value.slice(0, -1))}
            aria-label="Backspace digit"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-bg-surface hover:text-text"
          >
            <Delete className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear number"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-bg-surface hover:text-text"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}

export function DialKeypad({ onDigit, large }: { onDigit: (digit: string) => void; large: boolean }) {
  return (
    <div className="grid grid-cols-3 gap-2.5">
      {DIAL_KEYS.map(({ digit, sub }) => (
        <button
          key={digit}
          type="button"
          onClick={() => onDigit(digit)}
          className={
            large
              ? 'flex min-h-[60px] flex-col items-center justify-center rounded-2xl border border-border bg-bg-surface font-semibold text-text shadow-2xs transition-all hover:border-primary/40 hover:bg-bg-muted active:scale-95'
              : 'flex h-12 flex-col items-center justify-center rounded-xl border border-border bg-bg-surface font-semibold text-text shadow-2xs transition-all hover:border-primary/40 hover:bg-bg-muted active:scale-[0.97]'
          }
        >
          <span className="text-base font-bold leading-none">{digit}</span>
          {sub && <span className="mt-1 text-[9px] font-semibold tracking-widest text-text-placeholder">{sub}</span>}
        </button>
      ))}
    </div>
  );
}
