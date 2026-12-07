import { type ReactNode, useLayoutEffect, useState } from "react";
import {
  AgentsIcon,
  AppsIcon,
  ClockIcon,
  DevicesIcon,
  DocsIcon,
  ExternalIcon,
  HomeIcon,
  NotificationsIcon,
  NowIcon,
  OncallIcon,
  PagesIcon,
  PeopleIcon,
  PlusIcon,
  RepeatIcon,
  SettingsIcon,
  SourcesIcon,
} from "../components/dashboard/icons";
import {
  ArrowUpRightIcon,
  Avatar,
  AvatarStack,
  Badge,
  Breadcrumbs,
  Button,
  Card,
  CardText,
  CardTitle,
  Checkbox,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpDownIcon,
  Chip,
  CloseIcon,
  CodeBlock,
  ConfirmDialog,
  CopyField,
  Count,
  Dialog,
  DialogFooter,
  Divider,
  DropdownMenu,
  EmptyState,
  Field,
  FormError,
  IconButton,
  Input,
  Kbd,
  KeyValueList,
  KeyValueRow,
  MenuDivider,
  menuItemStyles,
  Pagination,
  Progress,
  RadioGroup,
  SearchIcon,
  SearchInput,
  SegmentedControl,
  Select,
  SidebarIcon,
  SidebarItem,
  SidebarLabel,
  SidebarNav,
  Skeleton,
  Spinner,
  StatusDot,
  Switch,
  sidebarLinkStyles,
  Table,
  TableCell,
  type TableColumn,
  TableEmpty,
  TableRow,
  TableSkeleton,
  Tabs,
  Textarea,
  Timeline,
  TimelineItem,
  type Tone,
} from "../ui";

/**
 * Development only (`/dev/ui`): every component of the UI system, in every
 * variant and state, on both surfaces it can sit on. It renders the real
 * components, so it is also where a change to one of them is checked.
 */

const TONES: Tone[] = ["critical", "warning", "notice", "calm", "ok", "info", "neutral"];
const PEOPLE = [
  { name: "Jordan Rivera" },
  { name: "Priya Shah" },
  { name: "Sam Okafor" },
  { name: "Diego Alvarez" },
  { name: "Alex Kim" },
];
const COLUMNS: TableColumn[] = [
  { key: "name", header: "Name" },
  { key: "status", header: "Status", width: 150 },
  { key: "share", header: "Share", width: 180 },
  { key: "action", header: "Action", width: 110, align: "end", quiet: true },
];
const ICONS: Array<{ name: string; icon: ReactNode }> = [
  { name: "Now", icon: <NowIcon /> },
  { name: "Pages", icon: <PagesIcon /> },
  { name: "On call", icon: <OncallIcon /> },
  { name: "Sources", icon: <SourcesIcon /> },
  { name: "People", icon: <PeopleIcon /> },
  { name: "Apps", icon: <AppsIcon /> },
  { name: "Settings", icon: <SettingsIcon /> },
  { name: "Home", icon: <HomeIcon /> },
  { name: "Notifications", icon: <NotificationsIcon /> },
  { name: "Agents", icon: <AgentsIcon /> },
  { name: "Devices", icon: <DevicesIcon /> },
  { name: "Docs", icon: <DocsIcon /> },
  { name: "Plus", icon: <PlusIcon /> },
  { name: "Clock", icon: <ClockIcon /> },
  { name: "External", icon: <ExternalIcon /> },
  { name: "Repeat", icon: <RepeatIcon /> },
  { name: "Search", icon: <SearchIcon /> },
  { name: "Check", icon: <CheckIcon /> },
  { name: "ChevronRight", icon: <ChevronRightIcon /> },
  { name: "ChevronDown", icon: <ChevronDownIcon /> },
  { name: "UpDown", icon: <ChevronUpDownIcon /> },
  { name: "Sidebar", icon: <SidebarIcon /> },
  { name: "Close", icon: <CloseIcon /> },
  { name: "ArrowUpRight", icon: <ArrowUpRightIcon /> },
];

/** One component, shown on the shell and on the well. */
function Specimen({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-6 gap-y-3 border-t border-edge py-6 lg:grid-cols-[160px_minmax(0,1fr)_minmax(0,1fr)]">
      <h2 className="text-body font-medium text-fg">{name}</h2>
      <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-card p-4">{children}</div>
      <div className="sunk flex min-w-0 flex-wrap items-center gap-3 rounded-card bg-well p-4">
        {children}
      </div>
    </section>
  );
}

export default function Gallery() {
  const [segment, setSegment] = useState("open");
  const [tab, setTab] = useState("overview");
  const [checked, setChecked] = useState(true);
  const [sw, setSw] = useState(true);
  const [radio, setRadio] = useState("fan_out");
  const [group, setGroup] = useState("all");
  const [query, setQuery] = useState("");
  const [text, setText] = useState("");
  const [page, setPage] = useState(3);
  const [progress, setProgress] = useState(40);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useLayoutEffect(() => {
    document.documentElement.dataset.ui = "dark";
    return () => {
      delete document.documentElement.dataset.ui;
    };
  }, []);

  return (
    <div className="scroll-area h-dvh bg-shell font-ui text-body text-fg" data-ui="dark">
      <div className="mx-auto max-w-[1200px] px-6 pt-8 pb-24">
        <h1 className="text-title font-medium">Sidetone UI</h1>
        <p className="mt-1 mb-6 text-fg-muted">
          Each component on the shell (left) and on the content well (right).
        </p>

        <Specimen name="Button">
          <Button variant="primary">Primary</Button>
          <Button>Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Delete</Button>
          <Button icon={<ArrowUpRightIcon />}>With icon</Button>
          <Button disabled variant="primary">
            Disabled
          </Button>
          <Button disabled>Disabled</Button>
          <Button loading>Saving changes</Button>
          <Button loading variant="primary">
            Saving changes
          </Button>
          <Button
            loading={loading}
            onClick={() => {
              setLoading(true);
              window.setTimeout(() => setLoading(false), 1500);
            }}
          >
            Press to load
          </Button>
          <Button size="sm">Small</Button>
          <Button size="sm" variant="primary">
            Small
          </Button>
        </Specimen>

        <Specimen name="IconButton">
          <IconButton icon={<SidebarIcon />} label="Toggle sidebar" />
          <IconButton icon={<SidebarIcon />} label="Toggle sidebar" variant="secondary" />
          <IconButton icon={<SearchIcon />} label="Search" size="sm" />
          <IconButton icon={<SearchIcon />} label="Search" size="sm" variant="secondary" />
          <IconButton disabled icon={<SidebarIcon />} label="Disabled" variant="secondary" />
        </Specimen>

        <Specimen name="Badge, StatusDot">
          {TONES.map((tone) => (
            <Badge key={tone} tone={tone}>
              {tone}
            </Badge>
          ))}
          <Badge dot={false}>No dot</Badge>
          {TONES.map((tone) => (
            <StatusDot key={`dot-${tone}`} tone={tone} />
          ))}
        </Specimen>

        <Specimen name="Chip, Count, Kbd">
          <Chip>New</Chip>
          <Count value={3} />
          <Count value={16} />
          <Count value={120} />
          <Kbd>/</Kbd>
          <Kbd>Esc</Kbd>
        </Specimen>

        <Specimen name="SegmentedControl">
          <SegmentedControl
            label="Filter"
            onChange={setSegment}
            options={[
              { value: "open", label: "Open", count: 3 },
              { value: "triggered", label: "Triggered", count: 2 },
              { value: "resolved", label: "Resolved" },
              { value: "all", label: "All" },
            ]}
            value={segment}
          />
        </Specimen>

        <Specimen name="Tabs">
          <Tabs
            className="w-full"
            items={[
              { value: "overview", label: "Overview" },
              { value: "received", label: "Received", count: 14 },
              { value: "setup", label: "Setup" },
              { value: "disabled", label: "Archived", disabled: true },
            ]}
            label="Example tabs"
            onChange={setTab}
            value={tab}
          />
        </Specimen>

        <Specimen name="Search, Select, Menu">
          <SearchInput
            className="w-56"
            label="Search"
            onChange={setQuery}
            shortcut="/"
            value={query}
          />
          <Select
            aria-label="Group"
            className="w-44"
            onValueChange={setGroup}
            options={[
              { value: "all", label: "All groups" },
              { value: "primary", label: "Platform primary" },
              { value: "db", label: "Database secondary" },
              { value: "archived", label: "Legacy ops", disabled: true },
            ]}
            value={group}
          />
          <Select
            aria-label="Disabled select"
            className="w-36"
            disabled
            options={[{ value: "x", label: "Disabled" }]}
            value="x"
          />
          <DropdownMenu
            label="Example menu"
            trigger={(props) => (
              <Button {...props}>
                <span>Menu</span>
                <ChevronDownIcon className="text-fg-muted" />
              </Button>
            )}
          >
            {(close) => (
              <>
                <button className={menuItemStyles} onClick={close} role="menuitem" type="button">
                  <PlusIcon /> New source
                </button>
                <button className={menuItemStyles} onClick={close} role="menuitem" type="button">
                  <RepeatIcon /> Rotate URL
                </button>
                <MenuDivider />
                <button
                  className={`${menuItemStyles} text-critical-fg`}
                  onClick={close}
                  role="menuitem"
                  type="button"
                >
                  Delete
                </button>
              </>
            )}
          </DropdownMenu>
        </Specimen>

        <Specimen name="Input, Textarea, Field">
          <div className="w-full space-y-3">
            <Field hint="Shown as the sender on your iPhone." label="Service name" reserveMessage>
              <Input onChange={(e) => setText(e.target.value)} placeholder="Grafana" value={text} />
            </Field>
            <Field error="Enter a valid HTTPS URL." label="Webhook URL" optional>
              <Input defaultValue="http://bad" invalid mono />
            </Field>
            <Field label="Note">
              <Textarea placeholder="What changed and how it was resolved." rows={2} />
            </Field>
            <FormError message="Could not save changes. Try again." />
          </div>
        </Specimen>

        <Specimen name="Checkbox, Switch, Radio">
          <div className="flex w-full flex-col gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <Checkbox checked={checked} label="Checked" onChange={setChecked} />
              <Checkbox checked={false} label="Unchecked" onChange={() => {}} />
              <Checkbox checked disabled label="Disabled" onChange={() => {}} />
            </div>
            <Divider />
            <div className="flex flex-wrap items-center gap-5">
              <Switch
                checked={sw}
                description="Re-alert every 60 s until claimed."
                label="Ring until acknowledged"
                onChange={setSw}
              />
              <Switch checked={false} disabled label="Disabled" onChange={() => {}} />
            </div>
            <Divider />
            <RadioGroup
              label="Escalation mode"
              onChange={setRadio}
              options={[
                { value: "fan_out", label: "Fan out" },
                { value: "hand_off", label: "Hand off" },
              ]}
              orientation="horizontal"
              value={radio}
            />
          </div>
        </Specimen>

        <Specimen name="CopyField, CodeBlock">
          <div className="w-full space-y-3">
            <CopyField
              label="Webhook URL"
              secret
              value="https://sidetone.page/hooks/whk_demo_token"
            />
            <CodeBlock
              code={`curl -X POST https://sidetone.page/hooks/whk_demo \\\n  -H 'Content-Type: application/json' \\\n  -d '{"body":"Deploy finished"}'`}
              label="curl"
            />
          </div>
        </Specimen>

        <Specimen name="Dialog">
          <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
          <Button onClick={() => setConfirmOpen(true)} variant="danger">
            Confirm delete
          </Button>
        </Specimen>

        <Specimen name="Progress">
          <div className="w-48">
            <Progress label="Example" value={progress} />
          </div>
          <Button
            onClick={() => setProgress((value) => (value >= 100 ? 10 : value + 30))}
            size="sm"
          >
            Advance
          </Button>
          <div className="w-32">
            <Progress label="Full" value={100} />
          </div>
        </Specimen>

        <Specimen name="Avatar, AvatarStack">
          <Avatar name="Jordan Rivera" size="xs" />
          <Avatar name="Jordan Rivera" />
          <Avatar name="Jordan Rivera" size="md" />
          <Avatar name="Northwind Platform" shape="square" size="md" />
          <AvatarStack people={PEOPLE.slice(0, 2)} />
          <AvatarStack people={PEOPLE} />
          <AvatarStack people={PEOPLE} size="xs" />
        </Specimen>

        <Specimen name="Skeleton, Spinner">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="size-9 rounded-control" />
          <Skeleton className="size-6 rounded-full" />
          <Spinner />
        </Specimen>

        <Specimen name="Breadcrumbs">
          <Breadcrumbs
            items={[
              <a href="#top" key="a">
                Northwind Platform
              </a>,
              <a href="#top" key="b">
                Pages
              </a>,
              "API p99 latency above 2 s",
            ]}
          />
        </Specimen>

        <Specimen name="Pagination">
          <Pagination onPage={setPage} page={Math.min(page, 6)} pageCount={6} />
          <Pagination onPage={setPage} page={page} pageCount={24} />
        </Specimen>

        <Specimen name="KeyValue, Timeline">
          <div className="w-full space-y-4">
            <KeyValueList>
              <KeyValueRow label="Source" value="Grafana" />
              <KeyValueRow label="Dedup key" mono value="api-p99-us-east" />
            </KeyValueList>
            <Timeline>
              <TimelineItem meta="14:02" title="Paged Jordan Rivera" tone="critical" />
              <TimelineItem meta="14:04" title="Acknowledged by Jordan Rivera" tone="warning" />
              <TimelineItem last meta="14:18" title="Resolved by Grafana" tone="ok" />
            </Timeline>
          </div>
        </Specimen>

        <Specimen name="Card, EmptyState">
          <div className="w-full space-y-3">
            <Card>
              <CardTitle>Get Sidetone on your iPhone</CardTitle>
              <CardText>Pages ring your iPhone. None is signed in yet.</CardText>
              <Button className="mt-3" size="sm">
                Get the app
              </Button>
            </Card>
            <EmptyState
              action={
                <Button size="sm" variant="primary">
                  Add source
                </Button>
              }
              description="Connect Grafana, Sentry, Datadog, or any webhook URL."
              icon={<SourcesIcon />}
              title="No sources yet"
            />
          </div>
        </Specimen>

        <Specimen name="Sidebar Items">
          <div className="w-60">
            <SidebarNav label="Sample navigation">
              <SidebarItem>
                <a aria-current="page" className={sidebarLinkStyles} href="#top">
                  <SidebarLabel icon={<PagesIcon />} trailing={<Count value={3} />}>
                    Pages
                  </SidebarLabel>
                </a>
              </SidebarItem>
              <SidebarItem>
                <a className={sidebarLinkStyles} href="#top">
                  <SidebarLabel icon={<OncallIcon />}>On call</SidebarLabel>
                </a>
              </SidebarItem>
              <SidebarItem>
                <a className={sidebarLinkStyles} href="#top">
                  <SidebarLabel icon={<SettingsIcon />}>Settings</SidebarLabel>
                </a>
              </SidebarItem>
            </SidebarNav>
          </div>
        </Specimen>

        <section className="grid gap-x-6 gap-y-3 border-t border-edge py-6 lg:grid-cols-[160px_minmax(0,1fr)]">
          <div>
            <h2 className="text-body font-medium text-fg">Icons</h2>
            <p className="mt-1 text-small text-fg-muted">Hover any tile to preview.</p>
          </div>
          <div className="sunk grid grid-cols-3 gap-2 rounded-card bg-well p-4 sm:grid-cols-6 md:grid-cols-8">
            {ICONS.map(({ name, icon }) => (
              <div
                className="flex cursor-default flex-col items-center justify-center gap-2 rounded-control border border-edge bg-band/60 px-2 py-3 text-fg-muted t-quick hover:border-edge-strong hover:bg-control hover:text-fg"
                data-icon-trigger=""
                key={name}
              >
                {icon}
                <span className="truncate text-micro">{name}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="grid gap-x-6 gap-y-3 border-t border-edge py-6 lg:grid-cols-[160px_minmax(0,1fr)]">
          <h2 className="text-body font-medium text-fg">Table</h2>
          <div className="sunk min-w-0 rounded-card bg-well p-4">
            <Table columns={COLUMNS} label="Sample rows" rows={3}>
              {PEOPLE.slice(0, 3).map((person, index) => (
                <TableRow key={person.name}>
                  <TableCell>{person.name}</TableCell>
                  <TableCell>
                    <Badge tone={TONES[index]}>{TONES[index]}</Badge>
                  </TableCell>
                  <TableCell>
                    <Progress label={`${person.name}'s share`} value={30 + index * 25} />
                  </TableCell>
                  <TableCell align="end">
                    <Button size="sm">Open</Button>
                  </TableCell>
                </TableRow>
              ))}
            </Table>
            <div className="h-6" />
            <Table columns={COLUMNS} label="Loading rows" rows={2}>
              <TableSkeleton columns={COLUMNS} rows={2} />
            </Table>
            <div className="h-6" />
            <Table columns={COLUMNS} label="No rows" rows={2}>
              <TableEmpty columns={COLUMNS} title="Nothing here">
                What the table says when it has no rows.
              </TableEmpty>
            </Table>
          </div>
        </section>
      </div>

      <Dialog
        description="Creates a webhook URL that pages whoever is on call."
        footer={
          <DialogFooter>
            <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={() => setDialogOpen(false)} variant="primary">
              Create source
            </Button>
          </DialogFooter>
        }
        onClose={() => setDialogOpen(false)}
        open={dialogOpen}
        title="Add alert source"
      >
        <Field label="Name">
          <Input data-autofocus placeholder="Grafana" />
        </Field>
      </Dialog>

      <ConfirmDialog
        confirmLabel="Remove source"
        danger
        description="The webhook URL stops working immediately."
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => setConfirmOpen(false)}
        open={confirmOpen}
        title="Remove Grafana?"
      />
    </div>
  );
}
