# Quy trình chung của hệ thống (capcutMode "plan")

Hệ thống có hai tầng:
- **Lõi** (thư mục này và `scripts/preprocess/`): hiểu footage, kịch bản, tiền xử lý, cắt giọng, âm thanh, kiểm tra, render. Tự dựng được video mà không cần skill nào.
- **Phong cách**: một skill, tức một file `SKILL.md` do editor viết và sửa. Không có skill hợp thì dùng phong cách cơ bản của lõi, `basic/`.

Mọi skill đều đi theo quy trình này. Skill chỉ ghi phong cách: nhịp, chữ, màu, tiếng, bố cục hay dùng, điều cần tránh. Skill nói khác file này về **phong cách** thì theo skill. Các chuẩn kỹ thuật ở đây (hình không hở, chữ trong vùng an toàn, dấu tiếng Việt, cắt theo sóng âm, độ lớn âm thanh) áp dụng cho mọi skill.

`chung.md` (đường dẫn trong prompt) là quy tắc chung của cả team; skill nói khác thì theo skill.

Tên hiệu ứng, chuyển cảnh, tiếng trong skill có thể là tên trong thư viện CapCut (ví dụ `Fuwa`, `键盘按键音1`). Có trong kho dùng chung hoặc trong project thì dùng. Không có thì bỏ qua và nêu tên đó trong báo cáo, **không tự chọn tiếng khác thay thế**.

`<SKILLKIT>` là thư mục chứa file này. `work/prep_summary.md` in sẵn đường dẫn tuyệt đối của mọi lệnh dưới đây.

## Công cụ dùng chung (trong `<SKILLKIT>`)
- `plancore.py`: phần chung mà mọi skill nhập vào (`from plancore import *`). Gồm:
  - đồng hồ thời gian: `C(clip, giây)` đổi sang giây gốc, `T(raw)` đổi giây gốc sang giây timeline, `total()`, `set_aroll(rows)`, `source_of()`, `is_voice()`;
  - tìm tài nguyên và font: trong kho dùng chung `SHARED_ASSETS_DIR` (`fonts/`, `music/`, `sfx/`, `logos/`, `stickers/`, `overlays/`, `capcut/tpl.json`); skill học từ project mẫu có thêm `assets/` riêng, được tìm trước;
  - đo cỡ chữ & hộp chữ chuẩn CapCut: `capcut_font_scale()`, `capcut_font()`, `text_width()`, `fit_text_size()`, `text_box()`, `image_box()`, `image_size()`;
  - `probe()` dùng ffprobe, `lanes()` tách các item chồng giờ ra nhiều track, cùng helper dựng item chung (`make_broll_item()`, `make_image_item()`, `make_sfx_item()`, `make_music_item()`, `push_keyframes()`);
  - lớp `Plan`: khung dựng gọn cho skill mới hoặc skill học từ CapCut (không cần tự viết thư viện riêng);
  - kiểm tra khoảng lặng (`pause_audit()`), kiểm tra `plan.json` (`run_plan_audit()`), `write_plan()` (kiểm tra → chuẩn hoá âm thanh → ghi `capcut/plan.json`), và `report()` (in tóm tắt + `[WARN]`).
- `audit.py`: bộ kiểm tra chuẩn chung chạy trực tiếp trên `capcut/plan.json` cho mọi skill (và được `write_plan()` cùng `qa_frames.py` gọi tự động): hở khung hình (`video-gap`), chữ tràn ngang (`too-wide`), Safe-Zone hộp chữ (`y=285..1620` áp dụng cho cả chữ trên bìa 3 frame — khớp khung feed 4:5 `1080x1350`, logo vẫn đặt trên cùng; kèm cột nút phải `x>945, y>880`), chữ quá ngắn/đọc nhanh, va chạm lớp (`collision`), tương phản nền sáng/tối (`low-contrast`), chữ đè người (`person-overlap`), SFX chồng nhau (`sfx-stack`), chuyển cảnh bị clip lớp trên che kín (`hidden-transition`), chữ lấn một đoạn ngắn qua chuyển cảnh (`text-over-cut`; chữ cố ý giữ qua hai cảnh và phụ đề không bị báo), và giọng người khác ở đầu/cuối đoạn thoại (`foreign-voice`, ví dụ người quay hô "quay").
- `onset.py`: in âm lượng và cao độ giọng của `work/audio.wav` theo bước 0.05s quanh điểm cắt (`giây:dB/Hz`; giọng nói khoảng -35 dB trở lên; cao độ đổi hẳn trước một khoảng lặng ngắn = người khác nói, ví dụ người quay hô "quay"). Mốc từ của Whisper có thể sớm 0.3–0.5s, nên đặt điểm đầu và cuối theo `onset_s`/`onset_e` trong `transcript.json` hoặc theo `onset.py`. **Gộp toàn bộ các mốc cần kiểm tra vào 1 lệnh `onset.py` duy nhất** thay vì gọi lẻ từng mốc.
- `preview.py`: vẽ ảnh tĩnh `preview_*.jpg` của `capcut/plan.json` trên khung hình thật, kèm vạch Safe-Zone (`y=285..1620`, cột nút bấm bên phải `x>945`). Vì đọc `plan.json`, ảnh này cũng thấy các chỗ người dùng đã sửa trên web.
- `scan_zones.py`: đo độ sáng, vùng trống và vị trí người nói trên khung hình thật, để chọn chỗ đặt chữ và kiểm tra độ tương phản.
- `fetch_asset.py`: tải ảnh, video, sticker từ internet qua `https` vào `work/assets/web/` và ghi nguồn vào `sources.csv`. Xem mục "Ảnh và video từ internet".
- `layouts/`: thư viện bố cục dùng chung, skill nào cũng gọi được. Đọc `layouts/editorial.md` hoặc `layouts/glass.md` trước khi dùng. Bố cục chưa có trong thư viện thì tự dựng bằng `Plan` riêng cho video đó và nêu trong báo cáo.
  - `editorial.py` (ảnh mẫu: `editorial_sheet.jpg`): hộp đỏ góc vuông `bar`, hai tầng `stack`, một hàng `inline`, chữ trần tự đổi đen/trắng `clean`, con số mở đầu `hook_number`, chữ kiểu poster `poster_words` / `poster_stat` / `poster_spec`, bìa 3 frame `cover`, `montage`, `outro_shots`.
  - `glass.py`: phụ đề `sub`, từ khoá `title`, `sticker`, viên kính `pill`, thẻ kính `card`, gạch bỏ `strike`, ảnh sản phẩm `product`, bìa có người nói `cover`.
  - Dùng một bộ: `from layouts.editorial import *` và kết thúc bằng `finish()` của bộ đó.
  - Trộn: giữ `finish()` của bộ chính (hoặc của `Plan`), thêm `from layouts import glass` rồi gọi `glass.pill(...)`. Từ bộ phụ chỉ lấy các mảnh chữ, sticker, kính và SFX; bìa, B-roll, nhạc dùng của bộ chính. Bộ phụ cần template chung (`SHARED_TPL`).
- `extract_motion.py`: bổ sung animation chữ và transition từ các project CapCut trên máy vào mẫu hiệu ứng chung (`--tpl <SHARED_ASSETS_DIR>/capcut/tpl.json`). Chỉ chạy khi người dùng yêu cầu.

## Ảnh và video từ internet
Chỉ khi người dùng yêu cầu rõ và skill không tắt (`web_images: false`). Chưa yêu cầu thì không tự tìm, không tự chèn hay thay cảnh; thiếu cảnh thì nêu trong báo cáo.
- Tìm bằng `WebSearch`, rồi chạy trong `work/`: `python "<SKILLKIT>/fetch_asset.py" URL NAME --note "trang nguồn, giấy phép"`. URL là link `https` trỏ thẳng tới file ảnh hoặc file `.mp4`/`.mov`/`.webm`, không phải trang xem. Video ưu tiên kho miễn phí có link tải thẳng (Mixkit, Pexels, Pixabay, Wikimedia Commons). Không tải được từ YouTube, TikTok, Facebook: nhờ người dùng gửi file.
- **Nét:** script từ chối ảnh cạnh dài dưới 1000 px, video cạnh ngắn dưới 1080 px, và file mờ hoặc bị phóng to. Bị từ chối thì tìm file khác, không hạ `--min` để lách. Lấy bản lớn nhất trang có. Mắt nhìn thấy mờ, vỡ hạt, rung thì vẫn bỏ.
- **Không có chữ đè:** mở xem từng ảnh, và ảnh lưới 9 khung mà script in ra với video. Bỏ file có tên kênh, @tài khoản, caption, phụ đề, logo, watermark, giá hay chữ khuyến mãi chèn lên hình. Chữ in sẵn trên chính sản phẩm (tên hãng trên máy, trên vỏ hộp) thì được. Không cắt cúp hay làm mờ để giấu chữ: tìm file khác.
- Với video, trích thêm khung ở đúng đoạn định dùng để chắc chữ không hiện giữa hai khung của ảnh lưới.
- Trong order, video tải về được đánh số nối vào `broll/catalog.json` (script in `B-roll clip #N`): thêm mục cho số đó vào `broll_index.json` rồi dùng như B-roll khác. Video bị loại thì ghi `ok: false`.
- Đúng sản phẩm, model, màu đang được nói tới. Ưu tiên nguồn có giấy phép mở và ảnh báo chí của hãng; không nói là được dùng tự do trừ khi trang nguồn ghi vậy.
- Tìm không ra file đạt thì không dùng, và nói rõ trong báo cáo.

## Bước 0: Đọc dữ liệu tiền xử lý
Hệ thống đã làm sẵn trong `work/`: `clips.json`, `audio.wav` (các clip nối liền, là đồng hồ gốc của cả bản dựng), `transcript.json` (Whisper, kèm `onset_s → onset_e` ở ngưỡng -35 dB), `sheet_*.jpg`, `broll/catalog.json`, `broll/quality.json`, `broll/sheet_*.jpg` và `broll/strip_*.jpg`. Đã biết skill thì hệ thống cũng đã tạo khung `work/plan.py` và `work/style.json` (màu và thông số ở phần đầu của skill). Tự chọn skill thì chạy trong `work/`: `node "<SKILLKIT>/../skill.mjs" use <mã skill>`.
- Đọc `work/prep_summary.md`, rồi xem các ảnh được liệt kê. Nếu đã có `broll/grids/clip_NNN.jpg` thì **không** đọc thêm `broll/sheet_*.jpg` / `broll/strip_*.jpg`; khi cần mốc từng từ thì đọc thẳng `work/words.txt` thay vì viết script lọc `transcript.json`.
- Câu nào trong `prep_summary.md` có `[GIỌNG NGƯỜI KHÁC]`, `[TIẾNG KHÔNG RÕ LỜI]` hoặc `[NGHI VẤP/NÓI LẠI]`: trước khi dùng `onset_s`/`onset_e` của câu đó, chạy `onset.py` quanh điểm đầu và điểm cuối (gộp chung 1 lệnh) để chắc điểm cắt không dính tiếng hay giọng người khác.
- **Không** chạy lại tiền xử lý, không tạo `.venv`, không `pip install`, không quét ổ đĩa tìm font, SFX hay nhạc.
- Chọn giây bắt đầu (`src`) của B-roll: đúng nội dung câu nói trước, rồi mới ưu tiên đoạn `đẹp` / `có chuyển động` ghi ở mục 3 của `prep_summary.md`. Không lấy đoạn vắt qua mốc `cắt sẵn tại`, không đặt hai clip `cùng cảnh` cạnh nhau trừ khi hành động khác nhau.
- Bỏ shot bị đánh dấu `[SHAKY]` hoặc `[SOFT]`, trừ khi nhìn sheet hay strip thấy vẫn đạt. Dùng đường dẫn đầy đủ lấy từ `catalog.json`.
- Footage gốc giữ nguyên: plan trỏ thẳng vào file gốc (4K, HEVC, HDR đều được), **không** nén, hạ độ phân giải, chống rung hay tạo bản sao để thay thế.

## Bước 1: Viết `work/plan.py` và chạy
- Viết lại toàn bộ các dòng trong `plan.py` theo order này (lần đầu). Thời gian gốc viết bằng `C(clip, giây)`; giây trên timeline viết bằng `T(raw)`.
- Khi sửa `plan.py` ở các vòng sau (sửa `[WARN]`, preview, QA), **dùng `edit_file` sửa đúng đoạn cần đổi và gọi luôn `python plan.py` trong cùng lượt** (không `write_file` ghi đè cả file, không tách thành 2 lượt riêng, và không nối chung `preview.py` / `capcut.mjs` vào cùng lệnh khi đang sửa audit).
- Chạy Python của hệ thống, bật UTF-8, đứng trong `<order_dir>/work`:
  - **PowerShell (Windows):** `$env:PYTHONUTF8=1; python plan.py`
  - **bash/zsh (macOS):** `PYTHONUTF8=1 python3 plan.py`
- `finish()` ghi `capcut/plan.json` rồi in dòng tóm tắt, các dòng `[AUDIO]` và `[WARN]`. Sửa `plan.py` và chạy lại đến khi hết `[WARN]`, trừ những cảnh báo mà `SKILL.md` ghi là được bỏ qua. Mọi skill đều chạy chung các kiểm tra của hệ thống:
  - `PAUSE` / `OFF-BEAT`: còn khoảng lặng bên trong A-roll, hoặc nhịp cắt / chữ rơi vào khoảng lặng.
  - `audit.py` (chạy tự động trong `write_plan()`): `PICTURE GAP` / `PICTURE OVERLAP`, `TOO WIDE`, `SAFE_ZONE`, `TOO_SHORT`, `FAST_READ`, `COLLISION`, `LOW_CONTRAST`, `PERSON_OVERLAP`, `SFX STACK`, `HIDDEN TRANSITION`, `TEXT OVER CUT`, `FOREIGN VOICE`.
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
3. Tự duyệt: đọc `demo_qa_*.jpg` (chụp lúc mỗi chữ vào = TEXT và mỗi nhịp cắt = CUT, có ghi giây), dòng `Âm thanh:`, các `[WARN]`, rồi xem và nghe bản nhẹ `work/demo_qa.mp4` (480p 15fps, giữ nguyên âm thanh mix — không mở trực tiếp `output/demo.mp4` nặng). Có lỗi thì sửa bằng `edit_file` và chạy lại từ bước 1; vòng kiểm tra lại chỉ cần xem các `demo_qa_*.jpg` ở vùng vừa sửa (chỉ mở lại `demo_qa.mp4` nếu sửa âm thanh hoặc chuyển động/nhịp cắt). Đổi `plan.json` sau lần render cuối, dù nhỏ, thì phải render và đọc lại: hệ thống so bản dựng với lần render cuối và sẽ yêu cầu làm lại nếu lệch.
4. Dựng project CapCut (**1 lần duy nhất sau khi QA đạt**): `node "<capcut.mjs>" build "<order_dir>/capcut/plan.json"`. Báo lỗi thì sửa `plan.py` rồi chạy lại.
   - Renderer chưa có một số animation riêng của CapCut. Khi đó nó báo `Animation chưa có` và demo dùng hiệu ứng mờ dần thay thế. Đây là bình thường: project CapCut vẫn nhận đúng animation.

## Bước 3: Sửa sau khi người dùng đã chỉnh
`capcut/plan.json` là bản dựng duy nhất: trình chỉnh sửa web đọc và ghi file này, project CapCut và video demo được xuất từ nó. Khi người dùng đã sửa trên web, sửa thẳng `capcut/plan.json` và **không** chạy lại `plan.py`, vì chạy lại sẽ xoá các chỗ người dùng đã sửa. Sau đó chạy lại bước 2.

## Bước 4: Bàn giao
Báo cáo theo mẫu trong prompt. Nêu:
- độ dài video;
- các chữ phải đoán, và mọi giá, tên sản phẩm, điều kiện đã dùng;
- mọi ảnh, video tải từ internet, kèm nguồn;
- các `[WARN]` còn lại;
- việc người dùng còn phải tự làm trong CapCut.

## Skill và tài nguyên
- Một skill là một file `SKILL.md`: phần đầu (tên, nhận diện, màu, font, bố cục `layout`: `editorial` / `glass` / `basic`), phần thân viết bằng lời thường, và mục cuối "Thói quen đã học". Chỉ editor thêm hoặc sửa skill.
- Style học từ project hoặc video mẫu có thêm số đo và media của mẫu nằm cạnh `SKILL.md` (`references/`, `assets/`, `scripts/plan_template.py`). Đó là dữ liệu của hệ thống.
- Logo, sticker, font, nhạc, SFX, mẫu hiệu ứng để trong `SHARED_ASSETS_DIR`. Bố cục mới hay dùng lại thì thêm vào `layouts/`.

## Kiến thức về draft CapCut
Chỉ cần khi vá tay một project CapCut người dùng đã mở; bản dựng thường đi qua `capcut/plan.json`.
- x và y chạy từ -1 đến +1 trên khung, y dương là hướng lên. Timecode người dùng đưa là HH:MM:SS:frame theo fps của draft (60 ở video mẫu), nên `10:30` là 10.5s.
- 1 đơn vị cỡ chữ CapCut = 5.05 px ở scale 1. Lớp chữ neo ở tâm.
- Ảnh vừa khung ở scale 1, nên PNG hiện đúng kích thước pixel cần scale `1 / min(1080/w, 1920/h)`.
- `time_offset` của keyframe trên video là thời gian nguồn; trên chữ và ảnh bắt đầu từ 0. `KFTypeAlpha` và keyframe vị trí trên ảnh và compound clip vẫn giữ được sau khi CapCut lưu.
- Một lớp có thể bị ẩn bằng `visible: false`. Kiểm tra điều này trước tiên khi người dùng nói chữ không hiện: video mẫu có năm lớp chữ bị ẩn.
- Thứ tự lớp theo `render_index`: overlay thấp, chữ từ 14000. Video nằm trên chữ cần index cao hơn, như bản sao ẩn để tách nền.
- Transition được gắn vào shot đứng trước nó.
- Khi có keyframe scale, `uniform_scale.value` phải giữ 1.0, nếu không hình bị bóp méo.
- Material `vocal_separations` của clip quyết định CapCut phát gì. `removed_sounds: ["human"]` khiến CapCut tách âm ngầm vài phút sau khi mở rồi người nói bị câm, nên clip nhân bản từ project khác phải đặt về trung tính. CapCut tự ghi cùng giá trị khi người dùng áp "Giọng hát" và chuyển giọng sang làn `Giọng hát_...`, nên chỉ sai khi clip không có làn đó. `Timelines/<id>/attachment/patch/mini_draft.json` là bản chụp cũ hơn mà CapCut cũng giữ.
- CapCut có thể lưu project ở dạng mã hoá (`draft_content.json` bắt đầu bằng chữ base64, không phải `{`). Script không đọc được draft đó, nên không vá: ghi đè bản sao lưu cũ lên sẽ mất công của người dùng. `mini_draft.json` có thể vẫn đọc được để xem trạng thái, chỉ đọc.
