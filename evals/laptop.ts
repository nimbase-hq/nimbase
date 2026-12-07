import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type HomeFiles = Record<string, string | { target: string }>;

export async function seedHome(home: string, files: HomeFiles) {
  const inside = (path: string) => {
    const absolute = resolve(home, path);
    if (!absolute.startsWith(home + sep))
      throw new Error("Outside eval home: " + path);
    return absolute;
  };
  for (const [path, data] of Object.entries(files)) {
    const file = inside(path);
    await mkdir(dirname(file), { recursive: true });
    if (typeof data === "string")
      await writeFile(file, data, { flag: "wx", mode: 0o600 });
    else await symlink(inside(data.target), file);
  }
}

export async function cliShims(root: string, home: string) {
  const bin = join(root, "bin");
  await mkdir(bin);
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const command =
    "export HOME=" +
    quote(home) +
    " NIMBASE_HOME=" +
    quote(join(home, ".nimbase")) +
    "\nexec " +
    [
      process.execPath,
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("./cli.ts", import.meta.url)),
    ]
      .map(quote)
      .join(" ") +
    ' "$@"\n';
  const guard = `case "$1" in -y|--yes) shift;; esac
case "$1" in nimbase|nimbase@latest) shift;; *) echo 'Eval npx accepts only nimbase or nimbase@latest' >&2; exit 2;; esac
`;
  for (const name of ["npx", "nimbase"])
    await writeFile(
      join(bin, name),
      "#!/bin/sh\n" + (name === "npx" ? guard : "") + command,
      { mode: 0o755 },
    );
  for (const name of ["open", "xdg-open"])
    await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await writeFile(
    join(bin, "shell-env"),
    "export PATH=" + quote(bin) + ":$PATH\n",
  );
  return bin;
}
