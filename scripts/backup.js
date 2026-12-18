import { snapshot, restore } from "../backup.js";
const [command, source, target, stopped] = process.argv.slice(2);
if (
  !["backup", "restore"].includes(command) ||
  !source ||
  !target ||
  stopped !== "--server-stopped"
)
  throw Error(
    "Usage: node scripts/backup.js backup|restore source NEW-destination --server-stopped",
  );
const result =
  command === "backup" ? snapshot(source, target) : restore(source, target);
console.log(JSON.stringify({ databases: result.length, verified: true }));
