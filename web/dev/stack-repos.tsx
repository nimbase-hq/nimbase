import { useState } from "react";
import { useLocation } from "react-router";
import { repoChoices, repoDetail, repoList } from "./fixtures";
import {
  AddRepos,
  RepoScreen,
  RepoTabs,
  RepoRequest,
} from "../pages/stack-repos";
import { PreviewShell } from "./preview-shell";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { Button } from "../components/ui/button";
import { SkillsTable } from "./skills";
export default function StackReposPreview() {
  const name = "eng-starter",
    { pathname } = useLocation();
  const [dialog, setDialog] = useState(pathname.endsWith("add-to-repos"));
  const title = <Breadcrumb current={{ label: name, mono: true }} />;
  return (
    <RepoRequest.Provider
      value={async (path, schema) =>
        schema.parse(path.includes("/skills/") ? repoDetail : repoList)
      }
    >
      <PreviewShell
        active={name}
        title={
          pathname.endsWith("/stack-repo") ? (
            <Breadcrumb
              parents={[
                { label: name, href: "/preview/stack-repos", mono: true },
              ]}
              current={{ label: repoDetail.fullName, mono: true }}
            />
          ) : (
            title
          )
        }
      >
        {pathname.endsWith("/stack-repo") ? (
          <RepoScreen
            name={name}
            data={repoDetail}
            changed={() => {}}
            hideBreadcrumb
          />
        ) : (
          <section className="px-6 py-5">
            <header className="mb-5 flex items-center gap-2">
              <div className="mr-auto">
                <h1 className="text-title font-mono font-semibold">{name}</h1>
                <p>The seven skills every Brackenmoor engineer starts with.</p>
              </div>
              <Button>Add skills</Button>
              <Button onClick={() => setDialog(true)}>Add to repos</Button>
              <Button variant="primary">Share</Button>
            </header>
            <RepoTabs
              initialTab="repos"
              name={name}
              count={7}
              list={{ data: repoList, error: "", setData: () => {} }}
              add={() => setDialog(true)}
            >
              <SkillsTable stack />
            </RepoTabs>
            {dialog && (
              <AddRepos
                name={name}
                fixture={repoChoices}
                applied={() => setDialog(false)}
                close={() => setDialog(false)}
              />
            )}
          </section>
        )}
      </PreviewShell>
    </RepoRequest.Provider>
  );
}
