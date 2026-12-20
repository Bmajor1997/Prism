import { onlineBackup } from "../online-backup.js";
const { PRISM_DATA_DIR, PRISM_BACKUP_DIR, PRISM_BACKUP_KEY } = process.env;
if (!PRISM_DATA_DIR || !PRISM_BACKUP_DIR)
  throw Error("Set PRISM_DATA_DIR and PRISM_BACKUP_DIR");
console.log(
  JSON.stringify(
    await onlineBackup(PRISM_DATA_DIR, PRISM_BACKUP_DIR, PRISM_BACKUP_KEY),
  ),
);
