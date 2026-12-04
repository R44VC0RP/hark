import { Link } from "react-router";
import { PageHeader } from "../../components/DashboardKit";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import {
  AgentsIcon,
  AppsIcon,
  CheckIcon,
  NotificationsIcon,
  OncallIcon,
} from "../../components/dashboard/icons";
import { PendingInvites } from "../../components/dashboard/PendingInvites";
import { primaryButtonSmall, secondaryButton } from "../../components/ui";
import { useDashboard } from "../../lib/dashboard";
import {
  byWhatIsNext,
  type RecipeId,
  type RecipeProgress,
  recipeProgress,
  useSetupFacts,
} from "./setup/progress";

const ICONS: Record<RecipeId, React.ReactNode> = {
  webhook: <NotificationsIcon />,
  agent: <AgentsIcon />,
  app: <AppsIcon />,
  oncall: <OncallIcon />,
};

/**
 * `/dashboard/setup`: one place to start anything Hark can do, reachable from
 * the shell at any time. Each card reads what the account already has, so it
 * offers the next step rather than starting over. A new account sees the
 * same cards on its home.
 */
export function Setup() {
  const data = useDashboard();
  const facts = useSetupFacts(data);
  return (
    <div className="max-w-[56rem]">
      <PageHeader
        description="Pick what you want Hark to do. Each takes a few steps, in any order, and ends with proof on your iPhone."
        title="Set up"
      />
      <PendingInvites className="mb-5" />
      <div className="mb-5">
        <PhoneStrip />
      </div>
      <RecipeCards recipes={byWhatIsNext(recipeProgress(data, facts))} />
    </div>
  );
}

/** The recipes as cards: what each gives you, what Hark already sees, and the next step. */
export function RecipeCards({
  recipes,
  headingLevel = 2,
}: {
  recipes: RecipeProgress[];
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {recipes.map((recipe) => {
        const finished = recipe.done === recipe.total;
        return (
          <li className="hark-glass flex flex-col rounded-3xl p-5" key={recipe.id}>
            <div className="flex items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-white">
                {ICONS[recipe.id]}
              </span>
              <Heading className="min-w-0 flex-1 text-[17px] leading-6 font-medium text-white">
                {recipe.title}
              </Heading>
              {recipe.done > 0 ? (
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[13px] leading-5 tabular-nums ${
                    finished
                      ? "bg-mint/12 text-mint ring-1 ring-mint/40 ring-inset"
                      : "bg-white/12 text-white"
                  }`}
                >
                  {finished ? "Done" : `${recipe.done} of ${recipe.total}`}
                </span>
              ) : null}
            </div>
            <p className="mt-3 flex-1 text-[15px] text-pretty text-ink-muted">{recipe.summary}</p>
            {recipe.status ? (
              <p className="mt-3 flex items-start gap-1.5 text-sm text-ink">
                <span className="mt-0.5 text-mint">
                  <CheckIcon />
                </span>
                {recipe.status}
              </p>
            ) : null}
            <div className="mt-4">
              <Link className={finished ? secondaryButton : primaryButtonSmall} to={recipe.to}>
                {recipe.action}
              </Link>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
