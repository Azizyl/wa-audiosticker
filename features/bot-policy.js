// ═══════════════════════════════════════════
//  KEBIJAKAN BOT (pure helpers, tanpa Baileys)
//  - Siapa yang boleh memakai bot (allowlist)
//  - Pilihan audio video (dari video / audio lain)
//  File ini bisa diuji langsung dengan node.
// ═══════════════════════════════════════════
import config from "../config.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const CONFIG_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "config.js"
);

// ── Kelola whitelist dari dalam bot (tanpa restart) ──
// Owner = entri pertama allowedSenders (LID Nman). Hanya owner yang boleh
// menambah pengguna — kalau bukan owner, perintah "add user" ditolak.
export function isOwner(senderId) {
  const list = config.allowedSenders;
  if (!Array.isArray(list) || list.length === 0) return true;
  return normalizeSenderId(senderId) === normalizeSenderId(list[0]);
}

// Parse perintah tambah pengguna. Bentuk yang diterima:
//   "add user <nomor/LID>" | "add user" (balas pesan orang)
//   "!add <nomor/LID>" | "!add" (balas pesan orang) — juga ".add"
//   "!add user <nomor/LID>" juga bisa (kata "user" diabaikan).
// Return { target } | { error: "reply" | "nomor" } | null (bukan perintah add user).
export function parseAddUser(text, quotedParticipant) {
  const m = String(text || "")
    .trim()
    .match(/^(?:[.!]\s*add|add\s*user)\b\s*(.*)$/i);
  if (!m) return null;
  let arg = (m[1] || "").trim();
  // "!add user" / "add user" tanpa nomor: "user" hanya kata pengisi.
  if (/^user$/i.test(arg)) arg = "";
  if (arg) {
    let num = arg.replace(/\D/g, "");
    if (num.startsWith("08")) num = "62" + num.slice(1);
    if (!/^\d{10,20}$/.test(num)) return { error: "nomor" };
    return { target: num };
  }
  const q = normalizeSenderId(quotedParticipant);
  if (!q) return { error: "reply" };
  return { target: q };
}

// Tambah ke allowlist: tulis config.js dulu, baru ubah daftar di memori —
// jadi langsung berlaku tanpa restart, dan tetap ada setelah restart.
// Return "added" | "exists". Throw kalau config.js gagal ditulis.
export function addAllowedSender(target) {
  const list = config.allowedSenders;
  const norm = normalizeSenderId(target);
  if (list.some((e) => normalizeSenderId(e) === norm)) return "exists";
  const src = fs.readFileSync(CONFIG_PATH, "utf8");
  const body = [...list, target].map((n) => `"${n}"`).join(", ");
  const out = src.replace(
    /allowedSenders\s*:\s*\[[\s\S]*?\]/,
    `allowedSenders: [${body}]`
  );
  if (out === src)
    throw new Error("gagal menulis allowedSenders di config.js");
  fs.writeFileSync(CONFIG_PATH, out);
  execFileSync(process.execPath, ["--check", CONFIG_PATH], {
    stdio: "ignore",
  });
  list.push(target);
  return "added";
}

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
