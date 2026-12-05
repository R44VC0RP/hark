import { cn } from "./cn";

/**
 * The cells a pagination row shows: page numbers, or a gap where pages are
 * skipped. At most seven cells, and a gap always stands for at least two pages.
 */
export function pageWindow(page: number, pageCount: number): Array<number | "gap"> {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  // The current page and its neighbours, grown to three pages where they meet an end.
  let start = page - 1;
  let end = page + 1;
  if (start <= 2) {
    start = 1;
    end = Math.max(end, 3);
  } else if (end >= pageCount - 1) {
    end = pageCount;
    start = Math.min(start, pageCount - 2);
  }

  // A gap must stand for at least two pages, so take in a page that would be alone.
  if (start === 3) start = 2;
  if (end === pageCount - 2) end = pageCount - 1;

  const cells: Array<number | "gap"> = [];
  if (start > 1) {
    cells.push(1);
    if (start > 2) cells.push("gap");
  }
  for (let n = start; n <= end; n += 1) cells.push(n);
  if (end < pageCount) {
    if (end < pageCount - 1) cells.push("gap");
    cells.push(pageCount);
  }
  return cells;
}

export interface PaginationProps {
  /** The current page, 1-based. */
  page: number;
  /** How many pages there are. At least 1. */
  pageCount: number;
  onPage: (page: number) => void;
  /** Called by Next on the last page, for a list that can load more. */
  onNext?: () => void;
  nextLoading?: boolean;
  className?: string;
}

/**
 * A row of page numbers with a Next button. On the last page, Next can hand off
 * to `onNext` so a list that loads more keeps going in place.
 */
export function Pagination({
  page,
  pageCount,
  onPage,
  onNext,
  nextLoading = false,
  className,
}: PaginationProps) {
  const last = page === pageCount;
  const cells = pageWindow(page, pageCount);

  return (
    <nav aria-label="Pagination" className={className}>
      <ol className="flex items-center gap-1">
        {cells.map((cell, index) =>
          cell === "gap" ? (
            <li
              aria-hidden="true"
              className="grid size-9 place-items-center text-body text-fg-disabled"
              key={`gap-${cells[index + 1]}`}
            >
              …
            </li>
          ) : (
            <li key={cell}>
              <button
                aria-current={cell === page ? "page" : undefined}
                aria-label={`Page ${cell}`}
                className={cn(
                  "grid size-9 place-items-center rounded-control border text-body font-medium tabular-nums t-quick",
                  cell === page
                    ? "border-edge bg-band text-fg"
                    : "cursor-pointer border-transparent text-fg-muted hover:bg-band hover:text-fg",
                )}
                onClick={() => onPage(cell)}
                type="button"
              >
                {cell}
              </button>
            </li>
          ),
        )}
        <li>
          <button
            aria-busy={nextLoading || undefined}
            className="ml-1 inline-flex h-9 cursor-pointer items-center rounded-control px-3 text-body font-medium text-fg-muted t-quick hover:bg-band hover:text-fg disabled:cursor-default disabled:bg-transparent disabled:text-fg-disabled"
            disabled={nextLoading || (last && !onNext)}
            onClick={last ? onNext : () => onPage(page + 1)}
            type="button"
          >
            Next
          </button>
        </li>
      </ol>
    </nav>
  );
}
