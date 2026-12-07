import type { OncallGroupDto, OncallPersonDto, TeamMemberDto } from "@hark/contracts";
import { Fragment } from "react";
import { AvatarStack, Badge, Chip, cn } from "../../ui";
import { durationLabel, firstName, nameList, relativeFuture } from "../DashboardKit";
import { ClockIcon, RepeatIcon } from "./icons";
import { nextPersonInRotation } from "./schedule";

/**
 * A group's escalation as a ladder: who is paged first, how long each step
 * waits for an acknowledgement, and who is paged next. The API calls these
 * levels 0..n; people read them as steps 1..n+1.
 */

export interface LadderStep {
  /** 1-based, as shown. */
  number: number;
  /** Minutes the step before has to acknowledge before this one starts; `null` for step 1. */
  waitMinutes: number | null;
  title: string;
  /** A few words for small spaces, e.g. "Next person". */
  short: string;
  /** Who that is right now, or how many people. */
  detail: string | null;
  people: OncallPersonDto[];
}

/** Waited before the last-resort page when a group has no steps (the server's default). */
const DEFAULT_FINAL_WAIT_MINUTES = 5;

const waitLabel = (minutes: number) => durationLabel(minutes * 60_000);
const peopleCount = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

export function ladderSteps(
  group: OncallGroupDto,
  groups: OncallGroupDto[],
  members: TeamMemberDto[],
  now: number,
): LadderStep[] {
  const current = group.current?.person ?? null;
  const steps: LadderStep[] = [
    {
      number: 1,
      waitMinutes: null,
      title: "Whoever is on call",
      short: current ? `On call: ${firstName(current.name)}` : "On call",
      detail: current
        ? `${current.name} right now`
        : "Nobody is on call right now, so everyone in the group is paged",
      people: current ? [current] : group.rotation.members,
    },
  ];
  group.escalation.forEach((step, index) => {
    const base = { number: index + 2, waitMinutes: step.afterMinutes };
    switch (step.target) {
      case "next": {
        const next = nextPersonInRotation(group, now);
        steps.push({
          ...base,
          title: "The next person in the rotation",
          short: next ? `Next: ${firstName(next.name)}` : "Next person",
          detail: next ? `${next.name} right now` : "Nobody else is in the rotation yet",
          people: next ? [next] : [],
        });
        break;
      }
      case "oncall": {
        const isOtherGroup = Boolean(step.groupId && step.groupId !== group.id);
        const other = isOtherGroup ? groups.find((item) => item.id === step.groupId) : null;
        const person = isOtherGroup ? (other?.current?.person ?? null) : current;
        const where = other ? other.name : isOtherGroup ? "another group" : null;
        steps.push({
          ...base,
          title: where ? `Whoever is on call in ${where}` : "Whoever is on call, again",
          short: where ? `On call in ${where}` : "On call again",
          detail: person ? `${person.name} right now` : "Nobody right now",
          people: person ? [person] : [],
        });
        break;
      }
      case "people": {
        const people = (step.userIds ?? []).map(
          (userId): OncallPersonDto =>
            members.find((member) => member.userId === userId) ?? {
              userId,
              name: "A former member",
              image: null,
            },
        );
        steps.push({
          ...base,
          title: nameList(people.map((person) => person.name)) || "Nobody chosen yet",
          short:
            nameList(
              people.map((person) => firstName(person.name)),
              2,
            ) || "Nobody",
          detail: people.length > 1 ? "All at once" : null,
          people,
        });
        break;
      }
      case "group":
        steps.push({
          ...base,
          title: "Everyone in this group",
          short: "Whole group",
          detail: `${peopleCount(group.rotation.members.length)}, all at once`,
          people: group.rotation.members,
        });
        break;
      case "team":
        steps.push({
          ...base,
          title: "The whole team",
          short: "Whole team",
          detail: `${peopleCount(members.length)}, all at once`,
          people: members,
        });
        break;
    }
  });
  return steps;
}

/** "30 s", "1 min", "90 s", "5 min". */
export function intervalLabel(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
}

/** What happens after the last step, and how phones ring, as plain sentences. */
export function ladderRules(
  group: OncallGroupDto,
): { kind: "repeat" | "ring" | "note"; text: string }[] {
  const steps = group.escalation.length;
  const loops = steps > 0 ? (group.escalationLoops ?? 0) : 0;
  const final = group.escalationFinal ?? "none";
  const wait = waitLabel(group.escalation[0]?.afterMinutes ?? DEFAULT_FINAL_WAIT_MINUTES);
  const rules: { kind: "repeat" | "ring" | "note"; text: string }[] = [];
  if (loops > 0) {
    rules.push({
      kind: "repeat",
      text: `Still nobody after the last step? Sidetone waits ${wait} and starts again from step 1${
        loops === 1 ? ", once." : `, up to ${loops} times.`
      }`,
    });
  }
  if (final !== "none") {
    rules.push({
      kind: "repeat",
      text: `Last resort: ${wait} later, everyone in the ${final} is paged once.`,
    });
  }
  if (steps === 0 && final === "none") {
    rules.push({
      kind: "note",
      text: "Nobody else is paged if this goes unanswered. Add a step so a page can't be missed.",
    });
  }
  if (steps > 0) {
    rules.push({
      kind: "note",
      text:
        group.escalationMode === "hand_off"
          ? "Each new step takes over: people paged earlier stop ringing."
          : "People paged at earlier steps keep ringing while new steps join.",
    });
  }
  if (group.ringIntervalSeconds !== undefined && group.ringMaxRepeats !== undefined) {
    rules.push({
      kind: "ring",
      text:
        group.ringMaxRepeats === 0
          ? "Each person gets one alert. It doesn't repeat."
          : `Phones ring again every ${intervalLabel(group.ringIntervalSeconds)}, up to ${
              group.ringMaxRepeats
            } ${group.ringMaxRepeats === 1 ? "time" : "times"}, until someone acknowledges.`,
    });
  }
  return rules;
}

/**
 * The ladder, top to bottom. On a page's own screen `activeStep` (the API's
 * level, 0-based) marks where that page is and `nextAt` when the next step
 * starts.
 */
export function EscalationLadder({
  group,
  groups,
  members,
  now,
  activeStep,
  nextAt,
}: {
  group: OncallGroupDto;
  groups: OncallGroupDto[];
  members: TeamMemberDto[];
  now: number;
  activeStep?: number;
  nextAt?: string | null;
}) {
  const steps = ladderSteps(group, groups, members, now);
  const rules = ladderRules(group);
  const tracking = activeStep !== undefined && steps.length > 0;
  const normalizedStep = tracking ? Math.max(0, activeStep) : 0;
  const loops = group.escalation.length > 0 ? (group.escalationLoops ?? 0) : 0;
  const maxLoopedStep = steps.length * (loops + 1) - 1;
  const activeIndex = tracking
    ? normalizedStep <= maxLoopedStep
      ? normalizedStep % steps.length
      : steps.length - 1
    : -1;
  const activeRound =
    tracking && normalizedStep >= steps.length && normalizedStep <= maxLoopedStep
      ? Math.floor(normalizedStep / steps.length) + 1
      : 1;
  return (
    <div>
      <ol>
        {steps.map((step, index) => {
          const next = steps[index + 1];
          const active = tracking && index === activeIndex;
          const passed = tracking && index < activeIndex;
          return (
            <li className="relative flex gap-3.5" key={step.number}>
              {next ? (
                <span
                  aria-hidden="true"
                  className="absolute top-8 bottom-1 left-3.5 w-px -translate-x-1/2 bg-edge"
                />
              ) : null}
              {active ? (
                <span className="raised-primary inline-flex size-7 shrink-0 items-center justify-center rounded-badge text-small font-medium text-primary-fg tabular-nums">
                  <span className="sr-only">Step </span>
                  {step.number}
                </span>
              ) : passed ? (
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-badge border border-edge bg-band text-small font-medium text-fg-muted tabular-nums">
                  <span className="sr-only">Step </span>
                  {step.number}
                </span>
              ) : (
                <Chip className="size-7">
                  <span className="sr-only">Step </span>
                  {step.number}
                </Chip>
              )}
              <div className={cn("min-w-0 flex-1", next && "pb-4")}>
                <div className="flex min-h-7 items-start justify-between gap-3">
                  <div className="min-w-0 pt-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-body font-medium text-fg">{step.title}</p>
                      {active ? (
                        <Badge tone="info">
                          {activeRound > 1
                            ? `This page is here · round ${activeRound}`
                            : "This page is here"}
                        </Badge>
                      ) : null}
                    </div>
                    {step.detail ? (
                      <p className="mt-0.5 text-small text-fg-muted">{step.detail}</p>
                    ) : null}
                  </div>
                  <div className="shrink-0 pt-0.5">
                    <AvatarStack max={4} people={step.people} size="sm" />
                  </div>
                </div>
                {next?.waitMinutes ? (
                  <p
                    className={cn(
                      "mt-2 flex items-center gap-1.5 text-small",
                      active ? "text-fg" : "text-fg-muted",
                    )}
                  >
                    <ClockIcon className="text-fg-disabled" />
                    {active && nextAt
                      ? `Next step ${relativeFuture(nextAt)} unless someone acknowledges`
                      : `If nobody acknowledges within ${waitLabel(next.waitMinutes)}`}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {rules.length > 0 ? (
        <ul className="mt-4 space-y-1.5 border-t border-edge pt-4">
          {rules.map((rule) => (
            <li className="flex gap-2 text-small leading-snug text-fg-muted" key={rule.text}>
              <span className="mt-0.5 shrink-0 text-fg-disabled">
                {rule.kind === "repeat" ? (
                  <RepeatIcon />
                ) : rule.kind === "ring" ? (
                  <ClockIcon />
                ) : (
                  <span aria-hidden="true" className="grid size-4 place-items-center">
                    <span className="size-1 rounded-full bg-current" />
                  </span>
                )}
              </span>
              <span className="text-pretty">{rule.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The same ladder on one wrapping line, for lists of groups. */
export function LadderSummary({
  group,
  groups,
  members,
  now,
}: {
  group: OncallGroupDto;
  groups: OncallGroupDto[];
  members: TeamMemberDto[];
  now: number;
}) {
  const steps = ladderSteps(group, groups, members, now);
  return (
    <ol className="flex flex-wrap items-center gap-1.5 text-small">
      {steps.map((step) => (
        <Fragment key={step.number}>
          {step.waitMinutes !== null ? (
            <li className="whitespace-nowrap text-fg-muted tabular-nums">
              <span aria-hidden="true">→ </span>
              <span className="sr-only">then after </span>
              {waitLabel(step.waitMinutes)}
              <span aria-hidden="true"> →</span>
            </li>
          ) : null}
          <li
            className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-badge border border-edge bg-track pr-2.5 pl-1 text-fg"
            title={step.detail ? `${step.title}: ${step.detail}` : step.title}
          >
            <span className="grid size-5 shrink-0 place-items-center rounded-inner border border-edge-strong bg-control text-micro font-medium text-fg tabular-nums">
              {step.number}
            </span>
            <span className="truncate">{step.short}</span>
          </li>
        </Fragment>
      ))}
    </ol>
  );
}
