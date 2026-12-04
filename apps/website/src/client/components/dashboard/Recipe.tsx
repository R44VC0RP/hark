import { useEffect, useRef, useState } from "react";
import { PageHeader } from "../DashboardKit";
import { CheckIcon } from "./icons";

/**
 * The pieces every setup recipe is built from: a short list of numbered
 * steps that tick themselves off from real data, and an "ask your agent"
 * prompt that does the same thing without the dashboard.
 */

export interface RecipeStepState {
  key: string;
  title: string;
  /** Hark has seen this happen. */
  done: boolean;
  /** One line under the title while it isn't done. */
  summary: string;
  /** One line under the title once it is: what Hark saw. */
  result?: React.ReactNode;
  /** The step's controls; shown while it is open. */
  content?: React.ReactNode;
}

/**
 * Numbered steps. The first one that isn't done is open; any other unfinished
 * step can be opened too, so nothing forces an order that the data doesn't.
 */
export function RecipeSteps({
  steps,
  headingLevel = 2,
}: {
  steps: RecipeStepState[];
  headingLevel?: 2 | 3;
}) {
  const firstOpen = steps.find((step) => !step.done)?.key ?? null;
  const [chosen, setChosen] = useState<string | null>(null);
  // Follow the data: when the open step completes, move on to the next one.
  useEffect(() => {
    if (chosen && steps.find((step) => step.key === chosen)?.done) setChosen(null);
  }, [chosen, steps]);
  const open = chosen ?? firstOpen;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const list = useRef<HTMLOListElement>(null);
  const headingOf = (key: string | null) =>
    key ? list.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(key)}"]`) : null;

  // When a step ticks, its controls go away and the keyboard is left on nothing. If that is
  // where focus was, carry it to the step that opened; focus anywhere else is left alone.
  const previousOpen = useRef(open);
  useEffect(() => {
    if (previousOpen.current === open) return;
    previousOpen.current = open;
    const active = document.activeElement;
    if (active === null || active === document.body) headingOf(open)?.focus();
  });

  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => step.key === open && !step.done);

  return (
    <>
      <ol className="space-y-2" ref={list}>
        {steps.map((step, index) => {
          const isOpen = step.key === open && !step.done;
          return (
            <li
              className={`rounded-3xl px-3.5 py-3.5 sm:px-5 sm:py-4 ${
                isOpen ? "hark-glass" : "bg-white/[0.03] ring-1 ring-line ring-inset"
              }`}
              key={step.key}
            >
              <div className="flex gap-3.5">
                <span
                  aria-hidden="true"
                  className={`grid size-8 shrink-0 place-items-center rounded-full text-sm font-medium tabular-nums ${
                    step.done
                      ? "bg-mint text-green"
                      : isOpen
                        ? "bg-white text-green"
                        : "text-ink-muted ring-1 ring-line-strong ring-inset"
                  }`}
                >
                  {step.done ? <CheckIcon /> : index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <Heading
                      className={`rounded-sm text-[17px] leading-6 font-medium ${
                        step.done ? "text-ink-muted" : "text-white"
                      }`}
                      data-step={step.key}
                      tabIndex={-1}
                    >
                      <span className="sr-only">Step {index + 1}: </span>
                      {step.title}
                      <span className="sr-only">{step.done ? " (done)" : ""}</span>
                    </Heading>
                    {!step.done && !isOpen && step.content ? (
                      <button
                        className="text-sm text-ink-muted underline underline-offset-4 hover:text-white"
                        onClick={() => {
                          setChosen(step.key);
                          // The button goes away once the step opens; keep the keyboard on the step.
                          headingOf(step.key)?.focus();
                        }}
                        type="button"
                      >
                        Do this now
                        <span className="sr-only">: {step.title}</span>
                      </button>
                    ) : null}
                  </div>
                  <div className="text-[15px] text-pretty text-ink-muted">
                    {step.done ? (step.result ?? null) : step.summary}
                  </div>
                  {isOpen && step.content ? <div className="mt-4">{step.content}</div> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {/* Said aloud as steps tick themselves off, since nothing else announces it. */}
      <p className="sr-only" role="status">
        {done} of {steps.length} steps done.{next ? ` Next: ${next.title}.` : ""}
      </p>
    </>
  );
}

/** A recipe as its own screen: back to Set up, the title, and what it ends with. */
export function RecipePage({
  title,
  description,
  children,
}: {
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="max-w-[46rem]">
      <PageHeader
        back={{ to: "/dashboard/setup", label: "Set up" }}
        description={description}
        title={title}
      />
      <div className="space-y-5">{children}</div>
    </div>
  );
}

/** The last word of a finished recipe, with where to go next. */
export function RecipeDone({
  title,
  lead,
  children,
}: {
  title: string;
  /** What to do next, in a sentence; the first link in `children` is the way there. */
  lead?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className="rounded-3xl bg-mint/10 px-5 py-4 ring-1 ring-mint/35 ring-inset"
      role="status"
    >
      <h2 className="flex items-center gap-2.5 text-[17px] font-medium text-white">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-mint text-green">
          <CheckIcon />
        </span>
        {title}
      </h2>
      {lead ? <p className="mt-2 text-[15px] text-pretty text-ink">{lead}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>
    </section>
  );
}

/** A small "Copy" button that says "Copied" for a moment. */
export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Clipboard access can be unavailable outside a secure context; the text can be selected.
    }
  };
  return (
    <button
      className="inline-flex h-8 shrink-0 items-center rounded-full border border-line bg-paper/60 px-3 text-[13px] font-medium text-ink-muted transition-colors hover:bg-surface-hover hover:text-white"
      onClick={() => void copy()}
      type="button"
    >
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </button>
  );
}

/**
 * The same setup as a prompt for an agent. It works with the Hark skill, the
 * MCP server or harkctl, whichever the agent has.
 */
export function AskAgent({ prompt, note }: { prompt: string; note?: React.ReactNode }) {
  return (
    <section
      aria-labelledby="ask-agent-title"
      className="rounded-3xl bg-white/[0.03] p-4 ring-1 ring-line ring-inset sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-[15px] font-medium text-white" id="ask-agent-title">
            Or ask your agent
          </h2>
          <p className="text-[13px] text-ink-faint">
            {note ?? "Paste this to an agent that has the Hark skill, the MCP server or harkctl."}
          </p>
        </div>
        <CopyButton label="Copy prompt" value={prompt} />
      </div>
      <p className="mt-3 rounded-2xl bg-code px-4 py-3 font-mono text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-code-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]">
        {prompt}
      </p>
    </section>
  );
}
