// Stands in for the Antigravity CLI (agy). The prompt inside the NDJSON input picks the behaviour.
import fs from 'node:fs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

const payload = JSON.parse(raw.trim());
const prompt = payload.message?.content ?? '';

fs.writeFileSync('prompt.txt', prompt);
fs.writeFileSync('stdin.json', JSON.stringify(payload));
fs.writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
const emit = (event) => console.log(JSON.stringify(event));

const resumed = process.argv.includes('--resume');
const conversation_id = resumed ? 'agy-conv-2' : 'agy-conv-1';

if (prompt.includes('MODE_LOST_SESSION')) {
  process.stderr.write(`warning: conversation "${process.argv[process.argv.indexOf('--resume') + 1]}" not found\n`);
  emit({ event: 'init', conversation_id: 'agy-conv-fresh', init: { model: 'Gemini 4 Hydrogen (High)' } });
  emit({ event: 'result', result: { conversation_id: 'agy-conv-fresh', status: 'SUCCESS', response: 'should not be used', usage: { total_tokens: 1 } } });
  process.exit(0);
}

const usage = { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 10, total_tokens: 125 };

emit({ event: 'init', conversation_id, init: { model: 'Gemini 4 Hydrogen (High)' } });
emit({ event: 'step_update', step_update: { conversation_id, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Đang dựng ' } });
emit({ event: 'step_update', step_update: { conversation_id, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'bằng agy\n[TIEN_DO 45% | Cắt clip]' } });
emit({ event: 'step_update', step_update: { conversation_id, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ffmpeg -version' } } } });

if (prompt.includes('MODE_ERROR')) {
  emit({ event: 'result', result: { conversation_id, status: 'ERROR', response: '', error: 'agy lỗi thử nghiệm', usage } });
  process.exit(1);
} else if (prompt.includes('MODE_PROGRESS_ONLY')) {
  emit({ event: 'step_update', step_update: { conversation_id, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '[TIEN_DO 60% | Chụp ảnh preview]' } });
  emit({ event: 'result', result: { conversation_id, status: 'SUCCESS', response: '[TIEN_DO 60% | Chụp ảnh preview]', usage } });
} else if (prompt.includes('MODE_EMPTY')) {
  emit({ event: 'result', result: { conversation_id, status: 'SUCCESS', response: '', usage } });
} else if (prompt.includes('MODE_NO_VIDEO')) {
  emit({ event: 'result', result: { conversation_id, status: 'SUCCESS', response: 'Chưa render video demo', usage } });
} else if (prompt.includes('MODE_NARRATE')) {
  // Like the real CLI: the response joins every message, the narration before the report included.
  const narration = 'I have reviewed the skill. Waiting for the render.';
  const report = '**Kết quả:** Video 22 giây.\n--- Chi tiết kỹ thuật ---\nKiểm duyệt: đã xem 3 ảnh.';
  emit({ event: 'step_update', step_update: { conversation_id, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: narration } });
  emit({ event: 'step_update', step_update: { conversation_id, step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: report } });
  fs.mkdirSync('output', { recursive: true });
  fs.writeFileSync('output/ket-qua.mp4', 'agy video v1');
  emit({ event: 'result', result: { conversation_id, status: 'SUCCESS', response: `Đang dựng bằng agy\n\n${narration}\n${report}`, usage } });
} else if (resumed) {
  fs.writeFileSync('output/ket-qua.mp4', 'agy video v2');
  emit({ event: 'result', result: { conversation_id, status: 'SUCCESS', response: 'Đã sửa bằng agy', usage } });
} else {
  fs.mkdirSync('output', { recursive: true });
  fs.writeFileSync('output/ket-qua.mp4', 'agy video v1');
  emit({ event: 'result', result: { conversation_id, status: 'SUCCESS', response: 'Đã xong bằng agy', usage } });
}
