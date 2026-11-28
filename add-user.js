// ═══════════════════════════════════════════
//  KELOLA DAFTAR PENGGUNA BOT (allowlist)
//  Jalankan dari folder bot:
//
//    node add-user.js 6282142425110        → tambahkan nomor ke allowedSenders
//    node add-user.js --list               → lihat daftar saat ini
//    node add-user.js --remove 6282142425110 → hapus nomor dari daftar
//
//  Nomor boleh ditulis 628xxx atau 08xxx (otomatis jadi 628xxx).
//  LID (angka @lid) juga bisa: node add-user.js 96327895621653
//  Setelah mengubah daftar, RESTART bot supaya perubahan jalan.
// ═══════════════════════════════════════════
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const CONFIG_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "config.js");

function usage() {
  console.log("Cara pakai:");
  console.log("  node add-user.js 6282142425110            tambah nomor");
  console.log("  node add-user.js --list                   lihat daftar");
  console.log("  node add-user.js --remove 6282142425110  hapus nomor");
  console.log("\nSetelah mengubah daftar, restart bot: node bot.js <nomormu>");
}

function normalize(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("08")) d = "62" + d.slice(1); // 08xxx → 628xxx
  return d;
}

function readConfig() {
  return fs.readFileSync(CONFIG_PATH, "utf8");
}

// Ambil isi array allowedSenders dari teks config.js
function getList(src) {
  const m = src.match(/allowedSenders\s*:\s*\[([\s\S]*?)\]/);
  if (!m) throw new Error("allowedSenders tidak ditemukan di config.js");
  return [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
}

// Tulis ulang array allowedSenders (satu baris, sisanya tidak diubah)
function setList(src, list) {
  const body = list.map((n) => `"${n}"`).join(", ");
  const out = src.replace(
    /allowedSenders\s*:\s*\[[\s\S]*?\]/,
    `allowedSenders: [${body}]`
  );
  if (out === src) throw new Error("gagal menulis allowedSenders");
  return out;
}

function save(src) {
  fs.writeFileSync(CONFIG_PATH, src);
  execFileSync(process.execPath, ["--check", CONFIG_PATH], { stdio: "ignore" });
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h") {
    usage();
    return;
  }

  if (cmd === "--list") {
    const list = getList(readConfig());
    console.log(list.length ? "Pengguna yang diizinkan:" : "Daftar kosong (semua orang boleh).");
    for (const n of list) console.log(" - " + n);
    return;
  }

  if (cmd === "--remove") {
    const num = normalize(rest[0]);
    if (!/^\d{10,20}$/.test(num)) {
      console.error("Nomor tidak valid:", rest[0] || "(kosong)");
      process.exitCode = 1;
      return;
    }
    const src = readConfig();
    const list = getList(src);
    if (!list.some((n) => normalize(n) === num)) {
      console.log(num + " tidak ada di daftar.");
      return;
    }
    save(setList(src, list.filter((n) => normalize(n) !== num)));
    console.log("Dihapus: " + num);
    console.log("Jangan lupa restart bot.");
    return;
  }

  // default: tambah nomor
  const num = normalize(cmd);
  if (!/^\d{10,20}$/.test(num)) {
    console.error("Nomor tidak valid:", cmd);
    usage();
    process.exitCode = 1;
    return;
  }
  const src = readConfig();
  const list = getList(src);
  if (list.some((n) => normalize(n) === num)) {
    console.log(num + " sudah ada di daftar.");
    return;
  }
  save(setList(src, [...list, num]));
  console.log("Ditambahkan: " + num);
  console.log("Daftar sekarang: " + [...list, num].join(", "));
  console.log("Jangan lupa restart bot.");
}

main();
