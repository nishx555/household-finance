"use client";

import * as React from "react";

// Draggable, resizable table columns. Widths persist per table in localStorage
// (key `col-widths:<storageKey>`), work with mouse and touch (Pointer Events),
// and the table lives inside an overflow-x-auto wrapper so on phones it simply
// scrolls horizontally instead of squashing. Usage:
//
//   const cols = [{ key: "date", defaultWidth: 90 }, ...];
//   const { widths, totalWidth, onResizeStart } = useResizableColumns("txns", cols);
//   <div className="w-full overflow-x-auto">
//     <table className="table-fixed text-sm" style={{ width: totalWidth }}>
//       <ColGroup columns={cols} widths={widths} />
//       <thead>... <ResizeHandle onPointerDown={onResizeStart("date")} /> ...</thead>

export interface ResizableColumn {
  key: string;
  defaultWidth: number;
  minWidth?: number;
}

const STORAGE_PREFIX = "col-widths:";

export function useResizableColumns(storageKey: string, columns: ResizableColumn[]) {
  const columnsRef = React.useRef(columns);
  columnsRef.current = columns;

  const initial = React.useMemo(
    () => Object.fromEntries(columns.map((c) => [c.key, c.defaultWidth])) as Record<string, number>,
    // Defaults are static for a given table; recompute only if the key set changes.
    [columns.map((c) => `${c.key}:${c.defaultWidth}`).join("|")],
  );

  const [widths, setWidths] = React.useState<Record<string, number>>(initial);
  const widthsRef = React.useRef(widths);
  widthsRef.current = widths;

  // Load any saved widths once the component is on the client.
  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
      if (!raw) return;
      const saved = JSON.parse(raw) as Record<string, number>;
      setWidths((current) => {
        const merged = { ...current };
        for (const col of columnsRef.current) {
          const value = saved[col.key];
          if (typeof value === "number" && Number.isFinite(value)) merged[col.key] = value;
        }
        return merged;
      });
    } catch {
      // Ignore malformed storage.
    }
  }, [storageKey]);

  const persist = React.useCallback(
    (next: Record<string, number>) => {
      try {
        window.localStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, JSON.stringify(next));
      } catch {
        // Storage may be unavailable (private mode); resizing still works for the session.
      }
    },
    [storageKey],
  );

  const onResizeStart = React.useCallback(
    (key: string) => (event: React.PointerEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const col = columnsRef.current.find((c) => c.key === key);
      const min = col?.minWidth ?? 56;
      const startX = event.clientX;
      const startWidth = widthsRef.current[key] ?? col?.defaultWidth ?? 120;

      const move = (ev: PointerEvent) => {
        const next = Math.max(min, Math.round(startWidth + (ev.clientX - startX)));
        setWidths((current) => ({ ...current, [key]: next }));
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        persist(widthsRef.current);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [persist],
  );

  const totalWidth = columns.reduce((sum, c) => sum + (widths[c.key] ?? c.defaultWidth), 0);

  return { widths, totalWidth, onResizeStart };
}

export function ColGroup({
  columns,
  widths,
}: {
  columns: ResizableColumn[];
  widths: Record<string, number>;
}) {
  return (
    <colgroup>
      {columns.map((c) => (
        <col key={c.key} style={{ width: widths[c.key] ?? c.defaultWidth }} />
      ))}
    </colgroup>
  );
}

/** The drag grip at the right edge of a header cell (the cell must be position:relative). */
export function ResizeHandle({
  onPointerDown,
}: {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
}) {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize column"
      onPointerDown={onPointerDown}
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 top-0 flex h-full w-4 translate-x-1/2 cursor-col-resize touch-none select-none items-center justify-center"
    >
      <span className="bg-border h-1/2 w-px" />
    </span>
  );
}
