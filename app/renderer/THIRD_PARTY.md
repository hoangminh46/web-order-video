# Nguồn tham khảo bên thứ ba

## video-shotcraft

- Repo: https://github.com/Vincentwei1021/video-shotcraft
- Tác giả: Wei Yihao
- Giấy phép: Apache License 2.0

Mười chuyển cảnh trong `src/transitions.tsx` lấy **ý tưởng và tên** từ các cảnh mẫu của video-shotcraft:
- `iris` (`circle-match-iris`), `light-leak` (`LightLeakBurn`), `slice-glitch` (`GlitchDisplace`), `whip` (`WhipBrakeReal`)
- `barn-door` (`BarnDoorSplit`), `blinds` (`BlindsSlice`), `push-up` (`BottomPushStackWipe`), `ink-bleed` (`InkBleedReveal`), `swipe-cut` (`InvisibleCut`), `versus-slam` (`VersusSlam`)

Các hiệu ứng chữ trong `src/effects.ts` và `src/TextItem.tsx` lấy **ý tưởng** từ các cảnh chữ mẫu của video-shotcraft:
- Vào/Ra: `split-rise` (`SplitTextStagger`), `drift-in` (`LetterformDriftAssembly`), `letter-expand` (`letterspace-materialize`), `marker-underline` (`MarkerUnderlineTitle`), `scramble` (`GlitchCycle`), `digit-roll` (`DigitRoll`)
- Lặp: `karaoke` nâng cấp quét mask mềm + bám từ Whisper (`KaraokeFillSync`), `sheen` (`GradientWordSweep`), `weight-pump` (`FontWeightPump`)
- Hiệu ứng clip & trình chỉnh sửa: `clip-card` (`ClipCard`), `crash-zoom` (`CrashZoomReal`), `callout` (`ReticleLockOn`), đổi bảng màu nhanh (`palettePresets`) và kiểm tra QA tự động (`final-review.md`).

Trình chỉnh sửa trên web (`web/editor/`) lấy **cách tổ chức** từ workbench của video-shotcraft: kho trạng thái có hoàn tác bằng ảnh chụp toàn bộ dự án, cách tách clip (phần sau bắt đầu ở điểm nguồn cũ cộng đoạn đã qua nhân tốc độ), và bố cục thư viện / xem trước / thuộc tính / timeline.

Mã nguồn của các chuyển cảnh và của trình chỉnh sửa được **viết lại**, không chép từ repo đó. Nếu sau này có file nào chép hoặc chuyển thể trực tiếp từ video-shotcraft, ghi rõ ở đầu file đó, liệt kê thêm vào đây, và kèm toàn văn giấy phép Apache-2.0 của họ.

Nhạc và SFX của video-shotcraft **không được dùng**, vì mỗi file có giấy phép riêng.

## HyperFrames (heygen-com/hyperframes, Apache-2.0)

Thuật toán phát hiện điểm cắt trong `scripts/learn-video.py` (các hàm `cuts_in`, `cut_kind`, `find_cuts` và các ngưỡng `CUT_LEVEL`…`IN_MOTION`) được **chuyển thể** từ `src/measure/cuts.ts` của HyperFrames, https://github.com/heygen-com/hyperframes, giấy phép Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Bản chuyển thể viết lại bằng Python/numpy và bỏ phần nhận biết vật thể đi ra khỏi khung (`isEdgeExit`).
