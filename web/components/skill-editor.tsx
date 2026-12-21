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
  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const [bump, setBump] = useState("patch");
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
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
      <DialogContent title={skill ? "Edit skill" : "New skill"}>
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
              const input = skill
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
                  skill ? "skills/" + skill.name : "skills",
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
          {!skill && (
            <label className="grid gap-1.5">
              <span className="text-label font-medium">Name</span>
              <Input
                mono
                name="name"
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
            />
          </label>
          <label className="grid gap-1.5">
            <span className="text-label font-medium">Instructions</span>
            <Textarea
              mono
              rows={8}
              name="instructions"
              defaultValue={skill?.instructions}
            />
          </label>
          {skill ? (
            <label className="grid gap-1.5">
              <span className="text-label font-medium">What changed</span>
              <Input name="message" />
            </label>
          ) : (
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
                      onClick={() => setFiles(files.filter((_, j) => i !== j))}
                    >
                      <X />
                    </IconButton>
                  </span>
                ))}
              </div>
            </fieldset>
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
