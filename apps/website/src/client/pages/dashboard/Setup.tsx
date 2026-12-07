import { Link } from "react-router";
import { PageHeader } from "../../components/DashboardKit";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import {
  AgentsIcon,
  AppsIcon,
  NotificationsIcon,
  OncallIcon,
} from "../../components/dashboard/icons";
import { PendingInvites } from "../../components/dashboard/PendingInvites";
import { useDashboard } from "../../lib/dashboard";
import { Badge, buttonStyles, CheckIcon } from "../../ui";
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
 * `/dashboard/setup`: one place to start anything Sidetone can do, reachable from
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
        description="Pick what you want Sidetone to do. Each takes a few steps, in any order, and ends with proof on your iPhone."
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

/** The recipes as cards: what each gives you, what Sidetone already sees, and the next step. */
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
          <li className="flex flex-col rounded-card border border-edge bg-band p-5" key={recipe.id}>
            <div className="flex items-center gap-3">
              <span className="grid size-8 shrink-0 place-items-center rounded-control border border-edge-strong bg-control text-fg">
                {ICONS[recipe.id]}
              </span>
              <Heading className="min-w-0 flex-1 text-body font-medium text-pretty text-fg">
                {recipe.title}
              </Heading>
              {recipe.done > 0 ? (
                finished ? (
                  <Badge tone="ok">Done</Badge>
                ) : (
                  <Badge className="tabular-nums" dot={false} tone="neutral">
                    {recipe.done} of {recipe.total}
                  </Badge>
                )
              ) : null}
            </div>
            <p className="mt-3 flex-1 text-small text-pretty text-fg-muted">{recipe.summary}</p>
            {recipe.status ? (
              <p className="mt-3 flex items-start gap-2 text-small text-fg">
                <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-ok-fg" />
                <span className="min-w-0 text-pretty tabular-nums">{recipe.status}</span>
              </p>
            ) : null}
            <div className="mt-4 pt-1">
              <Link
                className={buttonStyles(
                  { variant: finished ? "secondary" : "primary" },
                  "max-w-full min-w-0",
                )}
                to={recipe.to}
              >
                <span className="min-w-0 truncate">{recipe.action}</span>
              </Link>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
