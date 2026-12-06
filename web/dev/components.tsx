import { useState, useSyncExternalStore, type ReactNode } from "react";
import { PanelLeft, Layers, Link, Eye, Pencil, Trash2 } from "lucide-react";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { CommandBlock } from "../components/ui/command-block";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogFooter,
} from "../components/ui/dialog";
import { DiffBlock } from "../components/ui/diff-block";
import { IconButton } from "../components/ui/icon-button";
import { ChoiceCard } from "../components/ui/choice-card";
import { Textarea } from "../components/ui/textarea";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { ListRow } from "../components/ui/list-row";
import {
  Menu,
  MenuTrigger,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuCaption,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "../components/ui/menu";
import { Tooltip } from "../components/ui/tooltip";
import { Segmented } from "../components/ui/segmented";
import {
  Sidebar,
  SidebarHeader,
  SidebarFooter,
  SidebarGroup,
  SidebarItem,
  SidebarAdd,
} from "../components/ui/sidebar";
import {
  Table,
  TableHeaderRow,
  TableHead,
  TableRow,
  TableCell,
} from "../components/ui/table";
import { Tabs, TabsPanel, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Tag } from "../components/ui/tag";
const colours = [
  "paper",
  "sidebar",
  "surface",
  "sub",
  "deep",
  "ink",
  "ink-soft",
  "ink-faint",
  "line",
  "line-soft",
  "code",
  "code-ink",
  "accent",
  "danger",
  "danger-wash",
  "success",
  "success-wash",
  "copy-fill",
  "accent-tint",
  "prompt",
  "ring",
  "ring-hover",
  "drop",
  "pop",
  "modal",
  "backdrop",
  "code-ring",
  "accent-ring",
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lead font-medium">{title}</h2>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </section>
  );
}
function subscribe(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}
export default function Components() {
  const dark = useSyncExternalStore(subscribe, () =>
    document.documentElement.classList.contains("dark"),
  );
  const [access, setAccess] = useState("Can use");

  const menu = (
    <MenuContent>
      <MenuLabel>Permissions</MenuLabel>
      <MenuSeparator />
      <MenuCaption>Access level</MenuCaption>
      <MenuRadioGroup value={access} onValueChange={setAccess}>
        <MenuRadioItem value="Can use">
          <Eye />
          Can use
        </MenuRadioItem>
        <MenuRadioItem value="Can edit">
          <Pencil />
          Can edit
        </MenuRadioItem>
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem danger>
        <Trash2 />
        Remove
      </MenuItem>
    </MenuContent>
  );
  return (
    <main className="mx-auto max-w-5xl space-y-8 p-6">
      <nav aria-label="Previews" className="flex flex-wrap gap-4">
        {[
          "skills",
          "skill",
          "skill-history",
          "share",
          "stack",
          "stack-repos",
          "add-to-repos",
          "stack-repo",
          "people",
          "new-skill",
          "connect",
        ].map((name) => (
          <a key={name} href={`/preview/${name}`}>
            {name}
          </a>
        ))}
      </nav>
      <header className="flex justify-between">
        <h1 className="text-title">Components</h1>
        <Segmented
          aria-label="Theme"
          options={["Light", "Dark"]}
          value={dark ? "Dark" : "Light"}
          onValueChange={(v) =>
            document.documentElement.classList.toggle("dark", v === "Dark")
          }
        />
      </header>
      <Section title="Colours">
        {colours.map((name) => (
          <div key={name}>
            <div
              className="rounded-row shadow-ring h-8"
              style={{ backgroundColor: `var(--${name})` }}
            />
            {name}
          </div>
        ))}
      </Section>
      <Section title="Type">
        {[
          "text-caption",
          "text-label",
          "text-body",
          "text-lead",
          "text-title",
        ].map((size) => (
          <div key={size} className={size}>
            <div>Brackenmoor</div>
            <div className="font-mono">code-review</div>
          </div>
        ))}
      </Section>
      <Section title="Radius">
        {[
          "rounded-tag",
          "rounded-row",
          "rounded-control",
          "rounded-track",
          "rounded-card",
          "rounded-dialog",
        ].map((radius) => (
          <Card key={radius} className={radius + " p-4"}>
            {radius.slice(8)}
          </Card>
        ))}
      </Section>
      <Section title="Button">
        <Button icon={<Link />}>Share</Button>
        <Button variant="primary">Save</Button>
        <Button variant="bare">Cancel</Button>
        <Button variant="danger">Remove</Button>
        <Button disabled>Save</Button>
      </Section>
      <Section title="IconButton">
        <IconButton aria-label="Sidebar">
          <PanelLeft />
        </IconButton>
      </Section>
      <Section title="Textarea">
        <Textarea aria-label="Instructions" mono />
      </Section>
      <Section title="ChoiceCard">
        <ChoiceCard
          aria-label="View"
          defaultValue="Skills"
          options={[
            { title: "Skills", icon: <PanelLeft /> },
            { title: "Stacks", icon: <Layers /> },
          ]}
        />
      </Section>
      <Section title="Checkbox">
        <Checkbox aria-label="Select skill" />
        <Checkbox aria-label="Selected skill" defaultChecked />
        <Checkbox aria-label="Unavailable skill" disabled />
      </Section>
      <Section title="Input">
        <Input aria-label="Email" placeholder="Email" />
      </Section>
      <Section title="Tooltip">
        <Tooltip
          label="About public skill links"
          text="People can turn on a link that lets anyone view a skill without signing in."
        />
      </Section>
      <Section title="Segmented">
        <Segmented
          aria-label="Access"
          options={["Can use", "Can edit"]}
          value={access}
          onValueChange={setAccess}
        />
      </Section>
      <Section title="Tabs">
        <Tabs defaultValue="Files">
          <TabsList>
            {["Files", "History"].map((v) => (
              <TabsTrigger key={v} value={v}>
                {v}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsPanel value="Files">code-review</TabsPanel>
          <TabsPanel value="History">release-notes</TabsPanel>
        </Tabs>
      </Section>
      <Section title="Tag">
        <Tag>Live</Tag>
        <Tag tone="accent">Live</Tag>
      </Section>
      <Section title="Menu">
        <Menu>
          <MenuTrigger asChild>
            <Button>Permissions</Button>
          </MenuTrigger>
          {menu}
        </Menu>
        <Menu>
          <MenuTrigger>{access}</MenuTrigger>
          {menu}
        </Menu>
      </Section>
      <Section title="Dialog">
        <Dialog>
          <DialogTrigger asChild>
            <Button>Share</Button>
          </DialogTrigger>
          <DialogContent title="Share code-review">
            <ListRow title="Callum Fraser" meta="callum@brackenmoor.example" />
            <DialogFooter>
              <span>Platform team</span>
              <Tag>Can edit</Tag>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Section>
      <Section title="Card">
        <Card className="p-4">Brackenmoor</Card>
      </Section>
      <Section title="Table">
        <Card className="flex-1">
          <Table>
            <thead>
              <TableHeaderRow>
                <TableHead>Name</TableHead>
                <TableHead>Team</TableHead>
              </TableHeaderRow>
            </thead>
            <tbody>
              <TableRow>
                <TableCell>Hannah Lindqvist</TableCell>
                <TableCell>Platform team</TableCell>
              </TableRow>
            </tbody>
          </Table>
        </Card>
      </Section>
      <Section title="ListRow">
        <ListRow title="Ravi Subramanian" meta="Platform team" />
        <ListRow
          selected
          title="Thuy Pham"
          meta="Data team"
          trailing={<Tag>Can edit</Tag>}
        />
      </Section>
      <Section title="Breadcrumb">
        <Breadcrumb current={{ label: "Brackenmoor" }} />
        <Breadcrumb
          parents={[{ label: "Brackenmoor", href: "/" }]}
          current={{ label: "code-review", mono: true }}
        />
      </Section>
      <Section title="CommandBlock">
        <CommandBlock command="nimbase install code-review" />
      </Section>
      <Section title="DiffBlock">
        <DiffBlock
          file="eng-starter"
          count="+1 −1"
          lines={[
            { type: "context", text: "code-review" },
            { type: "remove", text: "incident-notes" },
            { type: "add", text: "release-notes" },
          ]}
        />
      </Section>
      <Section title="Sidebar">
        <Sidebar>
          <SidebarHeader>
            <img src="/mark.svg" alt="Nimbase" className="size-6" />
            <IconButton aria-label="Sidebar">
              <PanelLeft />
            </IconButton>
          </SidebarHeader>
          <SidebarGroup caption="Stacks">
            <SidebarItem href="#eng-starter" active icon={<Layers />} meta="2">
              eng-starter
            </SidebarItem>
            <SidebarItem href="#on-call" icon={<Layers />}>
              on-call
            </SidebarItem>
            <SidebarAdd>Add stack</SidebarAdd>
          </SidebarGroup>
          <SidebarFooter>Brackenmoor</SidebarFooter>
        </Sidebar>
      </Section>
    </main>
  );
}
