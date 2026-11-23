// Prints how many orders are running or queued, so stopping the server can warn first.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'app.db');
const db = new DatabaseSync(file, { readOnly: true });
console.log(db.prepare("SELECT count(*) AS total FROM orders WHERE status IN ('running', 'queued')").get().total);
