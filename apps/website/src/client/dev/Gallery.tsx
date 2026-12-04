import { type ReactNode, useLayoutEffect, useState } from "react";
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
  Chip,
  Count,
  DropdownMenu,
  IconButton,
  Kbd,
  MenuDivider,
  menuItemStyles,
  Pagination,
  Progress,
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
  sidebarLinkStyles,
  Table,
  TableCell,
  type TableColumn,
  TableEmpty,
  TableRow,
  TableSkeleton,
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
  const [checked, setChecked] = useState(true);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(3);
  const [progress, setProgress] = useState(40);
  const [loading, setLoading] = useState(false);

  useLayoutEffect(() => {
    document.documentElement.dataset.ui = "dark";
    return () => {
      delete document.documentElement.dataset.ui;
    };
  }, []);

  return (
    <div className="scroll-area h-dvh bg-shell font-ui text-body text-fg" data-ui="dark">
      <div className="mx-auto max-w-[1200px] px-6 py-8">
        <h1 className="text-title font-medium">Hark UI</h1>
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
          <IconButton icon={<SidebarIcon />} label="Ghost" />
          <IconButton icon={<SidebarIcon />} label="Secondary" variant="secondary" />
          <IconButton icon={<SearchIcon />} label="Small" size="sm" />
          <IconButton icon={<SearchIcon />} label="Small secondary" size="sm" variant="secondary" />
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
            <StatusDot key={tone} tone={tone} />
          ))}
        </Specimen>

        <Specimen name="Chip, Count, Kbd">
          <Chip>New</Chip>
          <Count value={3} />
          <Count value={16} />
          <Count value={240} />
          <Kbd>/</Kbd>
          <Kbd>Esc</Kbd>
        </Specimen>

        <Specimen name="SegmentedControl">
          <SegmentedControl
            label="Example filter"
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

        <Specimen name="SearchInput, Select">
          <SearchInput
            className="w-56"
            label="Search"
            onChange={setQuery}
            shortcut="/"
            value={query}
          />
          <SearchInput
            className="w-56"
            label="Search"
            onChange={setQuery}
            size="md"
            value={query}
          />
          <Select aria-label="Example" className="w-40">
            <option>All groups</option>
            <option>Platform primary</option>
          </Select>
          <Select aria-label="Example" className="w-40" disabled>
            <option>Disabled</option>
          </Select>
        </Specimen>

        <Specimen name="Checkbox">
          <Checkbox checked={checked} label="Checked, press me" onChange={setChecked} />
          <Checkbox checked={false} label="Unchecked" onChange={() => {}} />
          <Checkbox
            aria-label="No label"
            checked={!checked}
            onChange={(value) => setChecked(!value)}
          />
          <Checkbox checked disabled label="Disabled" onChange={() => {}} />
          <Checkbox checked={false} disabled label="Disabled" onChange={() => {}} />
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
            <Progress label="Empty" value={0} />
          </div>
          <div className="w-32">
            <Progress label="Full" value={100} />
          </div>
        </Specimen>

        <Specimen name="Avatar, AvatarStack">
          <Avatar name="Jordan Rivera" size="xs" />
          <Avatar name="Jordan Rivera" />
          <Avatar name="Jordan Rivera" size="md" />
          <Avatar name="Northwind Platform" shape="square" size="md" />
          <Avatar name="Northwind Platform" shape="square" />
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
              "Pages",
            ]}
          />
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
          <Pagination onNext={() => {}} onPage={() => {}} page={1} pageCount={1} />
          <Pagination nextLoading onNext={() => {}} onPage={() => {}} page={2} pageCount={2} />
        </Specimen>

        <Specimen name="DropdownMenu">
          <DropdownMenu
            label="Example menu"
            trigger={(props) => <Button {...props}>Open a menu</Button>}
          >
            {(close) => (
              <>
                <button className={menuItemStyles} onClick={close} role="menuitem" type="button">
                  First item
                </button>
                <button className={menuItemStyles} onClick={close} role="menuitem" type="button">
                  Second item
                </button>
                <MenuDivider />
                <button
                  aria-disabled="true"
                  className={menuItemStyles}
                  role="menuitem"
                  type="button"
                >
                  Unavailable
                </button>
              </>
            )}
          </DropdownMenu>
        </Specimen>

        <Specimen name="Card">
          <Card className="w-60">
            <CardTitle>A card</CardTitle>
            <CardText>One group of content with a border. Never inside another card.</CardText>
            <Button className="mt-3" size="sm">
              Action
            </Button>
          </Card>
        </Specimen>

        <Specimen name="Sidebar items">
          <div className="w-60">
            <SidebarNav label="Example">
              <SidebarItem>
                <a aria-current="page" className={sidebarLinkStyles} href="#top">
                  <SidebarLabel icon={<SearchIcon />} trailing={<Count value={3} />}>
                    Current
                  </SidebarLabel>
                </a>
              </SidebarItem>
              <SidebarItem>
                <a className={sidebarLinkStyles} href="#top">
                  <SidebarLabel icon={<SidebarIcon />}>Another</SidebarLabel>
                </a>
              </SidebarItem>
            </SidebarNav>
          </div>
        </Specimen>

        <section className="border-t border-edge py-6">
          <h2 className="mb-4 text-body font-medium text-fg">Table</h2>
          <div className="sunk rounded-well bg-well p-6">
            <Table columns={COLUMNS} label="Example rows" rows={3}>
              {PEOPLE.slice(0, 3).map((person, index) => (
                <TableRow key={person.name}>
                  <TableCell>
                    <span className="block truncate font-medium">{person.name}</span>
                  </TableCell>
                  <TableCell>
                    <Badge tone={TONES[index] ?? "neutral"}>{TONES[index]}</Badge>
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
    </div>
  );
}
