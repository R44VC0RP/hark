/**
 * Development only: records every layout shift the browser reports, so a
 * screen can be held to zero. Shifts within half a second of a press or a
 * key are the user's own doing and are kept apart from the rest.
 *
 *   window.__harkShifts.summary()  ->  { unexpected, afterInput, count, worst }
 *   window.__harkShifts.reset()
 */
interface ShiftRecord {
  value: number;
  afterInput: boolean;
  at: number;
  /** What moved: tag, a class or two, and where from and to. */
  moved: string[];
}

interface ShiftLog {
  entries: ShiftRecord[];
  reset: () => void;
  summary: () => { unexpected: number; afterInput: number; count: number; worst: string[] };
}

declare global {
  interface Window {
    __harkShifts?: ShiftLog;
  }
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
  sources?: Array<{
    node: Node | null;
    previousRect: DOMRectReadOnly;
    currentRect: DOMRectReadOnly;
  }>;
}

function describe(source: NonNullable<LayoutShiftEntry["sources"]>[number]): string {
  const node = source.node;
  const name =
    node instanceof Element
      ? `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}.${[...node.classList].slice(0, 3).join(".")}`
      : (node?.nodeName ?? "unknown");
  const { previousRect: was, currentRect: is } = source;
  return `${name} (${Math.round(was.x)},${Math.round(was.y)} ${Math.round(was.width)}x${Math.round(was.height)} -> ${Math.round(is.x)},${Math.round(is.y)} ${Math.round(is.width)}x${Math.round(is.height)})`;
}

export function watchLayoutShifts(): void {
  if (
    typeof PerformanceObserver === "undefined" ||
    !PerformanceObserver.supportedEntryTypes?.includes("layout-shift")
  ) {
    return;
  }
  const entries: ShiftRecord[] = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as LayoutShiftEntry[]) {
      entries.push({
        value: entry.value,
        afterInput: entry.hadRecentInput,
        at: Math.round(entry.startTime),
        moved: (entry.sources ?? []).map(describe),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });

  window.__harkShifts = {
    entries,
    reset: () => {
      entries.length = 0;
    },
    summary: () => {
      const sum = (wanted: boolean) =>
        entries
          .filter((entry) => entry.afterInput === wanted)
          .reduce((total, entry) => total + entry.value, 0);
      return {
        unexpected: Number(sum(false).toFixed(5)),
        afterInput: Number(sum(true).toFixed(5)),
        count: entries.length,
        worst: [...entries]
          .sort((a, b) => b.value - a.value)
          .slice(0, 5)
          .flatMap((entry) => entry.moved.map((moved) => `${entry.value.toFixed(5)} ${moved}`)),
      };
    },
  };
}
