import { Button } from "./ui/button";

export function EmptySkills({
  bring,
  create,
  github,
}: {
  bring?: () => void;
  create: () => void;
  github: () => void;
}) {
  return (
    <section className="grid min-h-[calc(100dvh-6rem)] place-content-center justify-items-center gap-4">
      <h2 className="text-lead font-medium">No skills yet</h2>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!bring} onClick={bring}>
          Bring my skills
        </Button>
        <Button onClick={create}>New skill</Button>
      </div>
      <a
        className="text-label text-ink-faint underline underline-offset-2"
        href="?import=github"
        onClick={(event) => {
          event.preventDefault();
          github();
        }}
      >
        Import from GitHub
      </a>
    </section>
  );
}
