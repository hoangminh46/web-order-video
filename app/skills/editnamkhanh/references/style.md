# Nam Khánh style, measured from V10.07copy

One reference video: 47.4 s, 1080x1920, 60 fps, an iPhone 15 Pro Max ad for the Nam Khánh phone shop in Hải Phòng, spoken by a saleswoman to camera. The numbers are measured from its draft. The reasons are my reading of them, since the user has not stated them, so treat a reason as a guide and the number as the fact. A rule seen once in one video is a starting point, not a law.

## Fixed and free (the user's, 2026-11-05)
"Tự phong phú phong cách edit, đừng theo một khuôn mẫu, chỉ cần đúng bộ nhận diện thương hiệu." The user said this first about the GDTT skill, then asked for it in every edit skill. Only the identity below is fixed. The rest of this file describes the videos it was measured from: examples to depart from, not a recipe to repeat. Two videos in a row should not look like one template with new words. The user's own corrections, marked as theirs below, still hold wherever they are about quality rather than one video's layout.

**Fixed, the identity.** The user has not listed it, so this is my reading of the reference. If they correct it, change it here.
- Logo `assets/el/logo.png` at the top for the whole video (the user put it back to full length on V11.05), and the shop's name.
- SVN-Product Sans Bold for every line, titles and the call to action included, with VL-Aston-Script-Regular as an accent inside it (the user's, V11.05). The user took SFU Futura off every visible title on V11.05, so leave it out unless they ask for it.
- Letter spacing -0.05, the soft black shadow, and a text background on subtitles only (the user's).
- iOS emoji for stickers, not other 3D sets (the user's).
- Prices and warranty terms exactly as spoken, and footage of the model being sold.
- Native, editable layers in CapCut.

**Free, choose per video and per section by what is being said.**
- Shape: the product hook, question, reasons, price order is one arc. Open another way when the take suggests it.
- Layout and size of titles. The soft-then-heavy pair is one option. Others: one giant word, words beside the speaker or subject, the lower half, a left-aligned column, two words apart for a comparison, no text for a beat.
- Devices: pills, card, strike, stickers and the product photo can each be changed or dropped.
- Zoom patterns, transitions and text animation: anything in `assets/tpl.json`. `extract_motion.py` adds what the user has used in other projects. `push=(1.0, 1.1)` on a `BROLL` row drifts a shot in or out.
- Shot length and how much of the speaker is on screen.

`finish()` prints `SAME LOOK AGAIN`, `MOULD`, `ONE ANIMATION`, `FEW ANIMATIONS` and `NO MOVEMENT` when a plan falls into one mould. The numbers are my guess, so treat each as a prompt to look again.

## The user's corrections on V11.05 (2026-11-07, MacBook Air M4)
The user re-cut and re-typed my build in CapCut and asked me to learn from it. Measured from their saved draft against my `model.json`.

**Cutting**
- They deleted the opener I had borrowed from another take ("Mục tiêu mới, MacBook mới" from IMG_0396, a wider framing), with its two titles and the ball sound. The video now opens on the hook line itself. Don't stitch a line from another take or framing in front of the hook.
- They dropped the leading "Và" of the hook.
- They trimmed two piece starts by 0.41 s and 0.29 s. Both of my starts carried the tail of the previous word, because whisper's word starts on that take ran 0.3-0.5 s early. Their cuts sit about 0.05 s before the voice comes in. Set every start and end with `onset.py` (loudness in 0.05 s steps), not from whisper's timings.
- They split pieces at sentence turns without cutting (5.25 s for the name reveal, 23.5 s at "tư vấn"), so each phrase gets its own subtitle and shot.
- They changed the transition out of the hook from "Kéo vào" 0.5 s to "Hút vào" 0.97 s (now in `tpl.json`).
- They split the first subtitle, 8 words, into "nếu như bạn đang cần" and "một chiếc MacBook". The hook's subtitles should be short, 3-5 words.
- They made the hook's cut-out copy into a compound clip with "Tách nền" and revealed it with a feathered mask line wiping diagonally over 0.68 s. They also added the face effect "Ý tưởng hay 1" for the first 2.9 s.

**Type**
- VL-Aston-Script-Regular as an accent, all white: the capital initial of a word in script and the rest in Product Sans ("M"ạnh, "N"hỏ gọn, "T"riệu, "N"am "K"hánh), or a whole soft word in script ("thiết kế", "Macbook" stacked over "AIR M4"). Use `accent("Nam Khánh")` in a plan, or a run with a third field `("Macbook\n", 10, "S")`.
- Soft words in sentence case, filler dropped from titles: "vừa MẠNH" became "Mạnh", "vừa NHỎ GỌN" became "Nhỏ gọn", "chỉ cần trả trước 10 TRIỆU" became "trả trước" on its own layer, then "10 Triệu" (10 at size 13, Triệu at 9). "NAM KHÁNH" became "Nam Khánh".
- Product Sans Bold replaced SFU Futura on MỎNG NHẸ, HIỆU NĂNG MẠNH MẼ, every pill word and 12 THÁNG. In a second pass it also replaced Futura on INBOX NGAY!!!, BỀN BỈ and the struck QUẠT TẢN NHIỆT. Only the body of "Nhỏ gọn" kept Futura, behind a script "N". Capitals stay in capitals, set in Product Sans.
- Product name: "Macbook" in script over "AIR M4" in Product Sans, line spacing -0.4, scale 2.44, no photo behind it.

**Elements**
- They hid the glass card and its four lines, and gave each spoken phrase of the promise its own subtitle instead. They also hid the money bag. They kept the four pills.
- In the first pass they cut the logo to the hook (0-7.47 s); in the second they put it back for the whole video. The whole length stands.

**Sound**
- Music raised from 0.14 to 0.24, as one continuous segment from 1.27 s of the track to the end. `music()` now defaults to 0.24.
- They isolated the voice ("Giọng hát") as expected, and grouped several sections into compound clips (the hook name with its cut-out, the design shot with its A-roll, the price with its two shots).

**Footage**
- They swapped my closing sky-blue shot (IMG_0405, sharpness 42) for an Instagram unboxing of the same colour (renzsadiwa). That was their choice; its licence is unknown.
- They asked me to replace the shop shots at 22.05-30.18 s, because they shook and were soft: IMG_7171, IMG_6518, IMG_6516, IMG_7488, with shake 3-13 px per 0.1 s at 540 px and sharpness 320-960. Run `footage_quality.py` on the filler folders before choosing. Prefer shots with shake under 1 (tripod), such as `Tháng 10/KH/` and the project's own 4K tripod clips, and check the window you use, since a clip can be steady in one part and shaky in another.
- Of my four replacements they kept three tripod shots (KH/IMG_8307, IMG_7028 at 4 s, KH/IMG_7484(1)) and swapped the first, the project's 4K shot of a man stacking MacBook boxes, for IMG_6518 at 2.7-4.1 s: staff explaining to a customer, shake about 0.5-3. For "tại Nam Khánh thì anh chị sẽ được" they wanted staff with a customer, not boxes. The content of the line comes first; steadiness is a filter among shots that show it.

## Shape of the video
| Time | Section | What the viewer sees |
|---|---|---|
| 0-1.8 s | Product hook | Speaker in front of the product photo and name, on a "pokemon ball" sound |
| 1.8-7.3 s | The question | Speaker on camera, zoom snaps in, a shocking keyword: "Chênh nhau / CẢ TRIỆU" with a money bag |
| 7.3-33 s | The answer | B-roll covers everything, the voice continues. List in glass pills, then the shop's process, then the warranty promise in a glass card |
| 33-40 s | Price and CTA | Speaker back on camera after a wave transition: product reprise, "chỉ từ 18TR", "INBOX NGAY!!!" |
| 40-43.6 s | The offer | Speaker on camera, slow push |
| Not on the timeline | Cover | The reference's last 3.8 s (muted speaker, product, the hook's question) is what the user cuts out for the thumbnail. The video ends on the CTA, and `thumbnail.py` makes the cover. |

The arc is question, reasons, proof, promise, price, inbox.

## Cutting
- Pauses are removed tightly: the 26 s body comes from 33 s of take, in 14 pieces, some only 0.43 s. Gaps between kept pieces are mostly 0.17-0.35 s of source.
- The take with the speaker is on top only in hook and CTA. The body shows no A-roll, so jump cuts stay hidden.
- B-roll shots run 1.4-4.9 s and change with the topic, not on every word. Mix of the shop, testing machines, staff with customers, and a polished product commercial for premium moments.
- The reference nests the body in a compound clip. The skill keeps it flat, since flat is easier to adjust and the user can compound it themselves.

## Picture
- Grade on every clip: contrast 0.12, saturation 0.04.
- Beauty on every shot of the speaker: "Làm thon gọn mặt" 0.4, "Chiều rộng" 0.09, "Làm mịn" 0.2, "Thon thả" 0.16, plus "Trắng hồng" and "Hàm". `build.py` clones them from the reference.
- Zoom on the speaker: scale 1.0 to 1.2 in 0.22-0.38 s as a snap on the line that starts a section, hold, back out in about 0.3 s. Over a long line, a slow push: 1.0 to 1.2 over 2.15 s, or down from 1.2 to 1.0 over 3.5 s, 1.0 to 1.1 over 3.6 s.
- Transitions only between sections, on the shot before the join: "Sóng bên trái" 0.8 s out of the hook, "Sóng cuộn" 0.5 s out of the body.
- Logo: `assets/el/logo.png` at the top centre for the whole video, y 0.862, scale 0.409 (441 px wide).

## Type
All text has letter spacing -0.05 and the soft black shadow from the template, alpha 0.45 (0.9 on the closing line).
- **Background:** only subtitles have CapCut's text background (black, alpha 0.4). Titles, pills and card lines have it off (the user's correction on V10.06), even though the reference's stored values had it on.
- **Subtitles:** SVN-Product Sans Bold, size 10, scale 1, white, y -0.46 (1402 px down), one line, up to 10 words, spoken words only. A line that a title already says on screen gets no subtitle, as with the list words and "INBOX NGAY".
- **Impact words:** in the reference SFU Futura Bold in capitals (since V11.05 Product Sans Bold, the user's), scale 2-3, in the top half: y 0.4-0.5. "CẢ TRIỆU", "TRƯỚC KHI LÊN KỆ", "INBOX NGAY!!!".
- **Softer words and numbers:** SVN-Product Sans Bold, scale 1.8-2.3, sentence case or mixed: "Chênh nhau", "kiểm tra kỹ", "khách hàng kiểm tra". Mixed sizes in one layer for a price: "chỉ từ" size 6, "18" size 10, "TR" size 13.
- **Product name:** in the reference SFU Futura Bold, two lines, scale about 3.1, behind the speaker. Since V11.05 a script word over a Product Sans line, for example `[("Macbook
", 10, "S"), ("AIR M4", 10)]`.
- **Small supporting list:** Product Sans size 11, scale 1, with a leading dash, left aligned for a two-line item.

Text animation, 0.5 s in:
| Animation | Used for |
|---|---|
| Mờ hiện ra | Soft first word of a pair ("Chênh nhau", "kiểm tra kỹ") |
| Chân trời hy vọng | The heavy word that lands after it ("CẢ TRIỆU", "TRƯỚC KHI LÊN KỆ") |
| Tiếng nhảy lên xuống | Product name, and the glass pill words (the user chose this after trying "Bật lên") |
| Gõ con trỏ | A typed line with a keyboard sound |
| Hiện sang phải | Price |
| Rung (loop) | Call to action |
| Tiếp xúc bên phải, Trượt lên, Rơi hiện ra | The three lines of the glass card, each different |

Pairs are the signature: a soft word first, then a heavy word about half a second later, stacked with a sticker beside them.

## Elements
- **Stickers:** one iOS emoji beside a keyword, about 210 px: money bag on money, magnifier on checking. The user rejected other 3D icon sets on V10.06. Enter with "Thu nhỏ" or "Rõ dần".
- **Product photo:** the phone on a clean background, with the name over it. Comes back at the price and at the end. The user allows product photos and elements to be found on the internet when they supply none; `SKILL.md` step 3 has the rules.
- **Glass pills:** when the speaker lists things, each word gets its own pill on the spoken word, scattered on the canvas, all leaving together. After entering they float like bubbles: about 6 px across and 9 px up and down, sways of 2.6 s and 2 s, each pill out of step with the others. The user asked for this float and for the glass to be editable.
- **Glass card:** one card holds a stacked promise, lines arriving one at a time, floating as one piece.
- **Strike:** a rejected word with a red marker line wiping across it in 0.72 s, on a pencil sound. The reference also blurs the word as the line crosses (Mờ, 0 to 0.25) inside a compound clip; the flat build omits the blur.
- **Glass is not blur.** A PNG cannot blur the footage behind it. These look clear with a grey frost, which keeps white type readable on white shop walls.

## Sound
- Voice: the user isolates it in CapCut ("Giọng hát") and mutes the original. Isolated voice at 1.0, original at 0.
- SFX at 0.56, on almost every entrance, matched to meaning:
| Name in `planlib.S` | Use |
|---|---|
| BALL | The opening product hit |
| WOOSH | Section changes and big entrances |
| ZOOM | A swell before a section change |
| POP1-POP4 | Each pill gets a different pop |
| CASH | Money and price |
| SCAN | Checking and data |
| PENCIL | Strike |
| WRONG / RIGHT | A rejected item / a promise that lands |
| TYPE | Typed text |
| REMEMBER | A long swell under the card's big line |
| BELL | Call to action |
- Music at 0.14 in the reference, 0.24 since the user's V11.05 correction: "Driving Funk Rock Groove" from 18.78 s of the track, ending as the loop-back starts. A second video should choose a similar driving, upbeat track if the user wants variety; only this one is in the template.

## Second video (V10.06), choices not yet confirmed by the user
- A spec list and a use list each got their own pills. A short word struck out ("GIÁ") needs `over=2.0`, or the line is too thin and short. The strike line now sits above the text.
- Music started from 0 of the track, because the body ran longer than the reference.

## Wording rule
Everything on screen comes from what the speaker said, plus the product name, the price and the CTA the speaker states. This is an ad with a price and a warranty promise in it, so a wrong figure is a real problem. Never invent one, and report every price and warranty term you relied on.

## Text animations from editappleui (added 2026-11-11)
Copied from `editappleui/assets/tpl.json` into this skill's library. Use them by name in `anim=`, as before. Entrances only. Uses are suggestions taken from appleui and the names, not tested in this style, so check in CapCut. Seven appleui animations (Mây gió, Tia sao lấp lánh, Vũ điệu thần tiên, Đập nhịp, Độ mờ thấp, Văn bản hình tròn, Rõ dần từ giữa) were left out because their effect files are not in this machine's CapCut cache.

| Animation | Use for |
|---|---|
| Nút mũi tên, Kéo để chọn | text that reads as a UI button or a selection |
| Phóng to hộp văn bản, Căn tỷ lệ xoay hộp, Mở bung hiện vào | text in a box, pill or card |
| Nhấn mạnh ngôi sao, Trượt sao, Tuyết rung | a sparkle accent on a benefit |
| Đèn điện | a flicker-on, sign-like word |
| Trượt xuống | a word dropping in from above |
