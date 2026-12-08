# 🎨 Bot Audiosticker — XCPT

Bot WhatsApp untuk bikin **Audio Sticker** (stiker bersuara dengan ikon speaker 🔊) langsung dari media yang dikirim di chat.

## Fitur
- **Audio Sticker Native** — stiker asli WA bersuara, waveform + ikon speaker, tanpa API eksternal
- Media yang didukung: gambar, GIF, stiker, **video (otomatis jadi animasi!)** + audio mp3/ogg/m4a/voice note
- Stiker yang **sudah ada** bisa diberi suara: reply stiker dengan `!as` setelah audio disimpan
- Metadata pack & author: **XCPT** (ubah di `config.js`)
- Auto-reconnect, retry kirim 3x, perintah tanpa prefix juga dikenali

## Struktur
```
├── bot.js                        # Menu utama: koneksi WA, pairing, routing pesan
├── config.js                     # ⚙️ SEMUA konfigurasi (pack/author, prefix)
├── features/
│   └── audiosticker-native.js    # Fitur: audio sticker native (ogg opus + exif + proto patch)
└── lib/
    └── net-fix.js                # Fix jaringan: paksa IPv4 (anti happy-eyeballs timeout)
```

## Cara Pakai
1. `!as` + kirim/reply audio (mp3/ogg/m4a/VN) → 🎵 audio disimpan
2. Kirim/reply gambar, GIF, stiker → 🔊 audio sticker langsung terkirim
3. Urutan boleh dibalik; tanpa `!as` juga bisa (media langsung dikenali)
4. `!menu` — bantuan

## Menjalankan
```bash
npm install
node bot.js 628xxxxxxxxxx   # akan muncul PAIRING CODE, masukkan di WA → Perangkat Tertaut
node bot.js 628xxxxxxxxxx qr  # alternatif: tampilkan QR di terminal, scan di WA → Perangkat Tertaut
```

## Konfigurasi
Semua pengaturan ada di **`config.js`** — kode pairing, nama pack/author, durasi audio maksimal, prefix perintah.

## Catatan
- Audio dikonversi otomatis ke OGG Opus 48kHz mono (butuh `ffmpeg`)
- Sesi audio tersimpan di memori; hilang jika bot restart
- `auth/` berisi kredensial sesi — jangan dibagikan & jangan di-commit

## Perubahan di fork ini (oleh Azizyl)

- **Stiker otomatis ≤ 1 MB** (`config.js` → `maxStickerBytes`, default `1024 * 1024`):
  video/gambar otomatis diturunkan kualitasnya (video: q 50 → 10; gambar: q 82 → 10)
  sampai ukurannya di bawah batas; kalau masih kebesaran, fps video diturunkan
  (10 → 8 → 6 → 5 → 4) — animasi jadi lebih patah-patah, tapi durasi & audio
  tidak diubah sama sekali. Kalau pada fps 4 masih di atas batas, bot membalas
  error yang jelas.
- **ffmpeg 8/9**: `-vsync 0` diganti `-fps_mode passthrough` (opsi lama sudah dihapus ffmpeg).
- **Abaikan pesan channel & status** (`bot.js`): pesan `@newsletter` / `status@broadcast`
  dilewati — medianya tidak bisa didekripsi bot (`bad decrypt`).
- **Hanya pengguna tertentu** (`config.js` → `allowedSenders`, `features/bot-policy.js`):
  isi daftar nomor/LID yang boleh memakai bot; kosong = semua orang boleh.
  Yang tidak ada di daftar mendapat balasan penolakan dan tidak dilayani.
  Kelola lewat perintah (dari folder bot, lalu restart bot):
  `node add-user.js 628xxx` (tambah), `node add-user.js --list` (lihat),
  `node add-user.js --remove 628xxx` (hapus). Nomor `08xxx` otomatis jadi `628xxx`.
  Atau dari chat WA (tanpa restart): owner membalas pesan seseorang dengan
  *!add*, atau mengirim *!add 628xxx* / *!add <LID>* — orang itu
  langsung masuk whitelist (tersimpan juga ke `config.js`). Bentuk lama
  *add user* tetap jalan. *list user*
  menampilkan daftar whitelist. Hanya owner (entri pertama `allowedSenders`)
  yang bisa memakai perintah ini.
- **Pilihan audio video** (`bot.js`, `features/bot-policy.js`): kalau video beraudio
  dikirim, bot bertanya dulu — balas *1* untuk audio dari video, *2* untuk audio
  lain (pakai audio yang sudah disimpan, atau kirim audio baru). Pilihan kedaluwarsa
  setelah `videoDecisionTimeoutMs` (default 5 menit).
- **Stiker polos langsung jadi** (`bot.js`, v4): setelah audio disimpan lewat `!as`,
  kirim stiker/gambar/GIF/video langsung (tanpa teks) langsung digabung jadi audio
  sticker — sebelumnya bot malah minta audio lagi. Audio yang disimpan terpakai
  sekali lalu dihapus; video beraudio tetap ditanya dulu (balas *1*/*2*).
- **Unduhan media lewat mmg.whatsapp.net** (`features/audiosticker-native.js`,
  `bot.js`, v5): stiker membawa `url` di `a.whatsapp.net` yang tidak bisa
  dijangkau sebagian proxy — unduhan dipaksa ke `mmg.whatsapp.net` (host media
  default Baileys; `directPath` yang sama terverifikasi bisa diunduh dari sana).
  Hanya host `a.whatsapp.net` yang ditulis ulang; host lain dibiarkan apa adanya.
- **Suntik audio ke stiker** (`bot.js`, `features/bot-policy.js`,
  `features/audiosticker-native.js`, v6): kirim stiker polos tanpa audio
  tersimpan → bot bertanya: balas *1* untuk kirim audio (mp3/ogg/m4a/VN),
  *2* untuk ambil audio dari stiker suara lain (donor). Donor harus stiker
  suara — stiker biasa ditolak dengan sopan dan pengguna bisa kirim donor
  lain; ketik *batal* untuk berhenti. Timeout 5 menit, sama seperti pilihan
  video. Berlaku juga lewat `!as` + stiker. Opsi 2 butuh patch decode proto:
  skema Baileys membuang field `audioStickerMessage`/`audioMessage` saat
  decode, jadi patch memulihkannya dari bytes mentah (terbukti lewat
  round-trip encode→decode).
- **Mode QR** (`bot.js`, v6.1): `node bot.js 628xxx qr` menampilkan QR di
  console (paket `qrcode-terminal`) untuk pairing lewat scan — alternatif
  kalau pairing code gagal/expired. QR refresh tiap ~1 menit; tanpa argumen
  `qr`, bot memakai pairing code seperti biasa. (Catatan: opsi
  `printQRInTerminal` Baileys 7 sudah deprecated dan tidak menampilkan QR,
  jadi QR di-render manual dari event `connection.update`.)
- **Lockfile pakai registry npm resmi** (`package-lock.json`, v6.1): semua URL
  paket diarahkan ke `https://registry.npmjs.org/` (sebelumnya mirror Tencent
  `http://mirrors.tencent.com/npm/` — sebagian npm/server menolak fetch
  "remote" dari sana sehingga `npm install` gagal). Versi & integrity hash
  tidak berubah.
