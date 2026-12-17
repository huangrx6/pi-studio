export type BoardColumn = { label: string; data: unknown[]; type?: 'string' | 'number' | 'action' };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Sort original row indices, never the model's inputs. Incomplete streaming
// columns keep their positions, with missing values last in either direction.
export function orderedRows(columns: BoardColumn[], search: string, sort?: { column: number; descending: boolean }) {
  const length = columns.reduce((n, column) => Math.max(n, column.data.length), 0);
  const query = search.trim().toLocaleLowerCase();
  const rows = Array.from({ length }, (_, index) => index).filter(index =>
    !query || columns.some(({ data }) => data[index] != null && typeof data[index] !== 'object'
      && String(data[index]).toLocaleLowerCase().includes(query)));
  const column = sort && columns[sort.column];
  if (!column) return rows;
  return rows.sort((a, b) => {
    const x = column.data[a], y = column.data[b];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    const cmp = column.type === 'number' && Number.isFinite(+String(x)) && Number.isFinite(+String(y))
      ? Number(x) - Number(y) : collator.compare(String(x), String(y));
    return sort.descending ? -cmp : cmp;
  });
}
