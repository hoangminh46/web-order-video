// Stands in for the OpenAI Codex CLI (codex exec --json).
import fs from 'node:fs';

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

fs.writeFileSync('prompt.txt', prompt);
fs.writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
const emit = (event) => console.log(JSON.stringify(event));

const resumed = process.argv.includes('resume');
const thread_id = resumed ? 'codex-thread-2' : 'codex-thread-1';

if (prompt.includes('MODE_LOST_SESSION')) {
  process.stderr.write(`Error: session not found\n`);
  process.exit(1);
}

emit({ type: 'thread.started', thread_id });
emit({ type: 'turn.started' });
emit({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'python scripts/build.py', status: 'in_progress' } });
emit({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'python scripts/build.py', exit_code: 0, status: 'completed' } });
emit({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', status: 'completed' } });

if (prompt.includes('MODE_ERROR')) {
  emit({ type: 'turn.failed', error: { message: 'codex lỗi thử nghiệm' } });
  process.exit(1);
}

const msg = resumed ? 'Đã sửa bằng codex' : 'Đang dựng\n[TIEN_DO 55% | Xuất video]\nĐã xong bằng codex';
emit({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: msg } });
emit({ type: 'turn.completed', usage: { input_tokens: 200, cached_input_tokens: 50, output_tokens: 30 } });

fs.mkdirSync('output', { recursive: true });
fs.writeFileSync('output/ket-qua.mp4', resumed ? 'codex v2' : 'codex v1');
