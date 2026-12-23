import { repoOperations } from "./operations/stack-repos.js";
import { sharingOperations } from "./operations/sharing.js";
import { stackOperations } from "./operations/stacks.js";
import { get_guide, report_issue } from "./operations/general.js";
import { skillOperations } from "./operations/skills.js";
import { workspaceOperations } from "./operations/workspace.js";

export function operationList() {
  return [
    get_guide,
    ...skillOperations,
    ...stackOperations,
    ...repoOperations,
    ...sharingOperations,
    ...workspaceOperations,
    report_issue,
  ];
}
