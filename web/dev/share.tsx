import { useState } from "react";
import { useNavigate } from "react-router";
import { Building2, Link, Mail, Users } from "lucide-react";
import Skill from "./skill";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  Menu,
  MenuTrigger,
  MenuContent,
  MenuCheckboxItem,
  MenuSeparator,
  MenuItem,
} from "../components/ui/menu";
import { Button } from "../components/ui/button";
import { Avatar } from "../components/ui/avatar";
import { GeneralAccess, ShareRowContent, shareRow } from "../components/share";
function Permission({
  initial,
  remove,
}: {
  initial: string;
  remove: () => void;
}) {
  const [level, setLevel] = useState(initial);
  return (
    <Menu>
      <MenuTrigger variant="bare">{level}</MenuTrigger>
      <MenuContent align="end">
        {["Can use", "Can edit"].map((v) => (
          <MenuCheckboxItem
            key={v}
            checked={v === level}
            onCheckedChange={() => setLevel(v)}
          >
            {v}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        <MenuItem danger onSelect={remove}>
          Remove access
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
export default function Share() {
  const navigate = useNavigate();
  const close = () => navigate("/preview/skill");
  const [query, search] = useState("");
  const [link, setLink] = useState(true);
  const [copied, setCopied] = useState(false);
  const [grants, setGrants] = useState([
    {
      title: "Everyone at Brackenmoor",
      meta: "24 people",
      icon: Building2,
      level: "Can use",
    },
    {
      title: "Platform team",
      meta: "6 people",
      icon: Users,
      level: "Can edit",
    },
    {
      title: "jonas@example.com",
      meta: "Invited, hasn't joined yet",
      icon: Mail,
      level: "Can use",
    },
  ]);
  const invite = query.includes("@") && !grants.some((g) => g.title === query);
  return (
    <>
      <Skill />
      <Dialog open onOpenChange={close}>
        <DialogContent title="Share code-review">
          <div className="relative">
            <Input
              className="w-full"
              placeholder="Add people, teams or emails"
              aria-label="Add people, teams or emails"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <div className="rounded-card bg-surface shadow-pop absolute inset-x-0 top-full z-20 mt-1.5 grid p-1">
                {invite ? (
                  <Button
                    variant="bare"
                    className={shareRow}
                    onClick={() => {
                      setGrants([
                        ...grants,
                        {
                          title: query,
                          meta: "Invited, hasn't joined yet",
                          icon: Mail,
                          level: "Can use",
                        },
                      ]);
                      search("");
                    }}
                  >
                    <ShareRowContent
                      avatar={<Avatar icon={Mail} />}
                      title={"Invite " + query}
                      meta="Not in Brackenmoor yet"
                    />
                  </Button>
                ) : (
                  <p className="text-ink-faint">No people or teams found.</p>
                )}
              </div>
            )}
          </div>
          <section>
            <h3 className="text-caption text-ink-faint mb-1 font-medium">
              People with access
            </h3>
            <div className="-mx-2 max-h-64 overflow-auto">
              <div className={shareRow}>
                <ShareRowContent
                  avatar={<Avatar initials="CF" />}
                  title="Callum Fraser (you)"
                  meta="callum@brackenmoor.example"
                  trailing={
                    <span className="text-label text-ink-faint pr-7">
                      Can edit
                    </span>
                  }
                />
              </div>
              {grants.map((g) => (
                <div key={g.title} className={shareRow}>
                  <ShareRowContent
                    avatar={<Avatar icon={g.icon} />}
                    title={g.title}
                    meta={g.meta}
                    trailing={
                      <Permission
                        initial={g.level}
                        remove={() =>
                          setGrants(grants.filter((other) => other !== g))
                        }
                      />
                    }
                  />
                </div>
              ))}
            </div>
          </section>
          <GeneralAccess
            enabled={link}
            onChange={(enabled) => {
              setLink(enabled);
              setCopied(false);
            }}
          />
          <DialogFooter>
            <Button
              icon={<Link />}
              onClick={async () => {
                await navigator.clipboard.writeText(
                  location.origin +
                    (link ? "/s/sample" : "/skills/code-review"),
                );
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }}
            >
              {copied ? "Copied" : "Copy link"}
            </Button>
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
