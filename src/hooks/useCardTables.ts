import { RefObject, useEffect } from 'react';

function labelTable(table: HTMLTableElement): void {
  const headRows = table.tHead?.rows;
  // A tick box in the header selects every row, so that table keeps its header and scrolls sideways.
  if (headRows?.length !== 1 || headRows[0].querySelector('input') || [...headRows[0].cells].some((c) => c.colSpan > 1)) {
    table.removeAttribute('data-card-table');
    return;
  }
  const labels = [...headRows[0].cells].map((c) => c.textContent?.trim() ?? '');
  table.setAttribute('data-card-table', '');
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      [...row.cells].forEach((cell, i) => {
        const label = cell.colSpan > 1 ? '' : (labels[i] ?? '');
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
      });
    }
  }
}

/** On phones, index.css shows each table row as a card. This gives every cell the name of its column. */
export function useCardTables(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      element.querySelectorAll('table').forEach(labelTable);
    };
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(update);
    });
    update();
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [root]);
}
