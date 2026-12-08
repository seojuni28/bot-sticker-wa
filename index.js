// Bot Sticker WA — versi perbaikan untuk Render
// Perbaikan: dependencies terpasang benar, HTTP listener untuk Render,
// handler stiker dikembalikan, ffmpeg bawaan (ffmpeg-static),
// nomor HP & folder auth lewat environment variable.

const http = require('http');
const https = require('https');
http.createServer((req, res) => { res.writeHead(200); res.end('Bot Online, Tuan!'); }).listen(process.env.PORT || 10000);
// Keep-alive: Render free tier menidurkan service setelah ~15 menit tanpa traffic,
// yang memutus koneksi WhatsApp Baileys. Ping diri sendiri tiap 10 menit
// memakai RENDER_EXTERNAL_URL (disediakan Render) agar bot tetap terjaga.
const SELF_URL = process.env.RENDER_EXTERNAL_URL;
if (SELF_URL) {
  setInterval(() => {
    https.get(SELF_URL, (r) => { r.resume(); }).on('error', () => {});
  }, 10 * 60 * 1000);
  console.log('Keep-alive aktif:', SELF_URL);
}

const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const ffmpeg = require('fluent-ffmpeg');
ffmpeg.setFfmpegPath(require('ffmpeg-static'));

const AUTH_DIR = process.env.AUTH_DIR || 'auth';

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  console.log('Pake WA versi:', version);

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    auth: state,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    syncFullHistory: false,
    markOnlineOnConnect: false
  });

  sock.ev.on('creds.update', saveCreds);

  // Kalau belum terdaftar, minta pairing code
  if (!state.creds.registered) {
    const nomor = (process.env.PHONE_NUMBER || '').trim();
    if (!nomor) {
      console.log('ERROR: PHONE_NUMBER belum diisi di Render, Tuan! Isi di Environment, format 62xxxxxxxxxxx tanpa +.');
    } else {
      console.log('Belum terdaftar, lagi nyoba minta kode pairing...');
      for (let i = 1; i <= 5; i++) {
        try {
          console.log(`Percobaan ke-${i}, tunggu 5 detik...`);
          await new Promise(r => setTimeout(r, 5000));
          const code = await sock.requestPairingCode(nomor);
          console.log('=====================================');
          console.log('KODE PAIRING TUAN: ' + code);
          console.log('Buka WA > Perangkat Tertaut > Tautkan dengan nomor telepon > masukin kode itu');
          console.log('=====================================');
          break;
        } catch (e) {
          console.log(`Percobaan ke-${i} gagal. Error: ${e.message}`);
          if (i === 5) console.log('Udah 5x gagal, Tuan. Coba deploy ulang sekali lagi.');
        }
      }
    }
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'close') {
      const reason = lastDisconnect?.error?.output?.statusCode;
      console.log('Koneksi ketutup, reason:', reason, lastDisconnect?.error?.message);
      if (reason !== DisconnectReason.loggedOut) {
        console.log('Mencoba reconnect...');
        start();
      } else {
        console.log('Logged out. Hapus isi folder auth (AUTH_DIR) lalu deploy ulang untuk pairing lagi.');
      }
    } else if (connection === 'open') {
      console.log('✅ BERHASIL CONNECT! BOT ONLINE!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const m = messages[0];
    if (!m.message || m.key.fromMe) return;

    const text = (m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || m.message.videoMessage?.caption || '').toLowerCase();
    const jid = m.key.remoteJid;

    if (text === 'ping') {
      await sock.sendMessage(jid, { text: 'Pong! Bot aktif ✅' });
      return;
    }

    if (text.includes('/sticker') || text.includes('#sticker')) {
      const msgType = m.message.imageMessage ? 'image' : m.message.videoMessage ? 'video' : null;
      if (!msgType) return;
      const stamp = Date.now();
      const input = `./temp_${stamp}.mp4`;
      const output = `./temp_${stamp}.webp`;
      try {
        const buffer = await downloadMediaMessage(m, 'buffer', {});
        fs.writeFileSync(input, buffer);
        await new Promise((res, rej) => {
          ffmpeg(input)
            .outputOptions(['-vcodec libwebp', '-vf scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0', '-loop 0', '-t 6', '-an', '-vsync 0'])
            .toFormat('webp').save(output).on('end', res).on('error', rej);
        });
        await sock.sendMessage(jid, { sticker: fs.readFileSync(output) }, { quoted: m });
      } catch (e) {
        console.log('Gagal bikin stiker:', e.message);
      } finally {
        for (const f of [input, output]) { try { fs.unlinkSync(f); } catch (_) {} }
      }
    }
  });
}

start();
