import type { OncallGroupDto, OncallPersonDto, TeamMemberDto } from "@hark/contracts";
import { Fragment } from "react";
import { durationLabel, firstName, nameList, PersonStack, relativeFuture } from "../DashboardKit";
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
        const other =
          step.groupId && step.groupId !== group.id
            ? groups.find((item) => item.id === step.groupId)
            : null;
        const person = other ? (other.current?.person ?? null) : current;
        const where = other
          ? other.name
          : step.groupId && step.groupId !== group.id
            ? "another group"
            : null;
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
      text: `Still nobody after the last step? Hark waits ${wait} and starts again from step 1${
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
  const tracking = activeStep !== undefined;
  return (
    <div>
      <ol>
        {steps.map((step, index) => {
          const next = steps[index + 1];
          const active = tracking && index === activeStep;
          const passed = tracking && index < (activeStep ?? 0);
          return (
            <li className="relative flex gap-3.5" key={step.number}>
              {next ? (
                <span
                  aria-hidden="true"
                  className="absolute top-9 bottom-1 left-[15px] w-px bg-line-strong"
                />
              ) : null}
              <span
                className={`grid size-8 shrink-0 place-items-center rounded-full text-sm font-medium tabular-nums ${
                  active
                    ? "bg-white text-green"
                    : passed
                      ? "bg-white/20 text-white"
                      : "text-white ring-1 ring-line-strong ring-inset"
                }`}
              >
                <span className="sr-only">Step </span>
                {step.number}
              </span>
              <div className={`min-w-0 flex-1 ${next ? "pb-4" : ""}`}>
                <div className="flex min-h-8 items-start justify-between gap-3">
                  <div className="min-w-0 pt-1">
                    <p className="leading-6 font-medium text-white">{step.title}</p>
                    {active ? (
                      <p className="my-1">
                        <span className="inline-block rounded-full bg-white px-2 py-0.5 text-[12px] leading-4 font-medium text-green">
                          This page is here
                        </span>
                      </p>
                    ) : null}
                    {step.detail ? (
                      <p className="text-[13px] text-ink-faint">{step.detail}</p>
                    ) : null}
                  </div>
                  <div className="pt-1">
                    <PersonStack people={step.people} />
                  </div>
                </div>
                {next?.waitMinutes ? (
                  <p
                    className={`mt-2.5 flex items-center gap-1.5 text-[13px] ${
                      active ? "text-white" : "text-ink-muted"
                    }`}
                  >
                    <ClockIcon />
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
        <ul className="mt-4 space-y-1.5 border-t border-line pt-4">
          {rules.map((rule) => (
            <li className="flex gap-2 text-sm leading-snug text-ink-muted" key={rule.text}>
              <span className="mt-0.5 text-ink-faint">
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
    <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 text-[13px]">
      {steps.map((step) => (
        <Fragment key={step.number}>
          {step.waitMinutes !== null ? (
            <li className="whitespace-nowrap text-ink-faint">
              <span aria-hidden="true">→ </span>
              <span className="sr-only">then after </span>
              {waitLabel(step.waitMinutes)}
              <span aria-hidden="true"> →</span>
            </li>
          ) : null}
          <li
            className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-white/8 pr-2.5 pl-1 text-ink"
            title={step.detail ? `${step.title}: ${step.detail}` : step.title}
          >
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-white/16 text-[11px] font-medium text-white tabular-nums">
              {step.number}
            </span>
            <span className="truncate">{step.short}</span>
          </li>
        </Fragment>
      ))}
    </ol>
  );
}
