import type { AskAttachmentDto } from "@hark/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRightIcon,
  Badge,
  Button,
  buttonStyles,
  ChevronRightIcon,
  cn,
  Dialog,
  IconButton,
} from "../../ui";

/** Format a byte count into a short human-readable string. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Count attachments shown in the visual stage (images + videos). */
export function countVisualAttachments(attachments: readonly AskAttachmentDto[]): number {
  return attachments.filter((item) => item.kind === "image" || item.kind === "video").length;
}

const FILE_KIND_LABEL: Record<AskAttachmentDto["kind"], string> = {
  image: "IMG",
  video: "VID",
  pdf: "PDF",
  text: "TXT",
  file: "FILE",
};

const EXPIRED_COPY = "Attachment expired (kept 30 days after closing)";
const MISSING_COPY = "Attachment is no longer available.";
const QUOTA_COPY = "Daily attachment download limit reached. Try again later.";
const BUSY_COPY = "Too many downloads at once. Try again shortly.";

type LoadFailure = "expired" | "missing" | "quota" | "busy" | "error";

function attachmentSrc(path: string | null, retry: number): string | null {
  if (!path) return null;
  if (!retry) return path;
  return `${path}${path.includes("?") ? "&" : "?"}r=${retry}`;
}

function isRetryableFailure(failure: LoadFailure): boolean {
  return failure === "error" || failure === "busy";
}

function failureMessage(failure: LoadFailure, name?: string): string {
  switch (failure) {
    case "expired":
      return EXPIRED_COPY;
    case "missing":
      return MISSING_COPY;
    case "quota":
      return QUOTA_COPY;
    case "busy":
      return BUSY_COPY;
    case "error":
      return name ? `Could not load ${name}.` : "Could not load attachment.";
  }
}

function thumbnailFailureLabel(failure: LoadFailure): string {
  switch (failure) {
    case "expired":
    case "missing":
      return "Gone";
    case "quota":
      return "Limit";
    case "busy":
      return "Busy";
    case "error":
      return "Error";
  }
}

function ChevronLeftIcon({ className }: { className?: string }) {
  return <ChevronRightIcon className={cn("rotate-180", className)} />;
}

function PlayGlyph({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-4 shrink-0", className)}
      fill="currentColor"
      viewBox="0 0 16 16"
    >
      <path d="M5.2 3.8a.75.75 0 0 1 1.13-.65l6.2 3.7a.75.75 0 0 1 0 1.3l-6.2 3.7a.75.75 0 0 1-1.13-.65V3.8Z" />
    </svg>
  );
}

function ExpandGlyph({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
    >
      <path d="M10 2.5h3.5V6" />
      <path d="M6 13.5H2.5V10" />
      <path d="M13.5 2.5 9.2 6.8" />
      <path d="M2.5 13.5 6.8 9.2" />
    </svg>
  );
}

/**
 * Media stage and file attachment list for an ask. Images open a click-to-zoom
 * lightbox dialog; videos stream via HTTP Range through the session-authenticated
 * attachment route; PDF/text/other files render as quiet hairline rows.
 */
export function AskMedia({
  attachments,
  activeIndex: controlledIndex,
  onActiveIndexChange,
  onLightboxChange,
  compact = false,
  className,
}: {
  attachments: readonly AskAttachmentDto[];
  /** Optional controlled slide index across visual (image/video) attachments. */
  activeIndex?: number;
  onActiveIndexChange?: (index: number) => void;
  /** Called whenever the zoom lightbox opens or closes (lets parent pause deck hotkeys). */
  onLightboxChange?: (open: boolean) => void;
  /** Slightly shorter viewport for read-only detail dialogs. */
  compact?: boolean;
  className?: string;
}) {
  const visuals = useMemo(
    () => attachments.filter((item) => item.kind === "image" || item.kind === "video"),
    [attachments],
  );
  const files = useMemo(
    () => attachments.filter((item) => item.kind !== "image" && item.kind !== "video"),
    [attachments],
  );

  const [internalIndex, setInternalIndex] = useState(0);
  const rawIndex = controlledIndex !== undefined ? controlledIndex : internalIndex;
  const safeIndex = visuals.length > 0 ? Math.min(Math.max(rawIndex, 0), visuals.length - 1) : 0;

  const setIndex = useCallback(
    (next: number) => {
      if (visuals.length === 0) return;
      const wrapped = (next + visuals.length) % visuals.length;
      if (controlledIndex === undefined) setInternalIndex(wrapped);
      onActiveIndexChange?.(wrapped);
    },
    [controlledIndex, onActiveIndexChange, visuals.length],
  );

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [failures, setFailures] = useState<Record<string, LoadFailure>>({});
  const [retryCounts, setRetryCounts] = useState<Record<string, number>>({});
  const retryCountsRef = useRef(retryCounts);
  retryCountsRef.current = retryCounts;
  const probingRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const updateLightbox = useCallback(
    (open: boolean) => {
      setLightboxOpen(open);
      onLightboxChange?.(open);
    },
    [onLightboxChange],
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      onLightboxChange?.(false);
    };
  }, [onLightboxChange]);

  // Arrow keys navigate inside the zoom lightbox unless seeking inside media controls.
  useEffect(() => {
    if (!lightboxOpen || visuals.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLVideoElement ||
        event.target instanceof HTMLAudioElement ||
        (event.target instanceof HTMLElement &&
          event.target.closest("video, audio, input, textarea, select"))
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex(safeIndex - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setIndex(safeIndex + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxOpen, safeIndex, setIndex, visuals.length]);

  const handleMediaError = useCallback((att: AskAttachmentDto) => {
    if (!att.path) {
      setFailures((prev) => ({ ...prev, [att.id]: "expired" }));
      return;
    }
    const retry = retryCountsRef.current[att.id] ?? 0;
    const probeKey = `${att.id}:${retry}`;
    if (probingRef.current.has(probeKey)) return;
    probingRef.current.add(probeKey);

    const target = attachmentSrc(att.path, retry) ?? att.path;
    // Probe with a 1-byte Range GET when non-empty so missing storage blobs (404)
    // and quota/busy limits (429/503) are distinguished from HEAD row-only 200s.
    const init: RequestInit =
      att.size > 0
        ? { method: "GET", headers: { Range: "bytes=0-0" }, cache: "no-store" }
        : { method: "HEAD", cache: "no-store" };

    void fetch(target, init)
      .then(async (res): Promise<LoadFailure> => {
        if (res.status === 410) return "expired";
        if (res.status === 404) return "missing";
        if (res.status === 429) {
          try {
            const body = (await res.json()) as { code?: string };
            if (body?.code === "quota_exceeded") return "quota";
          } catch {
            // Fall through to busy when body is absent or non-JSON.
          }
          return "busy";
        }
        if (res.status === 503) return "busy";
        void res.body?.cancel();
        return "error";
      })
      .catch((): LoadFailure => "error")
      .then((failure) => {
        if (unmountedRef.current) return;
        if ((retryCountsRef.current[att.id] ?? 0) !== retry) return;
        setFailures((prev) => ({ ...prev, [att.id]: failure }));
      })
      .finally(() => {
        probingRef.current.delete(probeKey);
      });
  }, []);

  const retryMedia = useCallback((id: string) => {
    setFailures((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setRetryCounts((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  }, []);

  if (attachments.length === 0) return null;

  const active = visuals[safeIndex] ?? null;
  const activeRetry = active ? (retryCounts[active.id] ?? 0) : 0;
  const activeFailure: LoadFailure | null = active
    ? active.path === null
      ? "expired"
      : (failures[active.id] ?? null)
    : null;
  const activeSrc = active ? attachmentSrc(active.path, activeRetry) : null;

  return (
    <div className={cn("space-y-3", className)}>
      {active ? (
        <div className="space-y-2">
          <div className="sunk overflow-hidden rounded-control bg-pit">
            <div
              className={cn(
                "relative flex w-full items-center justify-center overflow-hidden bg-pit",
                compact ? "h-[210px] sm:h-[260px]" : "h-[230px] sm:h-[296px]",
              )}
            >
              {activeFailure && !isRetryableFailure(activeFailure) ? (
                <div className="flex flex-col items-center gap-1.5 px-6 text-center">
                  <p className="max-w-full truncate text-small font-medium text-fg-muted">
                    {active.name}
                  </p>
                  <p className="text-micro text-fg-disabled">
                    {failureMessage(activeFailure, active.name)}
                  </p>
                </div>
              ) : !activeSrc ? (
                <div className="flex flex-col items-center gap-1.5 px-6 text-center">
                  <p className="max-w-full truncate text-small font-medium text-fg-muted">
                    {active.name}
                  </p>
                  <p className="text-micro text-fg-disabled">{EXPIRED_COPY}</p>
                </div>
              ) : activeFailure ? (
                <div className="flex flex-col items-center gap-2.5 px-6 text-center">
                  <p className="text-small text-fg-muted">
                    {failureMessage(activeFailure, active.name)}
                  </p>
                  <Button onClick={() => retryMedia(active.id)} size="sm" variant="secondary">
                    Retry
                  </Button>
                </div>
              ) : active.kind === "image" ? (
                <button
                  aria-label={`Zoom image: ${active.caption ?? active.name}`}
                  className="flex h-full w-full cursor-zoom-in items-center justify-center p-2"
                  onClick={() => updateLightbox(true)}
                  type="button"
                >
                  <img
                    alt={active.caption ?? active.name}
                    className="max-h-full max-w-full rounded-inner object-contain select-none"
                    draggable={false}
                    key={`${active.id}:${activeRetry}`}
                    onError={() => handleMediaError(active)}
                    src={activeSrc}
                  />
                </button>
              ) : (
                <video
                  className="h-full w-full bg-pit object-contain"
                  controls
                  key={`${active.id}:${activeRetry}`}
                  onError={() => handleMediaError(active)}
                  playsInline
                  preload="metadata"
                  src={activeSrc}
                >
                  <track kind="captions" />
                </video>
              )}

              {visuals.length > 1 && active.kind === "image" ? (
                <>
                  <IconButton
                    className="absolute top-1/2 left-2.5 -translate-y-1/2"
                    icon={<ChevronLeftIcon />}
                    label="Previous attachment"
                    onClick={() => setIndex(safeIndex - 1)}
                    size="sm"
                    variant="secondary"
                  />
                  <IconButton
                    className="absolute top-1/2 right-2.5 -translate-y-1/2"
                    icon={<ChevronRightIcon />}
                    label="Next attachment"
                    onClick={() => setIndex(safeIndex + 1)}
                    size="sm"
                    variant="secondary"
                  />
                </>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge bg-band px-3.5 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-small text-fg" title={active.caption ?? active.name}>
                  {active.caption ?? active.name}
                </p>
                <p className="truncate text-micro text-fg-muted tabular-nums">
                  {active.caption ? `${active.name} · ` : ""}
                  {formatFileSize(active.size)}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {visuals.length > 1 ? (
                  <div className="flex items-center gap-1">
                    <IconButton
                      icon={<ChevronLeftIcon />}
                      label="Previous attachment"
                      onClick={() => setIndex(safeIndex - 1)}
                      size="sm"
                      variant="ghost"
                    />
                    <span className="min-w-9 text-center text-micro text-fg-muted tabular-nums">
                      {safeIndex + 1} / {visuals.length}
                    </span>
                    <IconButton
                      icon={<ChevronRightIcon />}
                      label="Next attachment"
                      onClick={() => setIndex(safeIndex + 1)}
                      size="sm"
                      variant="ghost"
                    />
                  </div>
                ) : null}
                {active.kind === "image" && activeSrc && !activeFailure ? (
                  <IconButton
                    icon={<ExpandGlyph />}
                    label="Zoom image"
                    onClick={() => updateLightbox(true)}
                    size="sm"
                    variant="ghost"
                  />
                ) : null}
                {activeSrc && !activeFailure ? (
                  <a
                    aria-label={`Open ${active.name} in new tab`}
                    className={buttonStyles({ size: "sm", variant: "ghost" }, "px-2 text-micro")}
                    href={activeSrc}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    Open
                    <ArrowUpRightIcon className="size-3.5" />
                  </a>
                ) : null}
              </div>
            </div>
          </div>

          {visuals.length > 1 ? (
            <div
              aria-label="Attachment thumbnails"
              className="flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:thin]"
              role="tablist"
            >
              {visuals.map((item, idx) => {
                const selected = idx === safeIndex;
                const itemRetry = retryCounts[item.id] ?? 0;
                const itemFailure: LoadFailure | null =
                  item.path === null ? "expired" : (failures[item.id] ?? null);
                const thumbSrc = attachmentSrc(item.path, itemRetry);
                const focusTab = (targetIdx: number) => {
                  const wrapped = (targetIdx + visuals.length) % visuals.length;
                  setIndex(wrapped);
                  tabRefs.current[wrapped]?.focus();
                };
                return (
                  <button
                    aria-label={`Show attachment ${idx + 1}: ${item.caption ?? item.name}`}
                    aria-selected={selected}
                    className={cn(
                      "relative flex h-12 w-16 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-inner border bg-pit t-quick",
                      selected
                        ? "border-edge-focus bg-control"
                        : "border-edge opacity-70 hover:border-edge-strong hover:opacity-100",
                    )}
                    key={item.id}
                    onClick={() => setIndex(idx)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowLeft") {
                        event.preventDefault();
                        event.stopPropagation();
                        focusTab(idx - 1);
                      } else if (event.key === "ArrowRight") {
                        event.preventDefault();
                        event.stopPropagation();
                        focusTab(idx + 1);
                      } else if (event.key === "Home") {
                        event.preventDefault();
                        event.stopPropagation();
                        focusTab(0);
                      } else if (event.key === "End") {
                        event.preventDefault();
                        event.stopPropagation();
                        focusTab(visuals.length - 1);
                      }
                    }}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    role="tab"
                    tabIndex={selected ? 0 : -1}
                    type="button"
                  >
                    {itemFailure || !thumbSrc ? (
                      <span className="text-[10px] font-medium tracking-[0.04em] uppercase text-fg-disabled">
                        {thumbnailFailureLabel(itemFailure ?? "expired")}
                      </span>
                    ) : item.kind === "image" ? (
                      <img
                        alt=""
                        className="h-full w-full object-cover select-none"
                        draggable={false}
                        key={`${item.id}:${itemRetry}`}
                        onError={() => handleMediaError(item)}
                        src={thumbSrc}
                      />
                    ) : (
                      <span className="flex flex-col items-center gap-0.5 text-fg-muted">
                        <PlayGlyph className="size-3.5" />
                        <span className="text-[9px] leading-none font-medium tracking-[0.05em] uppercase">
                          Video
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {files.length > 0 ? (
        <ul className="divide-y divide-edge rounded-control border border-edge bg-pit">
          {files.map((item) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 sm:flex-nowrap sm:gap-3"
              key={item.id}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Badge dot={false}>{FILE_KIND_LABEL[item.kind]}</Badge>
                <div className="min-w-0">
                  <p className="truncate text-small font-medium text-fg" title={item.name}>
                    {item.name}
                  </p>
                  <p className="truncate text-micro text-fg-muted tabular-nums">
                    {formatFileSize(item.size)}
                    {item.caption ? ` · ${item.caption}` : ""}
                  </p>
                </div>
              </div>
              {item.path ? (
                <a
                  className={buttonStyles({ size: "sm", variant: "secondary" })}
                  href={item.path}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Open
                  <ArrowUpRightIcon className="size-3.5" />
                </a>
              ) : (
                <span className="shrink-0 text-micro text-fg-disabled">{EXPIRED_COPY}</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <Dialog
        className="max-w-5xl"
        description={
          active
            ? `${active.name} · ${formatFileSize(active.size)}${visuals.length > 1 ? ` · ${safeIndex + 1} of ${visuals.length}` : ""}`
            : undefined
        }
        footer={
          active ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:gap-3">
              {visuals.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    icon={<ChevronLeftIcon />}
                    onClick={() => setIndex(safeIndex - 1)}
                    size="sm"
                  >
                    Previous
                  </Button>
                  <Button onClick={() => setIndex(safeIndex + 1)} size="sm">
                    Next
                    <ChevronRightIcon />
                  </Button>
                </div>
              ) : null}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {activeSrc && !activeFailure ? (
                  <a
                    className={buttonStyles({ size: "sm", variant: "secondary" })}
                    href={activeSrc}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    Open original
                    <ArrowUpRightIcon className="size-3.5" />
                  </a>
                ) : null}
                <Button onClick={() => updateLightbox(false)} size="sm" variant="primary">
                  Done
                </Button>
              </div>
            </div>
          ) : null
        }
        onClose={() => updateLightbox(false)}
        open={lightboxOpen && active !== null}
        size="lg"
        title={active?.caption ?? active?.name ?? "Attachment"}
      >
        {active && activeSrc && !activeFailure ? (
          <div className="flex h-[min(68dvh,640px)] min-h-[240px] w-full items-center justify-center overflow-hidden rounded-control border border-edge bg-pit p-2">
            {active.kind === "image" ? (
              <img
                alt={active.caption ?? active.name}
                className="max-h-full max-w-full object-contain"
                key={`${active.id}:${activeRetry}`}
                onError={() => handleMediaError(active)}
                src={activeSrc}
              />
            ) : (
              <video
                className="h-full w-full bg-pit object-contain"
                controls
                key={`${active.id}:${activeRetry}`}
                onError={() => handleMediaError(active)}
                playsInline
                preload="metadata"
                src={activeSrc}
              >
                <track kind="captions" />
              </video>
            )}
          </div>
        ) : (
          <div className="flex h-[min(68dvh,640px)] min-h-[240px] flex-col items-center justify-center gap-2.5 rounded-control border border-edge bg-pit px-6 text-center text-small text-fg-muted">
            <p>{failureMessage(activeFailure ?? "error", active?.name)}</p>
            {active && activeFailure && isRetryableFailure(activeFailure) ? (
              <Button onClick={() => retryMedia(active.id)} size="sm" variant="secondary">
                Retry
              </Button>
            ) : null}
          </div>
        )}
      </Dialog>
    </div>
  );
}
