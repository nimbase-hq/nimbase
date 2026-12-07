import { useParams } from "react-router";
import { WelcomeContent } from "../pages/welcome";
import { discoveredSkills } from "./fixtures";

export default function WelcomePreview() {
  const { state } = useParams();
  const run =
    state === "found"
      ? discoveredSkills
      : state === "importing"
        ? { ...discoveredSkills, imported: 9, current: "bug-triage" }
        : state === "finished"
          ? { ...discoveredSkills, done: true, imported: 22, skipped: 2 }
          : state === "empty"
            ? { ...discoveredSkills, found: 0, total: 0, folders: [] }
            : null;
  return (
    <WelcomeContent
      data={{
        connected: true,
        agents: [state === "chat" ? "Claude" : "Claude Code"],
        import: run,
      }}
      error=""
      retry={() => {}}
      admin
    />
  );
}
