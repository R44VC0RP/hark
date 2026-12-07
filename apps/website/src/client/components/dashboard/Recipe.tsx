import { useEffect, useRef, useState } from "react";
import { Button, CheckIcon, CodeBlock, cn } from "../../ui";
import { PageHeader } from "../DashboardKit";

/**
 * The pieces every setup recipe is built from: a short list of numbered
 * steps that tick themselves off from real data, and an "ask your agent"
 * prompt that does the same thing without the dashboard.
 */

export interface RecipeStepState {
  key: string;
  title: string;
  /** Sidetone has seen this happen. */
  done: boolean;
  /** One line under the title while it isn't done. */
  summary: string;
  /** One line under the title once it is: what Sidetone saw. */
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
      <ol className="rounded-card border border-edge bg-band px-4 py-1 sm:px-5" ref={list}>
        {steps.map((step, index) => {
          const isOpen = step.key === open && !step.done;
          const isLast = index === steps.length - 1;
          return (
            <li className="flex gap-3.5" key={step.key}>
              <div className="flex w-7 shrink-0 flex-col items-center pt-4">
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-7 shrink-0 place-items-center rounded-full border text-small font-medium tabular-nums t-quick",
                    step.done
                      ? "border-ok/30 bg-ok-wash text-ok-fg"
                      : isOpen
                        ? "border-edge-strong bg-control text-fg"
                        : "border-edge bg-track text-fg-muted",
                  )}
                >
                  {step.done ? <CheckIcon className="size-3.5" /> : index + 1}
                </span>
                {!isLast ? <span aria-hidden="true" className="mt-2 w-px flex-1 bg-edge" /> : null}
              </div>
              <div className={cn("min-w-0 flex-1 py-4", !isLast && "border-b border-edge")}>
                <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <Heading
                    className={cn(
                      "min-w-0 text-body font-medium t-quick",
                      step.done ? "text-fg-muted" : "text-fg",
                    )}
                    data-step={step.key}
                    tabIndex={-1}
                  >
                    <span className="sr-only">Step {index + 1}: </span>
                    {step.title}
                    <span className="sr-only">{step.done ? " (done)" : ""}</span>
                  </Heading>
                  {!step.done && !isOpen && step.content ? (
                    <Button
                      onClick={() => {
                        setChosen(step.key);
                        // The button goes away once the step opens; keep the keyboard on the step.
                        headingOf(step.key)?.focus();
                      }}
                      size="sm"
                      variant="ghost"
                    >
                      Do this now
                      <span className="sr-only">: {step.title}</span>
                    </Button>
                  ) : null}
                </div>
                <div className="mt-0.5 text-small text-pretty text-fg-muted">
                  {step.done ? (step.result ?? null) : step.summary}
                </div>
                {isOpen && step.content ? <div className="fade-in mt-4">{step.content}</div> : null}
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
    <section className="rounded-card border border-edge bg-band px-4 py-4 sm:px-5" role="status">
      <h2 className="flex items-center gap-2.5 text-body font-medium text-fg">
        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-ok/30 bg-ok-wash text-ok-fg">
          <CheckIcon className="size-3.5" />
        </span>
        <span className="min-w-0 text-pretty">{title}</span>
      </h2>
      {lead ? <p className="mt-2 text-small text-pretty text-fg-muted">{lead}</p> : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">{children}</div>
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
    <Button onClick={() => void copy()} variant="secondary">
      <span className="grid">
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
        >
          <CheckIcon className="size-3.5 shrink-0" />
          Copied
        </span>
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
        >
          {label}
        </span>
        <span
          aria-live="polite"
          className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
        >
          {copied ? (
            <>
              <CheckIcon className="size-3.5 shrink-0" />
              Copied
            </>
          ) : (
            label
          )}
        </span>
      </span>
    </Button>
  );
}

/**
 * The same setup as a prompt for an agent. It works with the Sidetone skill, the
 * MCP server or sidetone, whichever the agent has.
 */
export function AskAgent({ prompt, note }: { prompt: string; note?: React.ReactNode }) {
  return (
    <section aria-labelledby="ask-agent-title" className="border-t border-edge pt-6">
      <div className="mb-3">
        <h2 className="text-body font-medium text-fg" id="ask-agent-title">
          Or ask your agent
        </h2>
        <p className="mt-0.5 text-small text-pretty text-fg-muted">
          {note ??
            "Paste this to an agent that has the Sidetone skill, the MCP server or sidetone."}
        </p>
      </div>
      <CodeBlock
        className="[&_pre]:break-words [&_pre]:whitespace-pre-wrap"
        code={prompt}
        label="Prompt"
      />
    </section>
  );
}
