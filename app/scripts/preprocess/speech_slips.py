"""Flag speech slips in transcript.json for the agent: repeated takes, Whisper text invented over noise,
filler sounds and stutters. Advisory only: it never edits the transcript or the cut.
"""
import difflib
import re

# Hesitation sounds. "à"/"ừ" are also real particles ("anh à"), so they count only as a segment's first word.
FILLERS = {"ừm", "ờ", "ơ", "ờm", "ừa", "ầm", "hmm", "hm", "um", "uh", "uhm", "ah", "eh"}
OPENING_FILLERS = {"à", "ừ"}
# A single repeated word is a stutter only for these; "xinh xinh", "từ từ" are real Vietnamese words.
STUTTER_WORDS = {"và", "thì", "là", "mà", "cái", "cũng", "này", "nó", "em", "anh", "chị", "mình", "bạn", "những",
                 "các", "có", "không", "để", "cho", "với", "của", "một", "đã", "đang", "sẽ", "rồi", "nhưng", "hay"}
HALLUCINATION_PHRASES = ("subscribe", "đăng ký kênh", "la la school", "ghiền mì gõ")
MAX_WORDS_PER_S = 9.0      # Vietnamese speech runs ~5-7 syllables/s; more means Whisper filled noise with text
RETAKE_LOOKAHEAD = 8       # later segments compared against each one
RETAKE_OVERLAP = 0.7       # share of the shorter sentence found again in the later one
RETAKE_MIN_WORDS = 4


def tokens(text):
    return re.findall(r"\w+", str(text).lower())


def is_hallucination(seg):
    words = seg.get("w") or []
    text = " ".join(tokens(seg.get("t", "")))
    if any(p in text for p in HALLUCINATION_PHRASES):
        return True
    if len(words) < 4:
        return False
    dur = max(0.01, words[-1]["e"] - words[0]["s"])
    zero = sum(1 for w in words if w["e"] - w["s"] <= 0.01)
    return len(words) / dur > MAX_WORDS_PER_S or zero * 2 >= len(words)


def cut_off_at(seg):
    """End time of the real speech when a take stops mid-sentence and Whisper finished it with 0 s words, else None."""
    words = seg.get("w") or []
    k = len(words)
    while k and words[k - 1]["e"] - words[k - 1]["s"] <= 0.01:
        k -= 1
    if k and (len(words) - k) * 2 >= len(words) and len(words) - k >= 2:
        return words[k - 1]["e"], " ".join(w["w"].strip() for w in words[:k])
    return None


def fillers(seg):
    out = []
    for k, w in enumerate(seg.get("w") or []):
        tok = tokens(w["w"])
        if len(tok) == 1 and (tok[0] in FILLERS or (k == 0 and tok[0] in OPENING_FILLERS)):
            out.append((w["s"], w["e"], w["w"].strip()))
    return out


def stutters(seg):
    """(start, end, text) of the first copy of a word group said twice in a row: the part to cut."""
    words = seg.get("w") or []
    toks = [" ".join(tokens(w["w"])) for w in words]
    out, i = [], 0
    while i < len(toks):
        for n in (3, 2, 1):
            a, b = toks[i:i + n], toks[i + n:i + 2 * n]
            if len(a) == n and a == b and all(a) and (n > 1 or a[0] in STUTTER_WORDS):
                out.append((words[i]["s"], words[i + n - 1]["e"], " ".join(w["w"].strip() for w in words[i:i + n])))
                i += n
                break
        else:
            i += 1
    return out


def _overlap(a, b):
    short = min(len(a), len(b))
    match = sum(m.size for m in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks())
    return match / short if short else 0.0


def annotate(transcript):
    """{segment index: [note, ...]} with the Vietnamese tags prep_summary.md prints."""
    notes = {}
    fake = {i for i, seg in enumerate(transcript) if is_hallucination(seg)}
    toks = [tokens(seg.get("t", "")) for seg in transcript]
    for i, seg in enumerate(transcript):
        n = notes.setdefault(i, [])
        cut = cut_off_at(seg)
        if cut and not any(p in " ".join(toks[i]) for p in HALLUCINATION_PHRASES):
            n.append(f"[TAKE DỞ — lời thật chỉ đến {cut[0]:.2f}s (\"{cut[1]}\"), chữ phía sau là Whisper tự đoán: bỏ hoặc cắt tại đó, không dùng làm phụ đề]")
            continue
        if i in fake:
            n.append("[NGHI WHISPER BỊA LỜI trên tiếng ồn — nghe lại, thường KHÔNG có lời thật: bỏ đoạn này, không dùng làm phụ đề]")
            continue
        if len(toks[i]) >= RETAKE_MIN_WORDS:
            for j in range(i + 1, min(len(transcript), i + 1 + RETAKE_LOOKAHEAD)):
                if j not in fake and len(toks[j]) >= RETAKE_MIN_WORDS and _overlap(toks[i], toks[j]) >= RETAKE_OVERLAP:
                    later = transcript[j].get("onset_s", transcript[j]["s"])
                    n.append(f"[TAKE LẶP — câu này được nói lại ở {later:.2f}s: so sánh, thường giữ bản sau nói trọn, bỏ bản này]")
                    break
        for s, e, w in fillers(seg):
            n.append(f"[TỪ ĐỆM \"{w}\" {s:.2f}-{e:.2f}s — cắt nếu không làm hụt chữ kế bên]")
        for s, e, w in stutters(seg):
            n.append(f"[LẶP TỪ \"{w}\" {s:.2f}-{e:.2f}s — nói vấp, cắt lần nói đầu]")
    return {i: n for i, n in notes.items() if n}
