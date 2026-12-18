import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'app.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo',
      priority TEXT NOT NULL DEFAULT 'normal',
      due_date TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      style TEXT NOT NULL DEFAULT 'auto',
      brief TEXT NOT NULL DEFAULT '',
      source_paths TEXT NOT NULL DEFAULT '[]',
      broll_paths TEXT NOT NULL DEFAULT '[]',
      voice_paths TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      result_text TEXT,
      error TEXT,
      denials TEXT NOT NULL DEFAULT '[]',
      session_id TEXT,
      pending_revision TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      approved_at TEXT,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS order_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      size INTEGER NOT NULL,
      roll TEXT NOT NULL DEFAULT 'a'
    );

    CREATE TABLE IF NOT EXISTS order_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_marks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      start_seconds REAL NOT NULL,
      end_seconds REAL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      request TEXT NOT NULL DEFAULT '',
      session_id TEXT,
      model TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      tokens INTEGER,
      cost_usd REAL,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS chat_threads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL DEFAULT 'Cuộc trò chuyện mới',
      project_path TEXT,
      project_name TEXT,
      runner TEXT NOT NULL DEFAULT 'claude',
      session_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      status_label TEXT,
      error TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      attachments TEXT NOT NULL DEFAULT '[]',
      runner TEXT,
      steps TEXT NOT NULL DEFAULT '[]',
      backup_path TEXT,
      restored_at TEXT,
      cost_usd REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    DROP TABLE IF EXISTS order_links;
  `);

  // CREATE TABLE IF NOT EXISTS leaves a database from an older version without the newer columns.
  const addColumn = (table, name, definition) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
    if (!columns.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  };
  addColumn('orders', 'session_id', 'TEXT');
  addColumn('orders', 'pending_revision', 'TEXT');
  addColumn('orders', 'broll_paths', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('orders', 'voice_paths', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('order_files', 'roll', "TEXT NOT NULL DEFAULT 'a'");
  addColumn('orders', 'client_id', 'INTEGER');
  addColumn('orders', 'progress', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('orders', 'progress_label', 'TEXT');
  addColumn('orders', 'capcut_status', 'TEXT');
  addColumn('orders', 'capcut_name', 'TEXT');
  addColumn('orders', 'capcut_stage_hash', 'TEXT');
  addColumn('orders', 'capcut_installed_hash', 'TEXT');
  addColumn('orders', 'capcut_seed_hash', 'TEXT');
  addColumn('orders', 'capcut_retried', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('orders', 'runner', 'TEXT');
  addColumn('order_runs', 'runner', 'TEXT');
  addColumn('orders', 'glossary', "TEXT NOT NULL DEFAULT ''");
  // storyboard_status: NULL (no review), 'waiting' (not yet approved), 'approved' (build next), 'built'.
  addColumn('orders', 'storyboard_review', 'INTEGER NOT NULL DEFAULT 0');
  // Set when someone saves capcut/plan.json from the web editor; cleared when the agent finishes a run on it.
  addColumn('orders', 'plan_edited_at', 'TEXT');
  addColumn('orders', 'storyboard_status', 'TEXT');
  // Set when the owner puts an earlier version back, so the next revision knows the files changed under it.
  addColumn('orders', 'restored_from', 'INTEGER');
  // JSON { slotKey: '#RRGGBB' }: text colours picked on the order form, slots declared in the skill's skill.json.
  addColumn('orders', 'text_colors', "TEXT NOT NULL DEFAULT '{}'");
  // Off by default: the video is made and exported on the web. Orders from before the option keep their CapCut project.
  const hadCapcutExport = db.prepare('PRAGMA table_info(orders)').all().some((column) => column.name === 'capcut_export');
  addColumn('orders', 'capcut_export', 'INTEGER NOT NULL DEFAULT 0');
  if (!hadCapcutExport) db.exec('UPDATE orders SET capcut_export = 1 WHERE capcut_status IS NOT NULL');
  // Off by default: preprocess converts only footage the browser cannot play, not merely 4K/60fps/high-bitrate clips.
  addColumn('orders', 'edit_proxy', 'INTEGER NOT NULL DEFAULT 0');
  // Off by default: allows the agent to generate HyperFrames motion graphics clips for segments lacking footage.
  addColumn('orders', 'motion_graphics', 'INTEGER NOT NULL DEFAULT 0');
  // JSON { projects, save, label, skillDir } when the order learns its style from CapCut projects (style 'learn').
  addColumn('orders', 'style_learn', 'TEXT');
  db.exec("UPDATE orders SET progress = 100 WHERE status = 'done' AND progress < 100");
  addColumn('sessions', 'client_id', 'INTEGER');
  addColumn('chat_messages', 'attachments', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('chat_messages', 'runner', 'TEXT');
  addColumn('chat_messages', 'steps', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('chat_messages', 'queued', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('chat_threads', 'draft_hash', 'TEXT');
  addColumn('chat_threads', 'draft_restored', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('chat_threads', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('chat_threads', 'skill', 'TEXT');
  return db;
}
