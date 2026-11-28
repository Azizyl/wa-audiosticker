// ═══════════════════════════════════════════
//  KONFIGURASI BOT AUDIOSTICKER
//  Edit semua pengaturan di file ini saja — tanpa .env
// ═══════════════════════════════════════════

export default {
  // Nomor WA bot (untuk pairing code) — juga bisa lewat argumen: node bot.js 628xx
  botNumber: "6283148948917",

  // Kode pairing custom (max 8 karakter, alfanumerik, ditampilkan XXXX-XXXX)
  pairingCode: "JERE0001",

  // Metadata stiker (EXIF) — tampil di detail stiker WA
  sticker: {
    pack: "XCPT",
    author: "XCPT",
  },

  // Durasi maksimal audio di audio sticker (detik, max 25)
  maxAudioDuration: 25,

  // Batas ukuran stiker (byte). Video/gambar otomatis diturunkan kualitasnya sampai di bawah ini.
  // Durasi & audio tidak diubah — hanya kualitas visual.
  maxStickerBytes: 1024 * 1024, // 1 MB

  // Prefix perintah yang dikenali: "!as" / ".as" / "as"
  prefixes: [".", "!", ""],

  // Perintah fitur audiosticker
  commands: ["as", "astick", "audiosticker", "stikeraudio"],
};
