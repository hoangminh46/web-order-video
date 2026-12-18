// Prints how many orders are running or queued and AI chats are mid-turn, so stopping the server can warn first.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'app.db');
const db = new DatabaseSync(file, { readOnly: true });
const orders = db.prepare("SELECT count(*) AS n FROM orders WHERE status IN ('running', 'queued')").get().n;
const chats = db.prepare("SELECT count(*) AS n FROM chat_threads WHERE status = 'running'").get().n;
console.log(orders + chats);
