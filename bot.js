// ═══════════════════════════════════════════
//  MENU UTAMA BOT AUDIOSTICKER
//  Koneksi WA, pairing, dan routing pesan
//  Fitur ada di folder features/, config di config.js
// ═══════════════════════════════════════════
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  Browsers,
  downloadMediaMessage,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import qrcode from "qrcode-terminal";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first"); // sandbox: IPv6 WA CDN timeout, IPv4 jalan
import "./lib/net-fix.js"; // matikan happy-eyeballs undici, paksa IPv4
import config from "./config.js";
import {
  sendNativeAudioSticker,
  downloadQuotedBuffer,
  audioSession,
  videoHasAudio,
  extractAudioFromVideo,
  getDonorAudioMessage,
  downloadDonorAudio,
  ensureAllProtosPatched,
  MEDIA_HOST,
} from "./features/audiosticker-native.js";
import {
  isAllowedSender,
  isOwner,
  parseAddUser,
  addAllowedSender,
  parseVideoChoice,
  videoChoiceQuestion,
  parseInjectChoice,
  injectChoiceQuestion,
  NO_AUDIO_DONOR_TEXT,
  DONOR_DOWNLOAD_FAIL_TEXT,
  DENIED_TEXT,
} from "./features/bot-policy.js";

import { buildMenuHtml, sendRichMenu } from "./features/richmenu.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logger = pino({ level: "silent" });

// per-chat pending state: { mediaBuf, audioBuf, mediaUrl, audioUrl }
const pending = new Map();

function classify(mtype) {
  // Cari key konten yang dikenal di SEMUA key — bukan hanya key pertama:
  // messageContextInfo (field 35) bisa muncul sebelum audioStickerMessage
  // (field 134) sehingga key pertama bukan konten medianya.
  for (const t of Object.keys(mtype || {})) {
    if (/^imageMessage$|^stickerMessage$|^audioStickerMessage$|^videoMessage$/.test(t)) return "media";
    if (/^audioMessage$/.test(t)) return "audio"; // mp3/ogg/m4a/voice note
    if (/^documentMessage$/.test(t)) {
      const name = (mtype.documentMessage?.fileName || "").toLowerCase();
      if (/\.(mp3|ogg|m4a|wav|opus)$/.test(name)) return "audio";
      if (/\.(jpg|jpeg|png|webp|gif|mp4)$/.test(name)) return "media";
      return "unknown";
    }
  }
  return "unknown";
}

// klasifikasi media dari pesan yang di-REPLY (quoted)
function classifyQuoted(mtype) {
  const q = mtype?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!q) return "unknown";
  return classify(q);
}

// Ambil node media dari pesan (bukan key pertama — messageContextInfo bisa duluan).
// Untuk audioStickerMessage, kembalikan stickerMessage di dalamnya.
function findMediaNode(mtype) {
  const m = mtype || {};
  if (m.audioMessage) return m.audioMessage;
  if (m.stickerMessage) return m.stickerMessage;
  if (m.audioStickerMessage?.message?.stickerMessage) return m.audioStickerMessage.message.stickerMessage;
  if (m.imageMessage) return m.imageMessage;
  if (m.videoMessage) return m.videoMessage;
  if (m.documentMessage) return m.documentMessage;
  return null;
}

// ambil buffer media: dari pesan langsung ATAU dari pesan yang di-reply
async function getMediaBuffer(sock, msg, mtype) {
  const quoted = mtype?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (quoted) {
    const buf = await downloadQuotedBuffer(sock, { message: quoted }).catch(() => null);
    if (buf && buf.length > 100) return buf;
  }
  const node = findMediaNode(mtype);
  if (!node?.mediaKey) return null;
  const buf = await downloadQuotedBuffer(sock, msg).catch(() => null);
  if (buf && buf.length > 100) return buf;
  const buf2 = await downloadMediaMessage(msg, "buffer", { host: MEDIA_HOST }, {
    reuploadRequest: sock.updateMediaMessage,
  });
  return buf2 && buf2.length > 100 ? buf2 : null;
}

async function sendText(sock, jid, msg, text) {
  for (let i = 1; i <= 3; i++) {
    try {
      await Promise.race([
        sock.sendMessage(jid, { text, quoted: msg }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 20000)),
      ]);
      console.log("REPLY OK ->", jid);
      return;
    } catch (e) {
      console.error(`REPLY percobaan ${i} GAGAL ->`, jid, e.message);
      if (i === 3) throw e;
      await new Promise(r => setTimeout(r, 2000));
    }
  }
}

const HELP = `🎨 *Bot Audiosticker — XCPT*

*Cara pakai:*
1. Ketik \`!as\` + kirim/reply audio (mp3/ogg/VN) 🎵
2. Kirim/reply gambar / GIF / stiker / video 🖼️
→ Audio sticker NATIVE dibikin — ikon speaker di WA! 🔊

Bisa dibalik (gambar dulu baru audio), dan tanpa \`!as\` juga bisa — media langsung dikenali.
Stiker yang sudah ada bisa diberi suara: kirim stikernya langsung setelah audio disimpan, atau reply stikernya pakai \`!as\`.
Suntik audio ke stiker polos: kirim stikernya → balas 1 (kirim audio) atau 2 (ambil audio dari stiker suara lain).
Video beraudio: bot akan tanya dulu — pakai audio video (balas 1) atau audio lain (balas 2).

Perintah: \`!menu\` bantuan`;

// ── Video: deteksi & pilihan audio ──
function isVideo(buf) {
  return Buffer.isBuffer(buf) && buf.length > 12 && buf.toString("ascii", 4, 8) === "ftyp";
}

// Ambil video yang sedang menunggu pilihan audio (null kalau tidak ada / sudah kedaluwarsa)
function getPendingVideo(sessionKey) {
  const p = pending.get(sessionKey);
  if (!p?.videoChoice) return null;
  if (Date.now() > p.expiresAt) {
    pending.delete(sessionKey);
    return null;
  }
  return p;
}

// Simpan video yang menunggu pilihan audio + tanyakan ke pengirim
async function askVideoAudioChoice(sock, jid, msg, sessionKey, videoBuf) {
  const prev = pending.get(sessionKey);
  const hasSavedAudio = audioSession.has(sessionKey) || !!prev?.audioBuf;
  pending.set(sessionKey, {
    mediaBuf: videoBuf,
    videoChoice: true,
    audioBuf: prev?.audioBuf,
    expiresAt: Date.now() + config.videoDecisionTimeoutMs,
  });
  setTimeout(() => {
    const p = pending.get(sessionKey);
    if (p?.videoChoice && Date.now() >= p.expiresAt) pending.delete(sessionKey);
  }, config.videoDecisionTimeoutMs + 1000).unref();
  await sendText(sock, jid, msg, videoChoiceQuestion(hasSavedAudio));
}

// Proses jawaban "1" / "2" untuk video yang menunggu pilihan audio
async function handleVideoChoice(sock, jid, msg, sessionKey, pv, choice) {
  pending.delete(sessionKey);
  if (choice === 1) {
    const audioBuf = await extractAudioFromVideo(pv.mediaBuf);
    await sendNativeAudioSticker(sock, jid, msg, audioBuf, pv.mediaBuf);
    return;
  }
  // choice === 2: audio lain
  if (audioSession.has(sessionKey)) {
    const { audioBuf } = audioSession.get(sessionKey);
    audioSession.delete(sessionKey);
    await sendNativeAudioSticker(sock, jid, msg, audioBuf, pv.mediaBuf);
    return;
  }
  if (pv.audioBuf) {
    await sendNativeAudioSticker(sock, jid, msg, pv.audioBuf, pv.mediaBuf);
    return;
  }
  // Belum ada audio lain → tunggu audio dikirim
  pending.set(sessionKey, {
    mediaBuf: pv.mediaBuf,
    awaitingAudio: true,
    expiresAt: Date.now() + config.videoDecisionTimeoutMs,
  });
  await sendText(sock, jid, msg, "Oke, kirim audionya (mp3/ogg/m4a/VN) 👉");
}

// ── Suntik audio ke stiker (v6) ──
function isStickerMessage(mtype) {
  const keys = Object.keys(mtype || {});
  return keys.includes("stickerMessage") || keys.includes("audioStickerMessage");
}

// Stiker di pesan langsung ATAU di pesan yang di-reply
function hasSticker(mtype) {
  if (isStickerMessage(mtype)) return true;
  const q = mtype?.extendedTextMessage?.contextInfo?.quotedMessage;
  return !!q && isStickerMessage(q);
}

// Ambil state suntik yang masih berlaku (null kalau tidak ada / kedaluwarsa)
function getPendingInject(sessionKey) {
  const p = pending.get(sessionKey);
  if (!p || (!p.injectChoice && !p.awaitingInjectAudio && !p.awaitingDonor)) return null;
  if (Date.now() > p.expiresAt) {
    pending.delete(sessionKey);
    return null;
  }
  return p;
}

// Timer pembersih state suntik (5 menit, sama seperti pilihan video)
function setInjectTimeout(sessionKey) {
  setTimeout(() => {
    const p = pending.get(sessionKey);
    if (p && (p.injectChoice || p.awaitingInjectAudio || p.awaitingDonor) && Date.now() >= p.expiresAt) {
      pending.delete(sessionKey);
    }
  }, config.videoDecisionTimeoutMs + 1000).unref();
}

// Simpan stiker target + tanyakan sumber audio (1/2)
async function askInjectAudioChoice(sock, jid, msg, sessionKey, stickerBuf) {
  pending.set(sessionKey, {
    mediaBuf: stickerBuf,
    injectChoice: true,
    expiresAt: Date.now() + config.videoDecisionTimeoutMs,
  });
  setInjectTimeout(sessionKey);
  await sendText(sock, jid, msg, injectChoiceQuestion());
}

// Proses jawaban "1" / "2" untuk suntik audio
async function handleInjectChoice(sock, jid, msg, sessionKey, p, choice) {
  if (choice === 1) {
    pending.set(sessionKey, {
      mediaBuf: p.mediaBuf,
      awaitingInjectAudio: true,
      expiresAt: Date.now() + config.videoDecisionTimeoutMs,
    });
    setInjectTimeout(sessionKey);
    await sendText(sock, jid, msg, "Oke, kirim audionya (mp3/ogg/m4a/VN) 👉");
    return;
  }
  // choice === 2: ambil audio dari stiker lain (donor)
  pending.set(sessionKey, {
    mediaBuf: p.mediaBuf,
    awaitingDonor: true,
    expiresAt: Date.now() + config.videoDecisionTimeoutMs,
  });
  setInjectTimeout(sessionKey);
  await sendText(sock, jid, msg, "Oke, kirim stiker suara yang mau diambil audionya 👉");
}

async function start() {
  // Patch proto di awal: pesan audio-sticker yang MASUK harus ter-decode
  // (audioMessage di dalamnya tidak dibuang) — penting untuk stiker donor (v6).
  ensureAllProtosPatched();
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, "auth"));
  const { version } = await fetchLatestBaileysVersion();

  const useQr = process.argv[3] === "qr";
  const sock = makeWASocket({
    version,
    logger,
    printQRInTerminal: false,
    browser: Browsers.ubuntu("Chrome"),
    auth: state,
    syncFullHistory: false,
  });

  sock.ev.on("creds.update", saveCreds);

  const botNumber = (process.argv[2] || config.botNumber);
  if (!useQr && !sock.authState.creds.registered && botNumber) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(botNumber.replace(/\D/g, ""), config.pairingCode);
        console.log(`PAIRING CODE: ${code.slice(0, 4)}-${code.slice(4)}`);
      } catch (e) {
        console.error("Gagal minta pairing code:", e.message);
      }
    }, 3000);
  }

  sock.ev.on("connection.update", (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (useQr && qr) {
      console.log("=== SCAN QR DI BAWAH INI (refresh tiap ~1 menit) ===");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "close") {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(path.join(__dirname, "auth"), { recursive: true, force: true });
        console.log("Logged out — auth dihapus, jalankan ulang untuk pairing baru.");
        process.exit(0);
      }
      console.log("Terputus, reconnect...", code);
      start();
    } else if (connection === "open") {
      console.log("terhubung");
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    const msg = messages[0];
    if (msg.key.fromMe) return;
    // Abaikan pesan dari channel & status — medianya tidak bisa didekripsi bot
    if (msg.key.remoteJid?.endsWith("@newsletter") || msg.key.remoteJid === "status@broadcast") return;
    const jid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.participantAlt || jid;
    const sessionKey = jid + "|" + sender;
    const text = (msg.message?.conversation || msg.message?.extendedTextMessage?.text || "").trim();
    const mtype = msg.message;
    console.log("PESAN MASUK:", jid, "keys:", Object.keys(mtype || {}), "text:", text.slice(0, 50));
    const isCmd = /^[.!]?\s*(as|astick|audiosticker|stikeraudio|menu|help)\b/i.test(text);

    try {
      const cls = classify(mtype);
      const wantsBot = isCmd || cls === "media" || cls === "audio";
      // Hanya pengirim yang diizinkan yang dilayani (teks biasa tetap diabaikan seperti sebelumnya)
      if (wantsBot && !isAllowedSender(sender)) {
        console.log("DITOLAK (bukan allowedSenders):", sender);
        await sendText(sock, jid, msg, DENIED_TEXT);
        return;
      }

      // "add user" / "!add" — hanya owner; reply ke pesan orang, atau "!add <nomor/LID>".
      // Langsung berlaku tanpa restart (daftar di memori + config.js ditulis).
      if (text && /^(?:[.!]\s*add|add\s*user)\b/i.test(text)) {
        if (!isOwner(sender)) {
          await sendText(sock, jid, msg, "🔒 Hanya owner yang bisa menambah pengguna.");
          return;
        }
        const ctx = mtype?.extendedTextMessage?.contextInfo;
        const quoted = ctx?.participant || ctx?.participantAlt;
        const parsed = parseAddUser(text, quoted);
        if (parsed?.error === "reply") {
          await sendText(sock, jid, msg, "↩️ Balas pesan orang yang mau ditambahkan dengan *!add*, atau kirim *!add <nomor/LID>*.");
          return;
        }
        if (parsed?.error === "nomor") {
          await sendText(sock, jid, msg, "❌ Nomor tidak valid. Contoh: *!add 6281234567890*");
          return;
        }
        const target = parsed.target;
        const meIds = [sock.authState.creds.me?.lid, sock.authState.creds.me?.id]
          .map((x) => String(x || "").split("@")[0].replace(/\D/g, ""))
          .filter(Boolean);
        if (meIds.includes(target.replace(/\D/g, ""))) {
          await sendText(sock, jid, msg, "🤖 Itu nomor bot sendiri — tidak perlu ditambahkan.");
          return;
        }
        try {
          const res = addAllowedSender(target);
          await sendText(
            sock, jid, msg,
            res === "added"
              ? `✅ Ditambahkan ke whitelist: ${target}\nDia sekarang bisa memakai bot (tanpa restart).`
              : `ℹ️ ${target} sudah ada di whitelist.`
          );
        } catch (e) {
          console.error("add user gagal:", e.message);
          await sendText(sock, jid, msg, "❌ Gagal menyimpan ke config.js. Coba lagi atau edit manual.");
        }
        return;
      }

      // "list user" — hanya owner; lihat siapa saja yang diizinkan.
      if (text && /^list\s*user\b/i.test(text.trim())) {
        if (!isOwner(sender)) {
          await sendText(sock, jid, msg, "🔒 Hanya owner yang bisa melihat whitelist.");
          return;
        }
        const list = config.allowedSenders || [];
        await sendText(
          sock, jid, msg,
          list.length
            ? `👥 Whitelist (${list.length}):\n${list.map((n) => "- " + n).join("\n")}`
            : "👥 Whitelist kosong — semua orang boleh memakai bot."
        );
        return;
      }

      // Jawaban pilihan audio (balasan "1" / "2") — video dulu, lalu suntik stiker
      if (text && !isCmd) {
        const pi = getPendingInject(sessionKey);
        if (pi && /^(batal|cancel|stop|gak jadi|nggak jadi|tidak jadi)\b/i.test(text)) {
          pending.delete(sessionKey);
          await sendText(sock, jid, msg, "👌 Suntik audio dibatalkan.");
          return;
        }
        const pv = getPendingVideo(sessionKey);
        const vchoice = pv ? parseVideoChoice(text) : null;
        if (pv && vchoice) {
          await handleVideoChoice(sock, jid, msg, sessionKey, pv, vchoice);
          return;
        }
        if (pi?.injectChoice) {
          const ichoice = parseInjectChoice(text);
          if (ichoice) {
            await handleInjectChoice(sock, jid, msg, sessionKey, pi, ichoice);
            return;
          }
        }
      }

      if (isCmd) {
        await handleCommand(sock, jid, msg, text, mtype, sessionKey);
        return;
      }

      // Media tanpa teks → lanjutkan pending flow
      if ((cls === "media" || cls === "audio") && !text) {
        // Video yang menunggu pilihan audio: media baru menggantikannya
        const pv = getPendingVideo(sessionKey);
        const pi = getPendingInject(sessionKey);
        let p = pending.get(sessionKey);
        if (pv && cls === "media") {
          pending.delete(sessionKey);
          p = null;
        }

        // v6 — menunggu stiker donor: cek audio dari objek pesan langsung,
        // tanpa download stikernya dulu
        if (pi?.awaitingDonor && cls === "media") {
          if (!getDonorAudioMessage(msg)) {
            await sendText(sock, jid, msg, NO_AUDIO_DONOR_TEXT);
            return;
          }
          const donorAudio = await downloadDonorAudio(msg).catch(() => null);
          if (!donorAudio) {
            await sendText(sock, jid, msg, DONOR_DOWNLOAD_FAIL_TEXT);
            return;
          }
          const targetBuf = pi.mediaBuf;
          await sendNativeAudioSticker(sock, jid, msg, donorAudio, targetBuf);
          pending.delete(sessionKey);
          return;
        }

        if (!p) {
          // otomatis mulai sesi
          p = {};
          pending.set(sessionKey, p);
        }
        const buf = await getMediaBuffer(sock, msg, mtype);
        if (!buf) throw new Error("Gagal ambil media dari pesan");
        if (cls === "audio") {
          // Audio dikirim saat video menunggu pilihan → pakai audio ini untuk videonya
          if (pv) {
            pending.delete(sessionKey);
            await sendNativeAudioSticker(sock, jid, msg, buf, pv.mediaBuf);
            return;
          }
          // v6 — audio untuk suntik stiker (sudah pilih 1, atau jawab prompt dengan audio langsung)
          if (pi && (pi.awaitingInjectAudio || pi.injectChoice)) {
            const targetBuf = pi.mediaBuf;
            pending.delete(sessionKey);
            await sendNativeAudioSticker(sock, jid, msg, buf, targetBuf);
            return;
          }
          // v6 — sedang menunggu donor, audio bukan donor
          if (pi?.awaitingDonor) {
            await sendText(sock, jid, msg, "⏳ Saya sedang menunggu stiker donor (stiker suara). Kirim stikernya, atau ketik *batal*.");
            return;
          }
          p.audioBuf = buf;
          await sendText(sock, jid, msg, "🎵 Audio diterima ✅");
        } else {
          // Video beraudio → tanyakan dulu audionya mau yang mana
          if (isVideo(buf) && (await videoHasAudio(buf))) {
            await askVideoAudioChoice(sock, jid, msg, sessionKey, buf);
            return;
          }
          // v6 — stiker baru saat suntik masih berjalan → ganti target, tanya ulang
          if (pi && (pi.injectChoice || pi.awaitingInjectAudio) && isStickerMessage(mtype)) {
            await askInjectAudioChoice(sock, jid, msg, sessionKey, buf);
            return;
          }
          p.mediaBuf = buf;
          // v4: audio sudah disimpan lewat !as → pakai langsung, jangan minta lagi
          if (!p.audioBuf && audioSession.has(sessionKey)) {
            const { audioBuf } = audioSession.get(sessionKey);
            audioSession.delete(sessionKey);
            pending.delete(sessionKey);
            await sendNativeAudioSticker(sock, jid, msg, audioBuf, buf);
            return;
          }
          // v6 — stiker polos tanpa audio → tanya sumber audio (1 = kirim audio, 2 = dari stiker lain)
          if (isStickerMessage(mtype) && !p.audioBuf) {
            await askInjectAudioChoice(sock, jid, msg, sessionKey, buf);
            return;
          }
          await sendText(sock, jid, msg, "🖼️ Media diterima ✅");
        }
        if (p.mediaBuf && p.audioBuf) {
          pending.delete(sessionKey);
          await sendNativeAudioSticker(sock, jid, msg, p.audioBuf, p.mediaBuf);
        } else {
          await sendText(sock, jid, msg,
            p.mediaBuf ? "Sekarang kirim audionya (mp3/ogg/m4a/VN) 👉" : "Sekarang kirim gambar/gif/stikernya 👉");
        }
      }
    } catch (e) {
      console.error(e);
      await sendText(sock, jid, msg, "❌ Error: " + e.message).catch(() => {});
    }
  });
}

async function handleCommand(sock, jid, msg, text, mtype, sessionKey) {
  if (/^[.!]?\s*(menu|help)\b/i.test(text)) {
    // coba kirim richmenu HTML interaktif, fallback ke teks
    try {
      await sendRichMenu(sock, jid, buildMenuHtml(), "🎨 XCPT Menu");
      console.log("RICHMENU TERKIRIM ->", jid);
      return;
    } catch (e) {
      console.error("RICHMENU gagal, fallback teks:", e.message);
    }
    await sendText(sock, jid, msg, HELP);
    return;
  }

  const body = text.replace(/^[.!]?\s*(?:as|astick|audiosticker|stikeraudio)\b\s*/i, "").trim();
  const cls = classify(mtype) !== "unknown" ? classify(mtype) : classifyQuoted(mtype);

  // !as + reply/kirim media (step flow native)
  if (cls === "media" || cls === "audio") {
    const buf = await getMediaBuffer(sock, msg, mtype);
    if (!buf) throw new Error("Gagal ambil media dari pesan");

    if (cls === "audio") {
      // step 1: simpan audio
      audioSession.set(sessionKey, { audioBuf: buf });
      await sendText(sock, jid, msg,
        "🎵 Audio disimpan ✅\n\n*Step 2:* kirim / reply gambar, stiker, GIF, atau video-nya 👉");
      return;
    }

    // VIDEO beraudio → tanyakan dulu: pakai audio video atau audio lain
    if (cls === "media" && isVideo(buf)) {
      const hasAudio = await videoHasAudio(buf);
      if (hasAudio) {
        await askVideoAudioChoice(sock, jid, msg, sessionKey, buf);
        return;
      }
      // video tanpa audio → perlakukan seperti media biasa (tunggu audio)
    }

    // media + cek audio tersimpan?
    if (audioSession.has(sessionKey)) {
      const { audioBuf } = audioSession.get(sessionKey);
      audioSession.delete(sessionKey);
      await sendNativeAudioSticker(sock, jid, msg, audioBuf, buf);
      return;
    }

    // v6 — stiker tanpa audio tersimpan → tanya sumber audio (1/2)
    if (hasSticker(mtype)) {
      await askInjectAudioChoice(sock, jid, msg, sessionKey, buf);
      return;
    }

    // belum ada audio → simpan sebagai pending, tunggu audio
    pending.set(sessionKey, { mediaBuf: buf });
    await sendText(sock, jid, msg,
      "🖼️ Media diterima ✅\nSekarang kirim audionya (mp3/ogg/m4a/VN) 👉");
    return;
  }

  // !as kosong → mulai sesi, tunggu media berikutnya
  if (!pending.has(sessionKey)) pending.set(sessionKey, {});
  await sendText(sock, jid, msg,
    "🎨 Siap! Sekarang kirim *audio* (mp3/ogg/m4a/VN) 🎵 atau *gambar/GIF/stiker/video* 🖼️\n\n(bot akan nunggu keduanya, lalu langsung gabung jadi audio sticker 🔊)");
}

start();
