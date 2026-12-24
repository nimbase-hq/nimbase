import { agentMetadata, serverDocument } from "../../shared/item-document";
import { scanText } from "../../shared/scan";
import { Segmented } from "./ui/segmented";
import { useState, useRef } from "react";
import { z } from "zod";
import * as api from "../../shared/skills";
import { request } from "../lib/api";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { X } from "lucide-react";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Select } from "./ui/select";
type Detail = z.infer<typeof api.skillDetail>;
export function SkillEditor({
  skill,
  close,
  saved,
}: {
  skill?: Detail;
  close: () => void;
  saved: (value: Detail) => void;
}) {
  const kind = skill?.kind ?? "skill";
  const server =
    skill && kind === "mcp"
      ? serverDocument(skill.files[0].content)
      : undefined;
  const meta =
    skill && kind === "agent"
      ? agentMetadata(skill.files[0].content)
      : undefined;
  const [connection, setConnection] = useState(
    server && "command" in server ? "Command" : "Web address",
  );
  const [secrets, setSecrets] = useState(server?.secrets ?? []);
  const label =
    kind === "agent" ? "subagent" : kind === "mcp" ? "MCP server" : "skill";
  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const [bump, setBump] = useState("patch");
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [description, setDescription] = useState(skill?.description ?? "");
  const [instructions, setInstructions] = useState(skill?.instructions ?? "");
  const warnings =
    kind === "skill"
      ? [
          ...scanText("Description", description),
          ...scanText("Instructions", instructions),
        ]
      : [];
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const nameErrors = [
    "Add a name.",
    "Use lowercase letters, digits and single hyphens in the name.",
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent title={(skill ? "Edit " : "New ") + label}>
        <form
          className="grid gap-4"
          onChange={() => setError("")}
          onSubmit={async (e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            if (!skill)
              fields.name = String(fields.name).replace(/^-+|-+$/g, "");
            setBusy(true);
            try {
              const name = skill?.name ?? String(fields.name);
              const common = {
                name,
                kind,
                ...(skill && { bump, message: fields.message }),
              };
              const input =
                kind === "mcp"
                  ? {
                      ...common,
                      server: {
                        description: fields.description,
                        [connection === "Command" ? "command" : "url"]:
                          fields.connection,
                        secrets,
                      },
                    }
                  : kind === "agent"
                    ? { ...fields, ...common }
                    : skill
                      ? { ...fields, bump }
                      : {
                          ...fields,
                          files: await Promise.all(
                            files.map(async (file) => ({
                              path: file.name,
                              content: await file.text(),
                            })),
                          ),
                        };
              saved(
                await request(
                  kind !== "skill"
                    ? "skills/" + name + "/item"
                    : skill
                      ? "skills/" + skill.name
                      : "skills",
                  api.skillDetail,
                  skill ? "PUT" : "POST",
                  input,
                ),
              );
            } catch (e) {
              const message = (e as Error).message;
              setError(message);
              if (nameErrors.includes(message)) nameRef.current?.focus();
              if (message === "Add a description.")
                descriptionRef.current?.focus();
              setBusy(false);
            }
          }}
        >
          {(!skill || kind !== "skill") && (
            <label className="grid gap-1.5">
              <span className="text-label font-medium">Name</span>
              <Input
                mono
                name="name"
                defaultValue={skill?.name}
                readOnly={!!skill}
                placeholder="code-review"
                onChange={(e) => {
                  e.currentTarget.value = e.currentTarget.value
                    .toLowerCase()
                    .replace(/[\s_\p{Pd}./]+/gu, "-")
                    .replace(/[^a-z0-9-]/g, "")
                    .replace(/-+/g, "-");
                }}
                ref={nameRef}
                aria-required
                aria-invalid={nameErrors.includes(error)}
              />
            </label>
          )}
          <label className="grid gap-1.5">
            <span className="text-label font-medium">Description</span>
            <Input
              ref={descriptionRef}
              aria-required
              aria-invalid={error === "Add a description."}
              name="description"
              defaultValue={skill?.description}
              onChange={(e) => setDescription(e.currentTarget.value)}
            />
          </label>
          {kind !== "mcp" && (
            <label className="grid gap-1.5">
              <span className="text-label font-medium">Instructions</span>
              <Textarea
                mono
                rows={8}
                name="instructions"
                defaultValue={skill?.instructions}
                onChange={(e) => setInstructions(e.currentTarget.value)}
              />
            </label>
          )}
          {warnings.length > 0 && (
            <ul role="status" className="text-label text-danger grid gap-1">
              {warnings.map((warning) => (
                <li key={warning.path + warning.rule}>
                  {warning.path}, line {warning.line} — {warning.message}
                </li>
              ))}
            </ul>
          )}
          {kind === "agent" && (
            <div className="grid grid-cols-2 gap-3">
              {(["tools", "model"] as const).map((key) => (
                <label key={key}>
                  {key === "tools" ? "Tools" : "Model"}{" "}
                  <span className="text-ink-faint">Optional</span>
                  <Input
                    mono
                    name={key}
                    defaultValue={meta?.[key]}
                    placeholder={
                      key === "tools" ? "All tools" : "Agent's default"
                    }
                  />
                </label>
              ))}
            </div>
          )}
          {kind === "mcp" && (
            <>
              <fieldset className="grid gap-2">
                <legend className="text-label mb-1.5 font-medium">
                  How it connects
                </legend>
                <Segmented
                  className="justify-self-start"
                  options={["Web address", "Command"]}
                  value={connection}
                  onValueChange={setConnection}
                />
                <Input
                  key={connection}
                  mono
                  aria-label={connection}
                  name="connection"
                  defaultValue={
                    connection === "Command" && server && "command" in server
                      ? server.command
                      : connection === "Web address" &&
                          server &&
                          "url" in server
                        ? server.url
                        : ""
                  }
                  placeholder={
                    connection === "Command"
                      ? "npx -y issue-tracker-mcp"
                      : "https://mcp.example.com/issues"
                  }
                />
                <p className="text-label text-ink-faint">
                  {connection === "Command"
                    ? "Don't put tokens or passwords here. List their names below."
                    : "Don't put tokens in the address."}
                </p>
              </fieldset>
              <fieldset className="grid gap-2">
                <legend className="text-label mb-1.5 font-medium">
                  Secrets it needs{" "}
                  <span className="text-ink-faint font-normal">Optional</span>
                </legend>
                {secrets.map((secret, i) => (
                  <div className="flex gap-2" key={i}>
                    {(["name", "hint"] as const).map((key) => (
                      <Input
                        key={key}
                        mono={key === "name"}
                        aria-label={`Secret ${i + 1} ${key}`}
                        value={secret[key] ?? ""}
                        placeholder={
                          key === "name" ? "ISSUES_TOKEN" : "Where to find it"
                        }
                        onChange={(e) =>
                          setSecrets(
                            secrets.map((s, j) =>
                              i === j ? { ...s, [key]: e.target.value } : s,
                            ),
                          )
                        }
                      />
                    ))}
                    <Button
                      aria-label={`Remove secret ${i + 1}`}
                      onClick={() =>
                        setSecrets(secrets.filter((_, j) => i !== j))
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ))}
                <Button
                  className="justify-self-start"
                  onClick={() => setSecrets([...secrets, { name: "" }])}
                >
                  Add a secret
                </Button>
              </fieldset>
            </>
          )}
          {skill ? (
            <label className="grid gap-1.5">
              <span className="text-label font-medium">What changed</span>
              <Input name="message" />
            </label>
          ) : (
            kind === "skill" && (
              <fieldset>
                <legend className="text-label mb-2 font-medium">Files</legend>
                <Input
                  hidden
                  multiple
                  ref={picker}
                  type="file"
                  onChange={(e) => {
                    const chosen = Array.from(e.target.files ?? []);
                    setFiles((current) => [...current, ...chosen]);
                    e.target.value = "";
                  }}
                />
                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={() => picker.current?.click()}>
                    Add files
                  </Button>
                  {files.map((f, i) => (
                    <span
                      key={i}
                      className="bg-sub rounded-row text-label flex items-center gap-2 px-2 font-mono"
                    >
                      {f.name}
                      <IconButton
                        aria-label={"Remove " + f.name}
                        className="size-5"
                        onClick={() =>
                          setFiles(files.filter((_, j) => i !== j))
                        }
                      >
                        <X />
                      </IconButton>
                    </span>
                  ))}
                </div>
              </fieldset>
            )
          )}
          {error && (
            <p className="text-danger" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="justify-end gap-2">
            {skill && (
              <VersionChoice
                version={skill.semver}
                bump={bump}
                setBump={setBump}
              />
            )}
            <Button disabled={busy} variant="bare" onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy} variant="primary" type="submit">
              {busy
                ? skill
                  ? "Saving…"
                  : "Creating…"
                : skill
                  ? "Save"
                  : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function VersionChoice({
  version,
  bump,
  setBump,
}: {
  version: string;
  bump: string;
  setBump: (v: string) => void;
}) {
  return (
    <Select
      aria-label="Version bump"
      className="mr-auto"
      value={bump}
      onChange={setBump}
      options={api.bump.options.map((value) => ({
        value,
        label:
          value[0].toUpperCase() +
          value.slice(1) +
          " v" +
          api.nextVersion(version, value),
      }))}
    />
  );
}
