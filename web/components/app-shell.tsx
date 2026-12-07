import { Textarea } from "./ui/textarea";
import { z } from "zod";
import { stackList } from "../pages/stack";
import { agents } from "../../shared/skills";
import { request, ago, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { ConnectAgent, ConnectDialog } from "./connect-dialog";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { AgentLogo } from "./agent-logos";
import { useTheme, setTheme } from "../lib/theme";
import { Account } from "../session";
import {
  Menu,
  MenuTrigger,
  MenuItem,
  MenuLabel,
  MenuCaption,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuContent,
} from "./ui/menu";
import { SidebarFooter } from "./ui/sidebar";
import { useCallback, useContext, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import {
  ChevronsUpDown,
  Contact,
  ChartNoAxesColumn,
  Monitor,
  LifeBuoy,
  Sun,
  Moon,
  LogOut,
  Unplug,
  Layers,
  LayoutGrid,
  PanelLeft,
  Plug,
  Settings,
  UserRound,
} from "lucide-react";
import {
  Sidebar,
  SidebarGroup,
  SidebarAdd,
  SidebarHeader,
  SidebarItem,
} from "./ui/sidebar";
import { IconButton } from "./ui/icon-button";
import { Button } from "./ui/button";

export const views = [["/", "Skills", LayoutGrid]] as const;
export const workspace = [
  ["/people", "People", Contact],
  ["/usage", "Usage", ChartNoAxesColumn],
  ["/integrations", "Integrations", Plug],
  ["/settings", "Settings", Settings],
] as const;

function Feedback({ close }: { close: () => void }) {
  const [message, setMessage] = useState("");
  const action = useAction();
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent
        title="Feedback"
        className="top-[min(10rem,18vh)] translate-y-0"
      >
        <Textarea
          className="h-42"
          aria-label="Feedback"
          placeholder="What should we fix or add?"
          value={message}
          maxLength={4000}
          onChange={(e) => setMessage(e.target.value)}
        />
        {action.error && (
          <p role="alert" className="text-danger">
            {action.error}
          </p>
        )}
        <DialogFooter className="justify-end">
          <Button
            variant="primary"
            disabled={!message.trim() || action.busy}
            onClick={() =>
              action.run(async () => {
                await request("feedback", z.null(), "POST", { message });
                close();
              })
            }
          >
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function AppShell() {
  const [feedback, setFeedback] = useState(false);
  const theme = useTheme();
  const account = useContext(Account)!;
  const [desktopOpen, setDesktopOpen] = useState(() => {
    const stored = localStorage.getItem("sidebar-collapsed");
    return stored !== "true";
  });
  const [narrow, setNarrow] = useState(() => window.innerWidth < 768);
  const [mobileOpen, setMobileOpen] = useState(false);
  const open = narrow ? mobileOpen : desktopOpen;
  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth < 768);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  const [stackRevision, setStackRevision] = useState(0);
  const refreshStacks = useCallback(() => setStackRevision((v) => v + 1), []);
  const stacks = useResource("stacks", stackList, stackRevision);
  const newCount = stacks.data?.filter((s) => s.isNew).length ?? 0;
  const rail = (label: string) =>
    open
      ? {}
      : {
          title: label,
          "aria-label": label,
          className: "size-8 justify-center p-0",
        };
  const [connecting, setConnecting] = useState(false);
  const [revision, setRevision] = useState(0);
  const { data, error: agentError } = useResource("agents", agents, revision);
  const [disconnecting, setDisconnecting] = useState<string>();
  const disconnect = useAction();
  const { pathname } = useLocation();
  const toggle = (
    <IconButton
      aria-label={open ? "Collapse sidebar" : "Expand sidebar"}
      className="size-8"
      title={open ? "Collapse sidebar" : "Expand sidebar"}
      onClick={() => {
        if (narrow) setMobileOpen(!mobileOpen);
        else {
          localStorage.setItem("sidebar-collapsed", String(open));
          setDesktopOpen(!open);
        }
      }}
    >
      <PanelLeft />
    </IconButton>
  );
  const links = (items: typeof views | typeof workspace) =>
    items
      .filter(
        ([to]) =>
          to !== "/integrations" ||
          (account.session.githubEnabled &&
            account.session.workspace?.role === "admin"),
      )
      .map(([to, label, Icon]) => (
        <SidebarItem
          {...rail(label)}
          key={to}
          asChild
          icon={<Icon />}
          active={pathname === to}
        >
          <NavLink end to={to}>
            {open && label}
          </NavLink>
        </SidebarItem>
      ));
  return (
    <div className="relative flex h-dvh">
      <Sidebar
        collapsed={!open}
        className={
          "transition-[width] duration-200 motion-reduce:transition-none " +
          (narrow && open ? "absolute inset-y-0 left-0 z-30 shadow-lg" : "")
        }
        onKeyDown={(event) => {
          if (narrow && event.key === "Escape") setMobileOpen(false);
        }}
        onClick={(event) => {
          if (narrow && (event.target as HTMLElement).closest("a"))
            setMobileOpen(false);
        }}
      >
        <SidebarHeader
          className={open ? undefined : "h-auto flex-col gap-1 p-0"}
        >
          <Link
            to="/"
            title="Nimbase"
            className="grid size-8 place-items-center"
          >
            <img src="/mark.svg" className="size-6" alt="Nimbase" />
          </Link>
          {toggle}
        </SidebarHeader>
        <nav>
          <SidebarGroup>{links(views)}</SidebarGroup>
          <SidebarGroup caption={open ? "Stacks" : undefined}>
            {stacks.data
              ?.filter((s) => s.on)
              .map(({ name }) => (
                <SidebarItem
                  {...rail(name)}
                  key={name}
                  asChild
                  active={pathname === "/stacks/" + name}
                  icon={<Layers />}
                >
                  <NavLink className="font-mono" to={"/stacks/" + name}>
                    {open && name}
                  </NavLink>
                </SidebarItem>
              ))}
            <SidebarItem
              {...rail("All stacks")}
              meta={open && newCount > 0 ? newCount + " new" : undefined}
              asChild
              active={pathname === "/stacks"}
              icon={<Layers />}
            >
              <NavLink to="/stacks">{open && "All stacks"}</NavLink>
            </SidebarItem>
          </SidebarGroup>
          <SidebarGroup caption={open ? "Workspace" : undefined}>
            {links(workspace)}
          </SidebarGroup>
          <SidebarGroup caption={open ? "Agents" : undefined}>
            {data?.map(({ name, lastUsedAt }) => (
              <Menu key={name}>
                <MenuTrigger asChild>
                  <SidebarItem
                    asChild
                    icon={<AgentLogo name={name} />}
                    meta={open ? ago(lastUsedAt) : undefined}
                  >
                    <Button
                      variant="bare"
                      className={
                        open
                          ? "w-full justify-start font-normal"
                          : "size-8 justify-center p-0"
                      }
                      {...rail(name)}
                    >
                      {open && name}
                    </Button>
                  </SidebarItem>
                </MenuTrigger>
                <MenuContent width="sm" align="start">
                  <MenuItem danger onSelect={() => setDisconnecting(name)}>
                    <Unplug />
                    Disconnect
                  </MenuItem>
                </MenuContent>
              </Menu>
            ))}
            <SidebarAdd
              {...rail("Connect an agent")}
              onClick={() => setConnecting(true)}
            >
              {open && "Connect an agent"}
            </SidebarAdd>
          </SidebarGroup>
        </nav>
        <SidebarFooter className="grid gap-2">
          <SidebarItem asChild icon={<LifeBuoy />}>
            <Button
              variant="bare"
              className="w-full justify-start font-normal"
              {...rail("Feedback")}
              onClick={() => setFeedback(true)}
            >
              {open && "Feedback"}
            </Button>
          </SidebarItem>
          <hr className="border-line-soft" />
          <Menu>
            <MenuTrigger asChild>
              <Button
                variant="bare"
                className="rounded-row hover:bg-sub data-[state=open]:bg-sub text-ink h-auto w-full justify-between px-2.5 py-2 text-left font-normal"
                {...rail("Account")}
              >
                {open ? (
                  <>
                    <span>
                      {account.session.user?.name}
                      <span className="text-label text-ink-faint block">
                        {account.session.workspace?.name}
                      </span>
                    </span>
                    <ChevronsUpDown />
                  </>
                ) : (
                  <UserRound />
                )}
              </Button>
            </MenuTrigger>
            <MenuContent side="top" align="start">
              <MenuLabel>
                <span className="block truncate">
                  {account.session.user?.name}
                </span>
                <span className="text-caption text-ink-faint block truncate font-normal">
                  {account.session.user?.email}
                </span>
              </MenuLabel>
              <MenuSeparator />
              <MenuItem asChild>
                <Link to="/settings">
                  <Settings />
                  Settings
                </Link>
              </MenuItem>
              <MenuSeparator />
              <MenuCaption>Appearance</MenuCaption>
              <MenuRadioGroup
                aria-label="Appearance"
                value={theme}
                onValueChange={setTheme}
              >
                {(
                  [
                    ["system", "System", Monitor],
                    ["light", "Light", Sun],
                    ["dark", "Dark", Moon],
                  ] as const
                ).map(([value, label, Icon]) => (
                  <MenuRadioItem
                    key={value}
                    value={value}
                    onSelect={(event) => event.preventDefault()}
                  >
                    <Icon />
                    {label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
              <MenuSeparator />
              <MenuItem onSelect={account.signOut}>
                <LogOut />
                Sign out
              </MenuItem>
            </MenuContent>
          </Menu>
        </SidebarFooter>
      </Sidebar>
      {feedback && <Feedback close={() => setFeedback(false)} />}

      {connecting && (
        <ConnectDialog
          onClose={() => {
            setConnecting(false);
            setRevision((value) => value + 1);
          }}
        />
      )}
      {disconnecting && (
        <Dialog open onOpenChange={() => setDisconnecting(undefined)}>
          <DialogContent title={"Disconnect " + disconnecting + "?"}>
            <p>It loses access to your skills until you connect it again.</p>
            {disconnect.error && (
              <p role="alert" className="text-danger">
                {disconnect.error}
              </p>
            )}
            <DialogFooter>
              <Button
                variant="bare"
                onClick={() => setDisconnecting(undefined)}
              >
                Cancel
              </Button>
              <Button
                disabled={disconnect.busy}
                variant="danger"
                onClick={() =>
                  disconnect.run(async () => {
                    await request(
                      "agents/" + encodeURIComponent(disconnecting),
                      z.null(),
                      "DELETE",
                    );
                    setRevision((v) => v + 1);
                    setDisconnecting(undefined);
                  })
                }
              >
                Disconnect
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <main className="relative min-w-0 flex-1 overflow-auto">
        <ConnectAgent.Provider value={() => setConnecting(true)}>
          <Outlet
            context={{
              agents: data ?? (agentError ? [] : undefined),
              refresh: refreshStacks,
              stacks: stacks.data ?? [],
            }}
          />
        </ConnectAgent.Provider>
      </main>
    </div>
  );
}
