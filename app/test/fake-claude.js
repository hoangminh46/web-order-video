// Stands in for the Claude CLI. The brief in the prompt picks the behaviour.
import fs from 'node:fs';

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

fs.writeFileSync('prompt.txt', prompt);
fs.writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
fs.writeFileSync('order_colors.json', process.env.ORDER_COLORS ?? '');
const emit = (event) => console.log(JSON.stringify(event));

if (prompt.includes('MODE_LOST_SESSION')) {
  emit({ type: 'result', is_error: true, subtype: 'error_during_execution', session_id: process.argv[process.argv.indexOf('--resume') + 1], errors: ['No conversation found with session ID: x'] });
  process.exit(1);
}

const resumed = process.argv.includes('--resume');
const session_id = resumed ? 'fake-session-2' : 'fake-session-1';

const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 };

emit({ type: 'system', subtype: 'init', session_id, model: 'fake-model' });
emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'Đang edit' }] } });
emit({ type: 'assistant', message: { content: [{ type: 'text', text: '[TIEN_DO 40% | Ghép video]' }] } });
emit({ type: 'assistant', message: { content: [{ type: 'text', text: '[TIEN_DO 30% | Lùi lại]' }] } });

if (prompt.includes('MODE_CAPCUT')) {
  const { buildDraft, stageDraft } = await import('../src/capcut.js');
  stageDraft('capcut', buildDraft({ canvas: [1080, 1920], font: 'C:/Windows/Fonts/arial.ttf', tracks: [{ type: 'text', items: [{ text: 'chữ', at: 0, dur: 1 }] }] }));
}

if (prompt.includes('MODE_STYLE_PLAN')) {
  // The same edit as the sample CapCut project in skills.test.js, so the learned style should score it high.
  fs.mkdirSync('capcut', { recursive: true });
  fs.writeFileSync('capcut/plan.json', JSON.stringify({
    canvas: [1080, 1920],
    tracks: [
      { type: 'video', name: 'A-roll', items: [{ file: 'clip.mp4', at: 0, dur: 3, from: 0 }] },
      { type: 'image', name: 'Logo', items: [{ file: 'logo.png', at: 0, dur: 3, x: 540, y: 200, width: 200, keyframes: { x: [[0, 140], [0.5, 540]] } }] },
      { type: 'text', name: 'Text', items: [{ text: 'Mở đầu cực cháy', at: 0, dur: 1.5, x: 540, y: 400, size: 100, color: '#FFEE00', font: 'DemoFont.ttf' }] },
      { type: 'audio', name: 'SFX', items: [{ file: 'pop.mp3', at: 0, dur: 0.5, volume: 0.6 }] },
    ],
  }));
}

if (prompt.includes('MODE_STALE_DEMO')) {
  // Renders a demo, then changes the plan again: the last edit was never seen on video.
  for (const d of ['capcut', 'output', 'work']) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync('output/demo.mp4', 'demo');
  fs.writeFileSync('work/demo_plan.sha256', 'an older plan');
  fs.writeFileSync('capcut/plan.json', JSON.stringify({
    canvas: [1080, 1920],
    tracks: [{ type: 'text', name: 'Text', items: [{ text: 'Chữ sát đáy', at: 0.5, dur: 1.5, x: 540, y: 1880, size: 80, color: '#FFFFFF' }] }],
  }));
  if (prompt.includes('RECHECK_CRASH')) fs.writeFileSync('recheck_crash', '');
}
if (prompt.includes('sau lần render demo cuối')) {
  fs.appendFileSync('rechecks.txt', 'x');
  if (fs.existsSync('recheck_crash')) process.exit(3);
  const { createHash } = await import('node:crypto');
  fs.writeFileSync('work/demo_plan.sha256', createHash('sha256').update(fs.readFileSync('capcut/plan.json')).digest('hex'));
}

if (prompt.includes('MODE_STORYBOARD') || prompt.includes('Người dùng góp ý kịch bản')) {
  // Stands in for the agent and storyboard.py: a storyboard plus a passing check, and no video.
  fs.mkdirSync('work/storyboard', { recursive: true });
  const shots = prompt.includes('MODE_ALTS')
    ? { shots: [{ clip: 1, s: 0, e: 2, why: 'cảnh chọn' }], alts: [{ clip: 5, s: 1, e: 3, why: 'dự phòng' }] }
    : {};
  if (shots.alts) {
    fs.writeFileSync('work/storyboard/beat_01.jpg', 'chosen');
    fs.writeFileSync('work/storyboard/alt_01_1.jpg', 'alt');
  }
  fs.writeFileSync('work/storyboard.json', JSON.stringify({ message: 'Bồn cầu tiết kiệm nước', beats: [{ role: 'hook', s: 0, e: 2, line: 'xin chào', intent: 'mở đầu', ...shots }] }));
  fs.writeFileSync('work/storyboard_check.json', JSON.stringify({ ok: !prompt.includes('MODE_BAD_STORYBOARD'), errors: [], warnings: [] }));
  emit({ type: 'result', is_error: false, result: 'Kịch bản: 1 nhịp', session_id, usage, total_cost_usd: 0.1 });
} else if (prompt.includes('MODE_HANG')) {
  setInterval(() => {}, 1000);
} else if (prompt.includes('MODE_CRASH')) {
  console.error('fake crash');
  process.exit(3);
} else if (prompt.includes('MODE_LATE_RESULT')) {
  fs.mkdirSync('output', { recursive: true });
  fs.writeFileSync('output/demo.mp4', 'fake video');
  emit({ type: 'result', is_error: false, result: 'Tóm tắt\n--- Chi tiết kỹ thuật ---\nchi tiết' });
  emit({ type: 'result', is_error: false, result: 'Lệnh nền xong' });
} else if (prompt.includes('MODE_DENIED')) {
  emit({
    type: 'result',
    is_error: false,
    result: 'Bị chặn một lệnh',
    permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'rm -rf x' } }],
  });
} else if (resumed) {
  fs.mkdirSync('output/sub', { recursive: true });
  fs.writeFileSync('output/sub/ket-qua.mp4', 'fake video v2');
  emit({ type: 'result', is_error: false, result: 'Đã sửa xong', session_id, usage, total_cost_usd: 0.25 });
} else {
  fs.mkdirSync('output/sub', { recursive: true });
  fs.writeFileSync('output/sub/ket-qua.mp4', 'fake video');
  emit({ type: 'result', is_error: false, result: 'Đã xong order', usage, total_cost_usd: 0.5 });
}
