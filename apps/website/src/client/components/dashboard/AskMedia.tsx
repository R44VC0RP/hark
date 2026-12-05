import type { AskAttachmentDto } from "@hark/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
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

type LoadFailure = "expired" | "error";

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

  const updateLightbox = useCallback(
    (open: boolean) => {
      setLightboxOpen(open);
      onLightboxChange?.(open);
    },
    [onLightboxChange],
  );

  useEffect(() => {
    return () => {
      onLightboxChange?.(false);
    };
  }, [onLightboxChange]);

  // Arrow keys navigate inside the zoom lightbox.
  useEffect(() => {
    if (!lightboxOpen || visuals.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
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
    const target = att.path;
    void fetch(target, { method: "HEAD" })
      .then((res) => {
        setFailures((prev) => ({ ...prev, [att.id]: res.status === 410 ? "expired" : "error" }));
      })
      .catch(() => {
        setFailures((prev) => ({ ...prev, [att.id]: "error" }));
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
  const activeFailure = active ? (active.path === null ? "expired" : failures[active.id]) : null;
  const activeSrc =
    active?.path && retryCounts[active.id]
      ? `${active.path}${active.path.includes("?") ? "&" : "?"}r=${retryCounts[active.id]}`
      : (active?.path ?? null);

  return (
    <div className={cn("space-y-3", className)}>
      {active ? (
        <div className="space-y-2">
          <div className="sunk overflow-hidden rounded-control bg-pit">
            <div
              className={cn(
                "relative flex w-full items-center justify-center overflow-hidden bg-pit",
                compact ? "h-[240px] sm:h-[320px]" : "h-[280px] sm:h-[400px]",
              )}
            >
              {activeFailure === "expired" || !activeSrc ? (
                <div className="flex flex-col items-center gap-1.5 px-6 text-center">
                  <p className="text-small font-medium text-fg-muted">{active.name}</p>
                  <p className="text-micro text-fg-disabled">{EXPIRED_COPY}</p>
                </div>
              ) : activeFailure === "error" ? (
                <div className="flex flex-col items-center gap-2.5 px-6 text-center">
                  <p className="text-small text-fg-muted">Could not load {active.name}.</p>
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
                    key={`${active.id}:${retryCounts[active.id] ?? 0}`}
                    onError={() => handleMediaError(active)}
                    src={activeSrc}
                  />
                </button>
              ) : (
                <video
                  className="max-h-[420px] h-full w-full bg-pit object-contain"
                  controls
                  key={`${active.id}:${retryCounts[active.id] ?? 0}`}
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
              <div className="flex shrink-0 items-center gap-1.5">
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
                const expired = item.path === null || failures[item.id] === "expired";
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
                    role="tab"
                    type="button"
                  >
                    {expired || !item.path ? (
                      <span className="text-[10px] font-medium tracking-[0.04em] uppercase text-fg-disabled">
                        Gone
                      </span>
                    ) : item.kind === "image" ? (
                      <img
                        alt=""
                        className="h-full w-full object-cover select-none"
                        draggable={false}
                        src={item.path}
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
            <li className="flex items-center justify-between gap-3 px-3.5 py-2.5" key={item.id}>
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
            <div className="flex w-full items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                {visuals.length > 1 ? (
                  <>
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
                  </>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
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
          <div className="flex max-h-[72dvh] min-h-[280px] w-full items-center justify-center rounded-control border border-edge bg-pit p-2">
            {active.kind === "image" ? (
              <img
                alt={active.caption ?? active.name}
                className="max-h-[68dvh] max-w-full object-contain"
                src={activeSrc}
              />
            ) : (
              <video
                className="max-h-[68dvh] w-full bg-pit object-contain"
                controls
                playsInline
                preload="metadata"
                src={activeSrc}
              >
                <track kind="captions" />
              </video>
            )}
          </div>
        ) : (
          <div className="flex h-48 items-center justify-center rounded-control border border-edge bg-pit px-6 text-center text-small text-fg-muted">
            {activeFailure === "expired" ? EXPIRED_COPY : "Could not load attachment."}
          </div>
        )}
      </Dialog>
    </div>
  );
}
