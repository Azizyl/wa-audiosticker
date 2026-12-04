// ═══════════════════════════════════════════
//  KEBIJAKAN BOT (pure helpers, tanpa Baileys)
//  - Siapa yang boleh memakai bot (allowlist)
//  - Pilihan audio video (dari video / audio lain)
//  File ini bisa diuji langsung dengan node.
// ═══════════════════════════════════════════
import config from "../config.js";

// "628xxx@s.whatsapp.net" / "963...@lid" / "628xxx" → "628xxx" / "963..."
export function normalizeSenderId(id) {
  return String(id || "").split("@")[0].replace(/\D/g, "");
}

// true kalau pengirim boleh memakai bot.
// Daftar kosong (atau tidak diisi) = semua orang boleh.
export function isAllowedSender(senderId) {
  const list = config.allowedSenders;
  if (!Array.isArray(list) || list.length === 0) return true;
  const me = normalizeSenderId(senderId);
  if (!me) return false;
  return list.some((entry) => normalizeSenderId(entry) === me);
}

// Jawaban pilihan audio video → 1 (audio video) / 2 (audio lain) / null (bukan jawaban)
export function parseVideoChoice(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return null;
  if (/^1([^\d]|$)/.test(t)) return 1;
  if (/^2([^\d]|$)/.test(t)) return 2;
  if (/\bvideo\b|\bvid\b|dari video|audio video/.test(t)) return 1;
  if (/\blain\b|\bbaru\b|\bbeda\b|kirim audio|audio lain/.test(t)) return 2;
  return null;
}

// Teks pertanyaan saat video beraudio diterima
export function videoChoiceQuestion(hasSavedAudio) {
  const line2 = hasSavedAudio
    ? "2️⃣ Audio lain (pakai audio yang sudah kamu simpan) — balas *2*"
    : "2️⃣ Audio lain (kirim audionya setelah ini) — balas *2*";
  return (
    "🎬 Video diterima. Audionya mau pakai yang mana?\n" +
    "1️⃣ Audio dari video ini — balas *1*\n" +
    line2
  );
}

// Jawaban pilihan sumber audio suntik → 1 (kirim audio) / 2 (dari stiker lain) / null
export function parseInjectChoice(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return null;
  if (/^1([^\d]|$)/.test(t)) return 1;
  if (/^2([^\d]|$)/.test(t)) return 2;
  if (/kirim audio|input audio|audio baru|upload audio|rekam|voice note|\bvn\b|dari audio/.test(t)) return 1;
  if (/stiker lain|dari stiker|ambil.*stiker|donor|stiker suara|stiker yang lain/.test(t)) return 2;
  return null;
}

// Teks pertanyaan saat stiker polos diterima tanpa audio tersimpan
export function injectChoiceQuestion() {
  return (
    "🎵 Mau suntik audio dari mana?\n" +
    "1️⃣ Kirim audio (mp3/ogg/m4a/VN) — balas *1*\n" +
    "2️⃣ Ambil dari stiker lain — balas *2*\n" +
    "⏰ Berlaku 5 menit."
  );
}

// Stiker donor ternyata stiker biasa (tanpa audio) — sopan, beri kesempatan lagi
export const NO_AUDIO_DONOR_TEXT =
  "🙏 Stiker ini tidak ada audionya (stiker biasa). Kirim stiker suara lain ya, atau ketik *batal* untuk berhenti.";

export const DONOR_DOWNLOAD_FAIL_TEXT =
  "❌ Gagal mengambil audio dari stiker itu. Coba kirim stiker suara lain, atau ketik *batal*.";

export const DENIED_TEXT =
  "🔒 Maaf, bot ini hanya bisa dipakai oleh pengguna yang diizinkan.";
