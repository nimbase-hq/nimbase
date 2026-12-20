import { limitsSchema } from "../../shared/file-limits";
import { prepareFiles } from "../../shared/file-transfer";
import { z } from "zod";
import { useRef, useState } from "react";
import { summary } from "../../shared/skills";
import { request, RequestError } from "../lib/api";
import { useAction } from "../lib/action";
import { readArchive, type ArchiveSkill } from "../lib/skill-archive";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { Input } from "./ui/input";
import { Tooltip } from "./ui/tooltip";

async function upload(row: ArchiveSkill) {
  const manifest = await prepareFiles(
    row.files,
    row.attachments ?? [],
    (refs) => request("blobs/prepare", z.unknown(), "POST", refs),
    async (target, bytes) => {
      if (
        !(
          await fetch(target.url, {
            method: target.method,
            headers: target.headers,
            body: new Uint8Array(bytes),
          })
        ).ok
      )
        throw new Error("Attachment upload failed.");
    },
  );
  return request("skills/" + row.name + "/files", summary, "PUT", {
    ...manifest,
    createOnly: true,
    message: "Upload skill folder",
  });
}
export function ZipImport({
  visible,
  close,
  saved,
  initial,
  saveSkill = upload,
}: {
  visible: string[];
  close: () => void;
  saved: (message: string) => void;
  saveSkill?: (row: ArchiveSkill) => Promise<unknown>;
  initial?: { filename: string; rows: ArchiveSkill[] };
}) {
  const [archive, setArchive] = useState(initial);
  const picker = useRef<HTMLInputElement>(null);
  const action = useAction();
  const selected = archive?.rows.filter((row) => row.checked) ?? [];
  async function choose(file: File) {
    const rows = await readArchive(
      file,
      visible,
      await request("blobs/limits", limitsSchema),
    );
    if (rows.length === 1) {
      const row = rows[0];
      if (row.reason) throw new Error(row.reason);
      await saveSkill(row);
      saved(
        "Imported " +
          row.name +
          "." +
          (row.notes?.length ? " " + row.notes.join(". ") : ""),
      );
      close();
    } else setArchive({ filename: file.name, rows });
  }
  async function submit() {
    if (!archive) return;
    let imported = 0;
    for (const row of selected) {
      let status: ArchiveSkill["status"] = "Imported",
        reason: string | undefined;
      try {
        await saveSkill(row);
        imported++;
      } catch (error) {
        status =
          error instanceof RequestError && error.status === 409
            ? "Name taken"
            : "Failed";
        reason = status === "Failed" ? (error as Error).message : undefined;
      }
      setArchive(
        (current) =>
          current && {
            ...current,
            rows: current.rows.map((r) =>
              r.folder === row.folder
                ? { ...r, status, reason, checked: false }
                : r,
            ),
          },
      );
    }
    if (imported)
      saved("Imported " + imported + (imported === 1 ? " skill." : " skills."));
    if (imported === selected.length) close();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !action.busy) close();
      }}
    >
      <DialogContent
        title="Import skills"
        className="max-h-[90dvh]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement)
            event.currentTarget
              .querySelector<HTMLElement>("[data-picker]")
              ?.focus();
        }}
      >
        <Input
          ref={picker}
          aria-label="Upload a file"
          hidden
          type="file"
          accept=".zip,.skill"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void action.run(() => choose(file));
          }}
        />
        <div className="bg-sub rounded-control flex items-center gap-2 px-3 py-2">
          {archive && (
            <>
              <span className="truncate font-mono">{archive.filename}</span>
              <span className="text-ink-faint shrink-0">
                · {archive.rows.length} skills
              </span>
            </>
          )}
          <Button
            data-picker=""
            className="ml-auto"
            variant="bare"
            disabled={action.busy}
            onClick={() => picker.current?.click()}
          >
            {archive ? "Change file" : "Choose file"}
          </Button>
        </div>
        {archive && (
          <div className="min-h-0 overflow-y-auto">
            {archive.rows.map((row) => (
              <div
                key={row.folder}
                className="border-line-soft flex items-center gap-2 border-t py-2"
              >
                <label
                  className={
                    "flex flex-1 items-center gap-3 font-mono " +
                    (row.status === "New" ? "" : "text-ink-faint")
                  }
                >
                  <Checkbox
                    checked={row.checked}
                    disabled={row.status !== "New" || action.busy}
                    onChange={() =>
                      setArchive({
                        ...archive,
                        rows: archive.rows.map((r) =>
                          r === row ? { ...r, checked: !r.checked } : r,
                        ),
                      })
                    }
                  />
                  {row.name}
                </label>
                <span className="text-label text-ink-faint">{row.status}</span>
                {row.notes?.length ? (
                  <span className="text-label text-ink-faint">
                    {row.notes.join(" · ")}
                  </span>
                ) : null}
                {row.reason && (
                  <Tooltip
                    label={row.name + ": " + row.reason}
                    text={row.reason}
                  />
                )}
              </div>
            ))}
          </div>
        )}
        {action.error && <p role="alert">{action.error}</p>}
        <DialogFooter className="justify-end gap-2">
          <Button disabled={action.busy} onClick={close}>
            Cancel
          </Button>
          {archive && (
            <Button
              variant="primary"
              disabled={!selected.length || action.busy}
              onClick={() => action.run(submit)}
            >
              Import {selected.length}{" "}
              {selected.length === 1 ? "skill" : "skills"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
