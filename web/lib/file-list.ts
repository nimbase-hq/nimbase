export function byFolder<T>(files: T[], pathOf: (file: T) => string) {
  const groups = new Map<string, T[]>();
  for (const file of files) {
    const path = pathOf(file);
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const group = groups.get(folder);
    if (group) group.push(file);
    else groups.set(folder, [file]);
  }
  return groups;
}
export function fileSize(size: number) {
  if (size < 1024) return size + " B";
  if (size < 1024 ** 2) return Math.round(size / 1024) + " KB";
  return Number((size / 1024 ** 2).toFixed(1)) + " MB";
}
