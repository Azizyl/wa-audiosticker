// ═══════════════════════════════════════════
//  FITUR: AUDIO STICKER NATIVE (tanpa API)
//  Stiker asli bersuara — ikon speaker + waveform di WA
//  Diadaptasi dari plugin elysia (arthazy)
// ═══════════════════════════════════════════
import {
  proto,
  prepareWAMessageMedia,
  downloadContentFromMessage,
} from "@whiskeysockets/baileys";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import webpmux from "node-webpmux";
import config from "../config.js";

const execFileAsync = promisify(execFile);

// Sesi audio per user: key "chat|sender" -> { audioBuf }
export const audioSession = new Map();

// ── EXIF webp (nama pack & author) ──
async function addExif(webpBuf) {
  try {
    const img = new webpmux.Image();
    await img.load(webpBuf);
    const json = {
      "sticker-pack-id": randomBytes(32).toString("hex"),
      "sticker-pack-name": config.sticker.pack,
      "sticker-pack-publisher": config.sticker.author,
      emojis: [""],
    };
    const exifAttr = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
      0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
    ]);
    const jsonBuffer = Buffer.from(JSON.stringify(json), "utf8");
    const exif = Buffer.concat([exifAttr, jsonBuffer]);
    exif.writeUIntLE(jsonBuffer.length, 14, 4);
    img.exif = exif;
    return await img.save(null);
  } catch {
    return webpBuf; // gagal exif → teruskan tanpa exif
  }
}

// ── Patch proto WA agar audioStickerMessage tidak dibuang saat relay ──
// v6: patch diperluas ke DECODE. Skema Baileys tidak mengenal audioStickerMessage
// (field 134 di Message) maupun audioMessage di StickerMessage (field 26) —
// decode bawaan membuang keduanya (terbukti: encode 463 byte -> decode hanya
// tersisa messageContextInfo). Tanpa patch decode, audio dari stiker donor
// yang masuk tidak akan pernah terlihat bot.
function patchMessageProto(M) {
  if (!M || M.__audioStickerPatchedV6) return;

  // --- Decode: baca field tak dikenal dari bytes mentah (wire parsing minimal) ---
  const skipVarint = (buf, pos) => {
    let p = pos;
    while (p < buf.length && p < pos + 10) {
      if ((buf[p++] & 0x80) === 0) return p;
    }
    return p;
  };
  const readTag = (buf, pos) => {
    let value = 0;
    let shift = 0;
    let p = pos;
    while (p < buf.length && p < pos + 5) {
      const b = buf[p++];
      value |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return [value, p];
      shift += 7;
    }
    return [null, p];
  };
  const skipFieldBytes = (buf, pos, wire) => {
    if (wire === 0) return skipVarint(buf, pos);
    if (wire === 1) return pos + 8;
    if (wire === 5) return pos + 4;
    if (wire === 2) {
      const [len, p] = readTag(buf, pos);
      if (len === null) return buf.length;
      return p + len;
    }
    return buf.length; // wire tidak dikenal — berhenti
  };
  // Cari satu field length-delimited di bytes pesan (top-level saja).
  const findLengthDelimitedField = (buf, start, end, fieldNo) => {
    let pos = start;
    while (pos < end) {
      const [tag, p1] = readTag(buf, pos);
      if (tag === null) return null;
      const field = tag >>> 3;
      const wire = tag & 7;
      if (field === fieldNo && wire === 2) {
        const [len, p2] = readTag(buf, p1);
        if (len === null || p2 + len > end) return null;
        return buf.subarray(p2, p2 + len);
      }
      const next = skipFieldBytes(buf, p1, wire);
      if (next <= pos) return null;
      pos = next;
    }
    return null;
  };
  // Ambil (buffer, awal, akhir) dari argumen decode(r, l, e):
  // r bisa Reader protobufjs (punya .buf/.pos) atau Uint8Array.
  const decodeArgsRange = (r, l) => {
    const isReader = r && typeof r === "object" && r.buf instanceof Uint8Array;
    const buf = isReader ? r.buf : r;
    if (!(buf instanceof Uint8Array)) return null;
    const start = isReader ? r.pos : 0;
    const end = l === undefined ? buf.length : Math.min(buf.length, start + l);
    return { buf, start, end };
  };

  if (typeof M.decode === "function") {
    const prevMsgDecode = M.decode;
    M.decode = function (r, l, e) {
      const range = decodeArgsRange(r, l);
      const msg = prevMsgDecode.call(this, r, l, e);
      if (range && !msg.audioStickerMessage && M.FutureProofMessage) {
        const raw = findLengthDelimitedField(range.buf, range.start, range.end, 134);
        if (raw) {
          try { msg.audioStickerMessage = M.FutureProofMessage.decode(raw); } catch {}
        }
      }
      return msg;
    };
  }

  if (M.StickerMessage && typeof M.StickerMessage.decode === "function") {
    const prevStickerDecode = M.StickerMessage.decode;
    M.StickerMessage.decode = function (r, l, e) {
      const range = decodeArgsRange(r, l);
      const msg = prevStickerDecode.call(this, r, l, e);
      if (range && !msg.audioMessage && M.AudioMessage) {
        const raw = findLengthDelimitedField(range.buf, range.start, range.end, 26);
        if (raw) {
          try { msg.audioMessage = M.AudioMessage.decode(raw); } catch {}
        }
      }
      return msg;
    };
  }

  if (M.StickerMessage && typeof M.StickerMessage.encode === "function") {
    const prevStickerEncode = M.StickerMessage.encode;
    M.StickerMessage.encode = function (message, writer) {
      const audio = message?.audioMessage;
      if (audio && Object.prototype.hasOwnProperty.call(message, "audioMessage")) {
        delete message.audioMessage;
      }
      const w = prevStickerEncode.call(this, message, writer);
      if (audio && M.AudioMessage) {
        message.audioMessage = audio;
        M.AudioMessage.encode(audio, w.uint32(210).fork()).ldelim();
      }
      return w;
    };

    if (typeof M.StickerMessage.fromObject === "function") {
      const prevStickerFromObj = M.StickerMessage.fromObject;
      M.StickerMessage.fromObject = function (object) {
        const msg = prevStickerFromObj.call(this, object);
        if (object?.audioMessage) {
          msg.audioMessage = M.AudioMessage?.fromObject
            ? M.AudioMessage.fromObject(object.audioMessage)
            : object.audioMessage;
        }
        return msg;
      };
    }
  }

  const prevMsgEncode = M.encode;
  M.encode = function (message, writer) {
    const asm = message?.audioStickerMessage;
    if (asm) {
      if (Object.prototype.hasOwnProperty.call(message, "stickerMessage")) {
        delete message.stickerMessage;
      }
      if (Object.prototype.hasOwnProperty.call(message, "audioStickerMessage")) {
        delete message.audioStickerMessage;
      }
    }
    const w = prevMsgEncode.call(this, message, writer);
    if (asm && M.FutureProofMessage) {
      message.audioStickerMessage = asm;
      M.FutureProofMessage.encode(asm, w.uint32(1074).fork()).ldelim();
    }
    return w;
  };

  if (typeof M.fromObject === "function") {
    const prevMsgFromObj = M.fromObject;
    M.fromObject = function (object) {
      const msg = prevMsgFromObj.call(this, object);
      if (object?.audioStickerMessage) {
        const rawInner =
          object.audioStickerMessage.message || object.audioStickerMessage;
        const inner = M.fromObject(rawInner);
        if (
          inner?.stickerMessage &&
          rawInner?.stickerMessage?.audioMessage &&
          !inner.stickerMessage.audioMessage
        ) {
          inner.stickerMessage.audioMessage = M.AudioMessage?.fromObject
            ? M.AudioMessage.fromObject(rawInner.stickerMessage.audioMessage)
            : rawInner.stickerMessage.audioMessage;
        }
        msg.audioStickerMessage = M.FutureProofMessage?.fromObject
          ? M.FutureProofMessage.fromObject({ message: inner })
          : { message: inner };
        delete msg.stickerMessage;
      }
      return msg;
    };
  }

  M.__audioStickerPatchedV6 = true;
}

export function ensureAllProtosPatched(extraCtor = null) {
  if (proto?.Message) patchMessageProto(proto.Message);
  if (extraCtor) patchMessageProto(extraCtor);
}

// Patch proto saat modul dimuat: pesan audio-sticker yang MASUK juga harus
// ter-decode (audioMessage tidak dibuang), bukan hanya saat mengirim.
ensureAllProtosPatched();

// ── Stiker donor (v6): ambil audio dari stiker suara yang diterima ──
// Pesan stiker suara = audioStickerMessage (FutureProof) berisi stickerMessage
// dengan field audioMessage. Patch decode di atas memulihkan keduanya.
// Return objek AudioMessage, atau null kalau stiker biasa (tanpa audio).
export function getDonorAudioMessage(msg) {
  const m = msg?.message || msg;
  const inner = m?.audioStickerMessage?.message?.stickerMessage;
  return inner?.audioMessage || null;
}

// Download audio dari stiker donor. Return Buffer (ogg opus) atau null.
export async function downloadDonorAudio(msg) {
  const audio = getDonorAudioMessage(msg);
  if (!audio?.url || !audio?.mediaKey) return null;
  const stream = await downloadContentFromMessage(
    rewriteMediaUrl(audio),
    "audio",
    mediaHostOverride(audio) || undefined
  );
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const buf = Buffer.concat(chunks);
  return buf.length > 100 ? buf : null;
}

function generateWaveform(seedBuf, length = 64) {
  const wf = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    const b =
      seedBuf && seedBuf.length ? seedBuf[(i * 19 + 7) % seedBuf.length] : i * 11;
    wf[i] = 18 + (b % 76);
  }
  return wf;
}

function parseFfmpegDuration(stderrText) {
  const matches = [
    ...String(stderrText || "").matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g),
  ];
  if (!matches.length) return 0;
  const last = matches[matches.length - 1];
  const sec = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  return Number.isFinite(sec) ? sec : 0;
}

async function convertAudioToOggOpus(buffer) {
  const tmpId = randomBytes(6).toString("hex");
  const inPath = path.join(os.tmpdir(), `as_in_${tmpId}.bin`);
  const outPath = path.join(os.tmpdir(), `as_out_${tmpId}.ogg`);
  try {
    await fs.writeFile(inPath, buffer);
    const { stderr } = await execFileAsync("ffmpeg", [
      "-y",
      "-i", inPath,
      "-vn",
      "-map", "0:a:0",
      "-t", String(config.maxAudioDuration),
      "-af", "aresample=48000:async=1:first_pts=0",
      "-c:a", "libopus",
      "-b:a", "48k",
      "-vbr", "on",
      "-compression_level", "10",
      "-ac", "1",
      "-ar", "48000",
      "-application", "audio",
      "-avoid_negative_ts", "make_zero",
      "-f", "ogg",
      outPath,
    ]);
    const oggBuffer = await fs.readFile(outPath);
    const seconds = Math.max(
      1,
      Math.min(config.maxAudioDuration, Math.round(parseFfmpegDuration(stderr) || 3))
    );
    return { oggBuffer, seconds };
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

function isWebpAnimated(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return false;
  if (buf.toString("ascii", 12, 16) === "VP8X" && (buf[20] & 0x02) !== 0)
    return true;
  return buf.includes(Buffer.from("ANIM"));
}

// deteksi video (mp4/mov — magic bytes "ftyp")
function isVideoBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length > 12 && buf.toString("ascii", 4, 8) === "ftyp";
}

// Batas ukuran stiker (byte) — dari config, default 1 MB.
// Hanya kualitas visual & kelancaran (fps) yang diturunkan; durasi & audio tidak disentuh.
const MAX_STICKER_BYTES = config.maxStickerBytes ?? 1024 * 1024;

// Encode video → webp animasi 512x512 (transparan, loop) pada satu kualitas & fps.
// "-fps_mode passthrough" = "-vsync 0" versi lama; "-vsync" sudah dihapus di ffmpeg 8/9.
async function encodeVideoToWebp(inPath, outPath, quality, fps) {
  await execFileAsync("ffmpeg", [
    "-y",
    "-i", inPath,
    "-vf", `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1`,
    "-c:v", "libwebp",
    "-lossless", "0",
    "-compression_level", "6",
    "-q:v", String(quality),
    "-loop", "0",
    "-preset", "picture",
    "-an",
    "-fps_mode", "passthrough",
    outPath,
  ]);
  const out = await fs.readFile(outPath);
  if (out.length < 100) throw new Error("hasil kosong");
  return out;
}

// video → webp animasi 512x512; otomatis kecilkan sampai ≤ MAX_STICKER_BYTES.
// Tahap 1: fps 10, kualitas 50 → 10. Tahap 2: fps 8 → 6 → 5 → 4, kualitas 30 → 10.
// Menurunkan fps hanya membuat animasi lebih patah-patah; durasi & audio tidak berubah.
async function videoToAnimatedWebp(videoBuf) {
  const tmpId = randomBytes(6).toString("hex");
  const inPath = path.join(os.tmpdir(), `as_vid_${tmpId}.mp4`);
  const outPath = path.join(os.tmpdir(), `as_vid_${tmpId}.webp`);
  try {
    await fs.writeFile(inPath, videoBuf);
    let best = null;
    let bestFps = 10;
    const attempt = async (q, fps) => {
      const out = await encodeVideoToWebp(inPath, outPath, q, fps);
      if (!best || out.length < best.length) { best = out; bestFps = fps; }
      if (out.length <= MAX_STICKER_BYTES) return out;
      console.log(`[as] webp fps=${fps} q=${q} masih ${(out.length / 1024).toFixed(0)} KB — kecilkan lagi...`);
      return null;
    };
    for (const q of [50, 40, 30, 20, 10]) {
      const hit = await attempt(q, 10);
      if (hit) return hit;
    }
    for (const fps of [8, 6, 5, 4]) {
      for (const q of [30, 20, 10]) {
        const hit = await attempt(q, fps);
        if (hit) return hit;
      }
    }
    throw new Error(
      `stiker masih ${(best.length / 1024).toFixed(0)} KB (> ${(MAX_STICKER_BYTES / 1024 / 1024).toFixed(2)} MB) pada kualitas minimum (fps ${bestFps})`
    );
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

// video punya track audio?
export async function videoHasAudio(videoBuf) {
  const tmpId = randomBytes(6).toString("hex");
  const p = path.join(os.tmpdir(), `as_probe_${tmpId}.mp4`);
  try {
    await fs.writeFile(p, videoBuf);
    const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", p]);
    return /audio/.test(stdout);
  } catch {
    return false;
  } finally {
    await fs.unlink(p).catch(() => {});
  }
}

// ekstrak track audio dari video → buffer audio
export async function extractAudioFromVideo(videoBuf) {
  const tmpId = randomBytes(6).toString("hex");
  const inPath = path.join(os.tmpdir(), `as_ex_${tmpId}.mp4`);
  const outPath = path.join(os.tmpdir(), `as_ex_${tmpId}.m4a`);
  try {
    await fs.writeFile(inPath, videoBuf);
    await execFileAsync("ffmpeg", ["-y", "-i", inPath, "-vn", "-map", "0:a:0", "-t", String(config.maxAudioDuration), outPath]);
    return await fs.readFile(outPath);
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

// Host media WhatsApp — v5: stiker (dan sebagian media lain) membawa `url` di
// a.whatsapp.net, tapi host itu tidak bisa dijangkau dari sebagian jaringan /
// proxy, padahal `directPath` yang sama valid di mmg.whatsapp.net (host media
// default Baileys; terverifikasi: URL enc yang sama 000 di a.whatsapp.net,
// 200 di mmg.whatsapp.net). Baileys 7.0.0-rc14 memakai host dari `url` apa
// adanya; upstream master sudah menganggap a.whatsapp.net sebagai placeholder.
// Paksa ke mmg.whatsapp.net — hanya untuk host placeholder itu, host lain
// dibiarkan apa adanya.
export const MEDIA_HOST = "mmg.whatsapp.net";
const PLACEHOLDER_MEDIA_HOSTS = new Set(["a.whatsapp.net"]);

function mediaUrlHost(url) {
  if (typeof url !== "string") return null;
  try { return new URL(url).host; } catch { return null; }
}

// Opts untuk downloadContentFromMessage: { host } hanya bila url-nya placeholder.
// Bila directPath tidak ada, Baileys memakai `url` apa adanya — jadi url-nya
// juga ditulis ulang (lihat rewriteMediaUrl) agar jalur itu ikut benar.
function mediaHostOverride(mediaObj) {
  if (!mediaObj || !PLACEHOLDER_MEDIA_HOSTS.has(mediaUrlHost(mediaObj.url))) return null;
  return { host: MEDIA_HOST };
}

function rewriteMediaUrl(mediaObj) {
  if (!mediaObj || !PLACEHOLDER_MEDIA_HOSTS.has(mediaUrlHost(mediaObj.url))) return mediaObj;
  try {
    const u = new URL(mediaObj.url);
    u.host = MEDIA_HOST;
    return { ...mediaObj, url: u.toString() };
  } catch { return mediaObj; }
}

// Download media dari pesan WA (image/sticker/audio/video/document).
// Stiker suara (audioStickerMessage) diurai ke stickerMessage di dalamnya.
export async function downloadQuotedBuffer(sock, msg) {
  const rawMsg = msg.message || {};
  const audioStickerInner = rawMsg.audioStickerMessage?.message?.stickerMessage;
  const mediaObj =
    rawMsg.audioMessage ||
    audioStickerInner ||
    rawMsg.stickerMessage ||
    rawMsg.imageMessage ||
    rawMsg.documentMessage ||
    rawMsg.videoMessage;
  if (!mediaObj) return null;
  const dlType = rawMsg.audioMessage
    ? "audio"
    : audioStickerInner || rawMsg.stickerMessage
      ? "sticker"
      : rawMsg.imageMessage
        ? "image"
        : rawMsg.documentMessage
          ? "document"
          : "video";
  const stream = await downloadContentFromMessage(
    rewriteMediaUrl(mediaObj),
    dlType,
    mediaHostOverride(mediaObj) || undefined
  );
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Kirim audio sticker NATIVE
export async function sendNativeAudioSticker(sock, jid, msg, audioBuf, rawImg) {
  const react = (e) =>
    sock.sendMessage(jid, { react: { text: e, key: msg.key } }).catch(() => {});

  await react("⏳");
  try {
    // video → webp animasi via ffmpeg; gambar → webp 512x512 (stiker/webp asli hanya exif)
    const isWebp =
      rawImg.length > 12 && rawImg.toString("ascii", 0, 4) === "RIFF";
    let stickerBuf = rawImg;
    if (isVideoBuffer(rawImg)) {
      stickerBuf = await videoToAnimatedWebp(rawImg);
    } else if (!isWebp) {
      // Turunkan kualitas sampai ≤ MAX_STICKER_BYTES (gambar statis — durasi tidak relevan)
      let quality = 82;
      for (;;) {
        stickerBuf = await sharp(rawImg)
          .rotate()
          .resize(512, 512, {
            fit: "contain",
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          })
          .webp({ quality })
          .toBuffer();
        if (stickerBuf.length <= MAX_STICKER_BYTES || quality <= 10) break;
        quality = Math.max(10, quality - 15);
      }
    }
    stickerBuf = await addExif(stickerBuf);

    // audio → ogg opus 48kHz mono
    const conv = await convertAudioToOggOpus(audioBuf);
    const oggBuf = conv.oggBuffer;
    const duration = conv.seconds;

    const uploadOpts = {
      upload: sock.waUploadToServer,
      logger: sock.logger,
    };

    const [audioMedia, stickerMedia] = await Promise.all([
      prepareWAMessageMedia(
        { audio: oggBuf, mimetype: "audio/ogg; codecs=opus", ptt: true },
        uploadOpts
      ),
      prepareWAMessageMedia({ sticker: stickerBuf }, uploadOpts),
    ]);

    if (!stickerMedia?.stickerMessage) {
      throw new Error("Gagal menyiapkan media stiker");
    }

    ensureAllProtosPatched(stickerMedia.constructor);

    const animated = isWebpAnimated(stickerBuf);
    const innerStickerMsg = {
      ...stickerMedia.stickerMessage,
      isAnimated: animated,
      audioMessage: {
        ...audioMedia.audioMessage,
        mimetype: "audio/ogg; codecs=opus",
        seconds: duration,
        ptt: true,
        waveform: generateWaveform(oggBuf),
      },
    };

    await sock.relayMessage(
      jid,
      {
        audioStickerMessage: {
          message: {
            stickerMessage: innerStickerMsg,
          },
        },
        messageContextInfo: {
          messageSecret: randomBytes(32),
        },
      },
      {}
    );

    await react("✅");
  } catch (e) {
    await react("❌");
    throw e;
  }
}
