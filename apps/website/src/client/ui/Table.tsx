import type { CSSProperties, ReactNode } from "react";
import { cn } from "./cn";
import { Skeleton } from "./Skeleton";

export interface TableColumn {
  key: string;
  header: ReactNode;
  /** A fixed width in pixels. One column leaves it out and takes what is left. */
  width?: number;
  align?: "start" | "end";
  /** Only shown from 1024px up. */
  wide?: boolean;
  /** The header is for assistive technology only (a column of row actions). */
  quiet?: boolean;
}

const ROW = 60;
const HEAD = 40;
/** Minimum width reserved for each flexible column so fixed siblings never crush it to 0px. */
const FLEX_COL_MIN = 200;
const QUIET_FLEX_COL_MIN = 120;
const QUIET_FLEX_COL_WIDE_MIN = 216;

const cellAlign = (column: TableColumn) => (column.align === "end" ? "text-right" : "text-left");
const cellShown = (column: TableColumn) => (column.wide ? "hidden lg:table-cell" : "");
const columnShown = (column: TableColumn) => (column.wide ? "hidden lg:table-column" : "");

/**
 * Rows of data under a header band. Column widths are fixed, so cells never
 * resize as their contents change, and every row is the same height. `rows`
 * reserves the height of that many rows: what is under the table stays put
 * whether it holds placeholders, three rows or a full page.
 */
export function Table({
  label,
  columns,
  rows,
  children,
  className,
}: {
  /** What the table lists, for assistive technology. */
  label: string;
  columns: TableColumn[];
  /** How many rows of space to hold. */
  rows: number;
  /** `TableRow`s, a `TableSkeleton` or a `TableEmpty`. */
  children: ReactNode;
  className?: string;
}) {
  const minWidth = columns.reduce(
    (sum, column) =>
      column.wide
        ? sum
        : sum + (column.width ?? (column.quiet ? QUIET_FLEX_COL_MIN : FLEX_COL_MIN)),
    0,
  );
  const wideMinWidth = columns.reduce(
    (sum, column) =>
      sum + (column.width ?? (column.quiet ? QUIET_FLEX_COL_WIDE_MIN : FLEX_COL_MIN)),
    0,
  );

  return (
    <div
      className={cn(
        "relative overflow-x-auto [scrollbar-width:thin] [scrollbar-color:var(--ui-edge-strong)_transparent]",
        className,
      )}
      style={{ minHeight: HEAD + rows * ROW }}
    >
      <table
        aria-label={label}
        className="w-full min-w-[var(--table-min)] table-fixed border-separate border-spacing-0 lg:min-w-[var(--table-min-lg)]"
        style={
          {
            "--table-min": `${minWidth}px`,
            "--table-min-lg": `${wideMinWidth}px`,
          } as CSSProperties
        }
      >
        <colgroup>
          {columns.map((column) => (
            <col
              className={columnShown(column)}
              key={column.key}
              style={column.width ? { width: column.width } : undefined}
            />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                className={cn(
                  "h-10 bg-band px-3 text-table font-normal whitespace-nowrap text-fg-muted first:rounded-l-control first:pl-4 last:rounded-r-control last:pr-4",
                  cellAlign(column),
                  cellShown(column),
                )}
                key={column.key}
                scope="col"
              >
                {column.quiet ? <span className="sr-only">{column.header}</span> : column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** One row. With `onOpen` the whole row can be pressed; the row's own link is what the keyboard uses. */
export function TableRow({
  children,
  onOpen,
}: {
  children: ReactNode;
  /** Called when the row is pressed anywhere that isn't a link or a button. */
  onOpen?: () => void;
}) {
  return (
    <tr
      className={cn("fade-in group/row", onOpen && "cursor-pointer")}
      onClick={
        onOpen
          ? (event) => {
              if (!(event.target as HTMLElement).closest("a, button, input, select, label"))
                onOpen();
            }
          : undefined
      }
    >
      {children}
    </tr>
  );
}

/** One cell. Its content is one or two lines, centred in the row's fixed height. */
export function TableCell({
  children,
  align = "start",
  wide = false,
  className,
}: {
  children?: ReactNode;
  align?: "start" | "end";
  /** Only shown from 1024px up; match the column's `wide`. */
  wide?: boolean;
  className?: string;
}) {
  return (
    <td
      className={cn(
        "h-[60px] border-b border-edge px-3 py-0 align-middle text-table text-fg t-quick first:pl-4 last:pr-4 group-hover/row:bg-hover",
        align === "end" ? "text-right" : "text-left",
        wide && "hidden lg:table-cell",
        className,
      )}
    >
      {children}
    </td>
  );
}

/** Placeholder rows with the size of real ones, shown while the first rows load. */
export function TableSkeleton({ columns, rows }: { columns: TableColumn[]; rows: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
        <tr key={row}>
          {columns.map((column, index) => (
            <td
              className={cn(
                "h-[60px] border-b border-edge px-3 py-0 align-middle first:pl-4 last:pr-4",
                cellShown(column),
              )}
              key={column.key}
            >
              {column.quiet ? null : (
                <Skeleton
                  className={cn(
                    "h-3.5",
                    index === 0 ? "w-3/5" : "w-2/3",
                    column.align === "end" && "ml-auto",
                  )}
                />
              )}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** What the table says when it has no rows. It sits in the space the rows would take. */
export function TableEmpty({
  columns,
  title,
  children,
}: {
  columns: TableColumn[];
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <tr className="fade-in">
      <td className="px-4 pt-16 pb-6 text-center align-top" colSpan={columns.length}>
        <p className="text-body font-medium text-fg">{title}</p>
        {children ? (
          <p className="mx-auto mt-1 max-w-md text-body text-pretty text-fg-muted">{children}</p>
        ) : null}
      </td>
    </tr>
  );
}
