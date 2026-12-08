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
const webp = require('node-webpmux');

// wa-sound-sticker memanggil 'ffmpeg' dari PATH; arahkan ke ffmpeg-static.
process.env.PATH = require('path').dirname(require('ffmpeg-static')) + ':' + (process.env.PATH || '');

// Sisipkan metadata pack stiker (nama pack + publisher) seperti stiker WA pada umumnya.
async function tambahExifStiker(file) {
  const img = new webp.Image();
  await img.load(file);
  const json = JSON.stringify({
    'sticker-pack-id': 'bot-sticker-wa',
    'sticker-pack-name': 'Bot Sticker WA',
    'sticker-pack-publisher': 'Gamer Karbitan',
    'emojis': ['🔥']
  });
  const exifAttr = Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
  exifAttr.writeUIntLE(Buffer.byteLength(json), 14, 4);
  img.exif = Buffer.concat([exifAttr, Buffer.from(json)]);
  await img.save(file);
}

const AUTH_DIR = process.env.AUTH_DIR || 'auth';

// Socket aktif terbaru: setelah reconnect, start() membuat socket baru;
// handler lama yang masih berjalan harus mengirim lewat socket terbaru ini,
// bukan socket lama yang sudah tertutup ("Connection Closed").
let sockAktif = null;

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
  sockAktif = sock;

  sock.ev.on('creds.update', saveCreds);

  // Kalau belum terdaftar, minta pairing code SETELAH socket terhubung
  // (event qr muncul). Minta kode sebelum koneksi terbuka bikin
  // requestPairingCode gagal "Connection Closed".
  let pairingDiminta = false;
  async function mintaPairingCode() {
    if (pairingDiminta || state.creds.registered) return;
    pairingDiminta = true;
    const nomor = (process.env.PHONE_NUMBER || '').trim();
    if (!nomor) {
      console.log('ERROR: PHONE_NUMBER belum diisi di Render, Tuan! Isi di Environment, format kode negara + nomor tanpa + (mis. 81xxxxxxxxxx atau 62xxxxxxxxxxx).');
      return;
    }
    try {
      const code = await sock.requestPairingCode(nomor);
      console.log('=====================================');
      console.log('KODE PAIRING TUAN: ' + code);
      console.log('Buka WA > Perangkat Tertaut > Tautkan dengan nomor telepon > masukin kode itu');
      console.log('=====================================');
    } catch (e) {
      pairingDiminta = false;
      console.log('Gagal minta kode pairing:', e.message);
    }
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) mintaPairingCode();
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
    if (!m.message) return;

    const text = (m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || m.message.videoMessage?.caption || '').toLowerCase();
    const jid = m.key.remoteJid;
    const msgType = m.message.imageMessage ? 'image' : m.message.videoMessage ? 'video' : null;
    const isTod = /\btod\b/.test(text);
    const isStickerCmd = text.includes('/sticker') || text.includes('#sticker');

    // Pesan dari nomor sendiri (fromMe) hanya diproses untuk command tod/sticker
    // bermedia, supaya Tuan bisa memicu bot dari HP-nya sendiri tanpa loop.
    if (m.key.fromMe && !(msgType && (isTod || isStickerCmd))) return;

    if (!m.key.fromMe && text === 'ping') {
      await sock.sendMessage(jid, { text: 'Pong! Bot aktif ✅' });
      return;
    }

    if (msgType && (isTod || isStickerCmd)) {
      const stamp = Date.now();
      const input = `./temp_${stamp}.mp4`;
      const output = `./temp_${stamp}_out.webp`;
      console.log('Proses stiker:', msgType, '| tod:', isTod, '| cmd:', isStickerCmd, '| dari:', jid);
      try {
        const buffer = await Promise.race([
          downloadMediaMessage(m, 'buffer', {}),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout unduh media 45 detik')), 45000))
        ]);
        console.log('Media terunduh:', buffer.length, 'byte');
        fs.writeFileSync(input, buffer);
        if (msgType === 'video') {
          // Video dibalas stiker bersuara asli WhatsApp (animasi + audio asli video,
          // diketuk baru bunyi). Stiker bersuara = DUA lampiran terhubung dalam satu
          // pesan (WebP + Ogg/Opus, dihubungkan sound-sha256 di EXIF): file .webp
          // yang berjalan sendiri (diunduh/diteruskan sebagai file) pasti bisu —
          // suara hanya ikut bila stiker diteruskan/disimpan favorit di dalam WA.
          // Bila gagal (mis. video tanpa audio), fallback ke stiker animasi biasa
          // DAN beri tahu pengirimnya, supaya tidak dikira suaranya hilang.
          let terkirim = false;
          let gagalBersuara = false;
          try {
            const { sendSoundSticker } = await import('wa-sound-sticker');
            // Siapkan sumber stiker dengan CEPAT: stiker hanya memakai 6 detik
            // pertama, jadi potong dulu, ukur level audio potongan itu
            // (volumedetect audio saja), lalu loudnorm pada potongan itu.
            // loudnorm pada video penuh terlalu lambat di CPU free-tier
            // (proses ±50 detik membuat koneksi WA putus, 8 Des 2026 19:14 WIT).
            let sumberStiker = input;
            try {
              const potong = `./temp_${stamp}_potong.mp4`;
              await new Promise((res, rej) => {
                ffmpeg(input)
                  .outputOptions(['-t 6', '-c:v libx264', '-preset ultrafast', '-c:a aac', '-b:a 128k'])
                  .save(potong).on('end', res).on('error', rej);
              });
              const levelAsli = await new Promise((res) => {
                let err = '';
                ffmpeg(potong).outputOptions(['-vn', '-af volumedetect', '-f null']).output('-')
                  .on('stderr', (l) => { err += l + '\n'; })
                  .on('end', () => res(err)).on('error', () => res(err)).run();
              });
              const mean = (levelAsli.match(/mean_volume:\s*(-?[\d.]+) dB/) || [])[1];
              const max = (levelAsli.match(/max_volume:\s*(-?[\d.]+) dB/) || [])[1];
              console.log('Level audio video asli: mean', mean ?? '?', 'dB | max', max ?? '?', 'dB');
              // loudnorm perseptual pada potongan 6 detik saja: cepat, dan
              // mengangkat ucapan pelan walau puncak audio sudah keras
              // (kasus 19:13 WIT: mean -36.3 dB tapi max -1.7 dB).
              const inputNorm = `./temp_${stamp}_norm.mp4`;
              await new Promise((res, rej) => {
                ffmpeg(potong)
                  .outputOptions(['-c:v copy', '-af loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a aac', '-b:a 128k'])
                  .save(inputNorm).on('end', res).on('error', rej);
              });
              sumberStiker = inputNorm;
              console.log('Audio dinormalisasi (loudnorm -14 LUFS pada potongan 6 detik)');
            } catch (e) {
              console.log('Siapkan audio gagal, pakai video asli:', e.message);
            }
            const kirimBersuara = () => sendSoundSticker(sockAktif || sock, jid, {
              filePath: sumberStiker,
              useVideoAudio: true,
              durationSec: 6,
              maxDurationSec: 6,
              packName: 'Bot Sticker WA',
              publisher: 'Gamer Karbitan',
              emojis: ['🔥'],
              quoted: m
            });
            let hasil;
            try {
              hasil = await kirimBersuara();
            } catch (e1) {
              if (!/Connection Closed/i.test(e1.message)) throw e1;
              console.log('Koneksi putus saat kirim stiker bersuara, coba lagi sekali...');
              await new Promise((r) => setTimeout(r, 4000));
              hasil = await kirimBersuara();
            }
            terkirim = true;
            console.log('Stiker bersuara terkirim, ada audio:', hasil.hasAudio,
              '| webp:', hasil.webpBytes, 'byte | audio:', hasil.audioBytes,
              'byte | durasi:', hasil.audioSeconds, 'dtk | sha:',
              String(hasil.soundSha256 || '-').slice(0, 12));
            if (!hasil.hasAudio) {
              await (sockAktif || sock).sendMessage(jid, { text: 'Video ini tidak ada suaranya, Tuan — stiker dikirim tanpa suara. Kirim video yang ada suaranya untuk stiker bersuara 🔊' });
            }
          } catch (e) {
            gagalBersuara = true;
            console.log('Gagal stiker bersuara, fallback stiker animasi:', e.message);
          }
          if (!terkirim) {
          const outputAnim = `./temp_${stamp}_anim.webp`;
          const buatAnim = (fps, q) => new Promise((res, rej) => {
            ffmpeg(input)
              .outputOptions(['-t 6', `-vf scale=512:512:force_original_aspect_ratio=decrease,fps=${fps},pad=512:512:-1:-1:color=white@0.0`, '-vcodec libwebp', '-loop 0', `-q:v ${q}`, '-an', '-vsync 0'])
              .toFormat('webp').save(outputAnim).on('end', res).on('error', rej);
          });
          try {
            await buatAnim(15, 60);
            if (fs.statSync(outputAnim).size > 490 * 1024) await buatAnim(10, 40);
            await tambahExifStiker(outputAnim);
            await (sockAktif || sock).sendMessage(jid, { sticker: fs.readFileSync(outputAnim) }, { quoted: m });
            if (gagalBersuara) {
              await (sockAktif || sock).sendMessage(jid, { text: 'Stiker bersuaranya gagal dibuat, Tuan — yang terkirim stiker animasi biasa tanpa suara. Coba kirim videonya sekali lagi 🙏' });
            }
          } catch (e) {
            console.log('Gagal bikin stiker animasi:', e.message);
          } finally {
            try { fs.unlinkSync(outputAnim); } catch (_) {}
          }
          }
        } else {
          // Foto dibalas stiker.
          await new Promise((res, rej) => {
            ffmpeg(input)
              .outputOptions(['-vcodec libwebp', '-vf scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0', '-loop 0', '-t 6', '-an', '-vsync 0'])
              .toFormat('webp').save(output).on('end', res).on('error', rej);
          });
          await tambahExifStiker(output);
          await (sockAktif || sock).sendMessage(jid, { sticker: fs.readFileSync(output) }, { quoted: m });
        }
        if (isTod) {
          const ownerNumber = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');
          const senderJid = m.key.participant || m.key.remoteJid || '';
          const senderNumber = senderJid.split('@')[0].split(':')[0];
          const isOwner = m.key.fromMe || senderNumber === ownerNumber;
          await (sockAktif || sock).sendMessage(jid, { text: isOwner ? 'siap tuan' : 'nih tod' });
        }
      } catch (e) {
        console.log('Gagal bikin stiker:', e.message);
      } finally {
        for (const f of [input, output, `./temp_${stamp}_norm.mp4`, `./temp_${stamp}_potong.mp4`]) { try { fs.unlinkSync(f); } catch (_) {} }
      }
    }
  });
}

start();
