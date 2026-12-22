# Quy trình chung của hệ thống (capcutMode "plan")

Hệ thống có hai tầng:
- **Lõi** (thư mục này và `scripts/preprocess/`): hiểu footage, kịch bản, tiền xử lý, cắt giọng, âm thanh, kiểm tra, render. Tự dựng được video mà không cần skill nào.
- **Phong cách**: một skill trong `skills/` (cách dựng của một editor hoặc một khách). Không có skill hợp thì dùng phong cách cơ bản của lõi, `basic/`, cùng cấu trúc với một skill.

Mọi skill đều đi theo quy trình này. `SKILL.md` của từng skill chỉ ghi phần riêng: phong cách, tài nguyên và các hàm đặt hình, chữ, âm thanh. Khi `SKILL.md` nói khác file này ở một bước, làm theo `SKILL.md`.

`<SKILLKIT>` là thư mục chứa file này. `work/prep_summary.md` in sẵn đường dẫn tuyệt đối của mọi lệnh dưới đây.

## Công cụ dùng chung (trong `<SKILLKIT>`)
- `plancore.py`: phần chung mà mọi skill nhập vào (`from plancore import *`). Gồm:
  - đồng hồ thời gian: `C(clip, giây)` đổi sang giây gốc, `T(raw)` đổi giây gốc sang giây timeline, `total()`, `set_aroll(rows)`, `source_of()`, `is_voice()`;
  - tìm tài nguyên và font: trong kho dùng chung `SHARED_ASSETS_DIR` (`fonts/`, `music/`, `sfx/`, `logos/`, `stickers/`, `overlays/`, `capcut/tpl.json`); skill học từ project mẫu có thêm `assets/` riêng, được tìm trước;
  - đo cỡ chữ & hộp chữ chuẩn CapCut: `capcut_font_scale()`, `capcut_font()`, `text_width()`, `fit_text_size()`, `text_box()`, `image_box()`, `image_size()`;
  - `probe()` dùng ffprobe, `lanes()` tách các item chồng giờ ra nhiều track, cùng helper dựng item chung (`make_broll_item()`, `make_image_item()`, `make_sfx_item()`, `make_music_item()`, `push_keyframes()`);
  - lớp `Plan`: khung dựng gọn cho skill mới hoặc skill học từ CapCut (không cần tự viết thư viện riêng);
  - kiểm tra khoảng lặng (`pause_audit()`), kiểm tra `plan.json` (`run_plan_audit()`), `write_plan()` (kiểm tra → chuẩn hoá âm thanh → ghi `capcut/plan.json`), và `report()` (in tóm tắt + `[WARN]`).
- `audit.py`: bộ kiểm tra chuẩn chung chạy trực tiếp trên `capcut/plan.json` cho mọi skill (và được `write_plan()` cùng `qa_frames.py` gọi tự động): hở khung hình (`video-gap`), chữ tràn ngang (`too-wide`), Safe-Zone hộp chữ (`y=285..1620` áp dụng cho cả chữ trên bìa 3 frame — khớp khung feed 4:5 `1080x1350`, logo vẫn đặt trên cùng; kèm cột nút phải `x>945, y>880`), chữ quá ngắn/đọc nhanh, va chạm lớp (`collision`), tương phản nền sáng/tối (`low-contrast`), chữ đè người (`person-overlap`), SFX chồng nhau (`sfx-stack`), và giọng người khác ở đầu/cuối đoạn thoại (`foreign-voice`, ví dụ người quay hô "quay").
- `onset.py`: in âm lượng và cao độ giọng của `work/audio.wav` theo bước 0.05s quanh điểm cắt (`giây:dB/Hz`; giọng nói khoảng -35 dB trở lên; cao độ đổi hẳn trước một khoảng lặng ngắn = người khác nói, ví dụ người quay hô "quay"). Mốc từ của Whisper có thể sớm 0.3–0.5s, nên đặt điểm đầu và cuối theo `onset_s`/`onset_e` trong `transcript.json` hoặc theo `onset.py`. **Gộp toàn bộ các mốc cần kiểm tra vào 1 lệnh `onset.py` duy nhất** thay vì gọi lẻ từng mốc.
- `preview.py`: vẽ ảnh tĩnh `preview_*.jpg` của `capcut/plan.json` trên khung hình thật, kèm vạch Safe-Zone (`y=285..1620`, cột nút bấm bên phải `x>945`). Vì đọc `plan.json`, ảnh này cũng thấy các chỗ người dùng đã sửa trên web.
- `scan_zones.py`: đo độ sáng, vùng trống và vị trí người nói trên khung hình thật, để chọn chỗ đặt chữ và kiểm tra độ tương phản.
- `fetch_asset.py`: tải ảnh sản phẩm / sticker từ internet qua `https` vào `work/assets/web/` và ghi nguồn vào `sources.csv` (dùng cho skill bật `allowWebImages: true`).
- `layouts/`: thư viện bố cục dùng chung, style nào cũng gọi được. Đọc chữ ký hàm trong file trước khi dùng.
  - `editorial.py` (ảnh mẫu: `editorial_sheet.jpg`): hộp đỏ góc vuông `bar`, hai tầng `stack`, một hàng `inline`, chữ trần tự đổi đen/trắng `clean`, con số mở đầu `hook_number`, chữ kiểu poster `poster_words` / `poster_stat` / `poster_spec`, bìa 3 frame `cover`, `montage`, `outro_shots`.
  - `glass.py`: phụ đề `sub`, từ khoá `title`, `sticker`, viên kính `pill`, thẻ kính `card`, gạch bỏ `strike`, ảnh sản phẩm `product`, bìa có người nói `cover`.
  - Dùng một bộ: `from layouts.editorial import *` và kết thúc bằng `finish()` của bộ đó.
  - Trộn: giữ `finish()` của bộ chính (hoặc của `Plan`), thêm `from layouts import glass` rồi gọi `glass.pill(...)`. Từ bộ phụ chỉ lấy các mảnh chữ, sticker, kính và SFX; bìa, B-roll, nhạc dùng của bộ chính. Bộ phụ cần template chung (`SHARED_TPL`).
- `extract_motion.py`: bổ sung animation chữ và transition từ các project CapCut trên máy vào mẫu hiệu ứng chung (`--tpl <SHARED_ASSETS_DIR>/capcut/tpl.json`). Chỉ chạy khi người dùng yêu cầu.

## Bước 0: Đọc dữ liệu tiền xử lý
Hệ thống đã làm sẵn trong `work/`: `clips.json`, `audio.wav` (các clip nối liền, là đồng hồ gốc của cả bản dựng), `transcript.json` (Whisper, kèm `onset_s → onset_e` ở ngưỡng -35 dB), `sheet_*.jpg`, `broll/catalog.json`, `broll/quality.json`, `broll/sheet_*.jpg` và `broll/strip_*.jpg`. Nếu skill có `scripts/plan_template.py` thì hệ thống cũng đã chép nó thành `work/plan.py`.
- Đọc `work/prep_summary.md`, rồi xem các ảnh được liệt kê. Nếu đã có `broll/grids/clip_NNN.jpg` thì **không** đọc thêm `broll/sheet_*.jpg` / `broll/strip_*.jpg`; nếu đã có `work/plan.py` thì **không** đọc thêm `scripts/plan_template.py`; khi cần mốc từng từ thì đọc thẳng `work/words.txt` thay vì viết script lọc `transcript.json`.
- Câu nào trong `prep_summary.md` có `[GIỌNG NGƯỜI KHÁC]`, `[TIẾNG KHÔNG RÕ LỜI]` hoặc `[NGHI VẤP/NÓI LẠI]`: trước khi dùng `onset_s`/`onset_e` của câu đó, chạy `onset.py` quanh điểm đầu và điểm cuối (gộp chung 1 lệnh) để chắc điểm cắt không dính tiếng hay giọng người khác.
- **Không** chạy lại tiền xử lý, không tạo `.venv`, không `pip install`, không quét ổ đĩa tìm font, SFX hay nhạc.
- Bỏ shot bị đánh dấu `[SHAKY]` hoặc `[SOFT]`, trừ khi nhìn sheet hay strip thấy vẫn đạt. Dùng đường dẫn đầy đủ lấy từ `catalog.json`.

## Bước 1: Viết `work/plan.py` và chạy
- Viết lại toàn bộ các dòng trong `plan.py` theo order này (lần đầu). Thời gian gốc viết bằng `C(clip, giây)`; giây trên timeline viết bằng `T(raw)`.
- Khi sửa `plan.py` ở các vòng sau (sửa `[WARN]`, preview, QA), **dùng `edit_file` sửa đúng đoạn cần đổi và gọi luôn `python plan.py` trong cùng lượt** (không `write_file` ghi đè cả file, không tách thành 2 lượt riêng, và không nối chung `preview.py` / `capcut.mjs` vào cùng lệnh khi đang sửa audit).
- Chạy Python của hệ thống, bật UTF-8, đứng trong `<order_dir>/work`:
  - **PowerShell (Windows):** `$env:PYTHONUTF8=1; python plan.py`
  - **bash/zsh (macOS):** `PYTHONUTF8=1 python3 plan.py`
- `finish()` ghi `capcut/plan.json` rồi in dòng tóm tắt, các dòng `[AUDIO]` và `[WARN]`. Sửa `plan.py` và chạy lại đến khi hết `[WARN]`, trừ những cảnh báo mà `SKILL.md` ghi là được bỏ qua. Mọi skill đều chạy chung các kiểm tra của hệ thống:
  - `PAUSE` / `OFF-BEAT`: còn khoảng lặng bên trong A-roll, hoặc nhịp cắt / chữ rơi vào khoảng lặng.
  - `audit.py` (chạy tự động trong `write_plan()`): `PICTURE GAP` / `PICTURE OVERLAP`, `TOO WIDE`, `SAFE_ZONE`, `TOO_SHORT`, `FAST_READ`, `COLLISION`, `LOW_CONTRAST`, `PERSON_OVERLAP`, `SFX STACK`, `FOREIGN VOICE`.
- **Âm thanh tự chuẩn hoá** (`scripts/preprocess/audio_master.py`):
  - Giọng nói được lọc ồn, làm đều và đưa về -14.5 LUFS.
  - Nhạc nền về -26.5 LUFS.
  - SFX tự hạ khi trùng lời hoặc khi tổng âm thanh vượt -1 dBFS.
  - Không chỉnh `vol` để bù giọng to hay nhỏ. Có `[WARN]` trong dòng `[AUDIO]` thì báo lại.

## Bước 2: Kiểm tra, dựng CapCut, render demo
1. Xem trước: `python "<SKILLKIT>/preview.py" ../capcut/plan.json`, rồi đọc các ảnh `work/preview_*.jpg`. Kiểm tra:
   - chữ đè mặt người nói;
   - các lớp va nhau;
   - chữ chìm trên nền sáng;
   - chữ tràn ra ngoài Safe-Zone;
   - khung hình bị đen;
   - thông tin riêng tư lộ trong khung (tên, số điện thoại).
2. Render demo: `node "<render.mjs>" "<order_dir>/capcut/plan.json" "<order_dir>/output/demo.mp4" --draft`. (`render.mjs` đọc thẳng `plan.json`, chưa cần build CapCut ở bước này.) Lệnh in ra dòng `Âm thanh:`, các ảnh `work/demo_qa_*.jpg`, bản video xem duyệt nhẹ `work/demo_qa.mp4` và dòng `Cảnh báo QA tự động`.
3. Tự duyệt: đọc `demo_qa_*.jpg` (chụp lúc mỗi chữ vào = TEXT và mỗi nhịp cắt = CUT, có ghi giây), dòng `Âm thanh:`, các `[WARN]`, rồi xem và nghe bản nhẹ `work/demo_qa.mp4` (480p 15fps, giữ nguyên âm thanh mix — không mở trực tiếp `output/demo.mp4` nặng). Có lỗi thì sửa bằng `edit_file` và chạy lại từ bước 1; vòng kiểm tra lại chỉ cần xem các `demo_qa_*.jpg` ở vùng vừa sửa (chỉ mở lại `demo_qa.mp4` nếu sửa âm thanh hoặc chuyển động/nhịp cắt).
4. Dựng project CapCut (**1 lần duy nhất sau khi QA đạt**): `node "<capcut.mjs>" build "<order_dir>/capcut/plan.json"`. Báo lỗi thì sửa `plan.py` rồi chạy lại.
   - Renderer chưa có một số animation riêng của CapCut. Khi đó nó báo `Animation chưa có` và demo dùng hiệu ứng mờ dần thay thế. Đây là bình thường: project CapCut vẫn nhận đúng animation.

## Bước 3: Sửa sau khi người dùng đã chỉnh
`capcut/plan.json` là bản dựng duy nhất: trình chỉnh sửa web đọc và ghi file này, project CapCut và video demo được xuất từ nó. Khi người dùng đã sửa trên web, sửa thẳng `capcut/plan.json` và **không** chạy lại `plan.py`, vì chạy lại sẽ xoá các chỗ người dùng đã sửa. Sau đó chạy lại bước 2.

## Bước 4: Bàn giao
Báo cáo theo mẫu trong prompt. Nêu:
- độ dài video;
- các chữ phải đoán, và mọi giá, tên sản phẩm, điều kiện đã dùng;
- mọi ảnh tải từ internet, kèm nguồn;
- các `[WARN]` còn lại;
- việc người dùng còn phải tự làm trong CapCut.

## Khi viết một skill mới
- Một skill gồm:
  - `skill.json`;
  - `SKILL.md`: chỉ phần riêng, và trỏ về file này cho quy trình;
  - `references/style.md`: phần Cố định và phần Linh hoạt của phong cách;
  - `scripts/plan_template.py`: khung `plan.py`, gọi `plancore.Plan` hoặc một bộ trong `layouts/`.
- Tài nguyên (logo, sticker, font, nhạc, SFX, mẫu hiệu ứng) để trong `SHARED_ASSETS_DIR`, không để trong skill. Bố cục mới thì thêm vào `layouts/`, không viết thư viện riêng trong skill.
- Không chép lại vào skill những gì đã có ở đây: đồng hồ thời gian, tìm font, đo cỡ chữ, ffprobe, helper SFX/BGM, `audit.py`, `onset.py`, `preview.py`, `fetch_asset.py`, `extract_motion.py`, chuẩn hoá âm thanh hay các bước tiền xử lý.
