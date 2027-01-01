import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { formatCell } from '@/lib/utils';
import { useCardTables } from './useCardTables';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Page({ rows, selectAll }: { rows: string[][]; selectAll?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useCardTables(ref);
  return (
    <div ref={ref}>
      <table>
        <thead>
          <tr>
            <th>{selectAll ? <input type="checkbox" /> : 'Customer'}</th>
            <th>Overdue</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={2}>No rows</td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r[0]}>
                {r.map((c) => (
                  <td key={c}>{c}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

describe('tables as cards on phones', () => {
  const host = document.createElement('div');
  let root: ReturnType<typeof createRoot>;
  const show = (page: React.ReactElement) => act(async () => root.render(page));
  const labels = () => [...host.querySelectorAll('td')].map((c) => c.getAttribute('data-label'));
  afterEach(() => act(async () => root.unmount()));

  it('names every cell after its column, also for rows that load later', async () => {
    root = createRoot(host);
    await show(<Page rows={[]} />);
    expect(labels()).toEqual(['']);
    await show(<Page rows={[['Ravi', '4200']]} />);
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(labels()).toEqual(['Customer', 'Overdue']);
    expect(host.querySelector('table')?.hasAttribute('data-card-table')).toBe(true);
  });

  it('leaves a table with a select-all box as a table', async () => {
    root = createRoot(host);
    await show(<Page rows={[['Ravi', '4200']]} selectAll />);
    expect(host.querySelector('table')?.hasAttribute('data-card-table')).toBe(false);
  });

  it('shows machine timestamps as local time and leaves other values alone', () => {
    expect(formatCell('2027-01-01T19:22:29.308Z')).not.toContain('T19');
    expect(formatCell('2027-01-01')).toBe('2027-01-01');
    expect(formatCell('LN0041')).toBe('LN0041');
    expect(formatCell(0)).toBe('0');
    expect(formatCell(null)).toBe('—');
  });
});
