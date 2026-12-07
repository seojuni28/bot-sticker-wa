const http = require('http');
http.createServer((req, res) => { res.writeHead(200); res.end('Bot Online, Tuan!'); }).listen(process.env.PORT || 10000);
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const ffmpeg = require('fluent-ffmpeg');

async function start() {
    const { state, saveCreds } = await useMultiFileAuthState('auth');
    const { version } = await require('@whiskeysockets/baileys').fetchLatestBaileysVersion();
    console.log('Pake WA versi:', version);
    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        syncFullHistory: false,
        markOnlineOnConnect: false
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ['Bot Sticker', 'Chrome', '1.0']
    });

    if (!sock.authState.creds.registered) {
        const nomor = (process.env.PHONE_NUMBER || '').trim();
        if (!nomor) {
            console.log('ERROR: PHONE_NUMBER belum diisi di Render, Tuan!');
            return;
        }        // Coba minta kode pairing sampai 5x, kasih jeda biar WA nyambung dulu
        for (let i = 1; i <= 5; i++) {
            try {
                console.log(`Lagi nyoba minta kode pairing, percobaan ke-${i}, Tuan... tunggu 5 detik`);
                await new Promise(r => setTimeout(r, 5000));
                const code = await sock.requestPairingCode(nomor);
                console.log('KODE PAIRING TUAN: ' + code);
                console.log('Buka WA > Perangkat Tertaut > Tautkan dengan nomor telepon > masukin kode itu');
                break;
            } catch (e) {
                console.log(`Percobaan ke-${i} gagal, Tuan. Error: ${e.message}`);
                if (i === 5) console.log('Udah 5x gagal, Tuan. Coba deploy ulang sekali lagi.');
            }
        }
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
        if (connection === 'open') console.log('BOT UDAH ONLINE, TUAN!');
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) start();
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const m = messages[0];
        if (!m.message || m.key.fromMe) return;
        const text = (m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || m.message.videoMessage?.caption || '').toLowerCase();
        const jid = m.key.remoteJid;

        if (text.includes('/sticker') || text.includes('#sticker')) {
            const msgType = m.message.imageMessage ? 'image' : m.message.videoMessage ? 'video' : null;
            if (!msgType) return;
            try {
                const buffer = await downloadMediaMessage(m, 'buffer', {});
                const input = `./temp_${Date.now()}.mp4`;
                const output = `./temp_${Date.now()}.webp`;
                fs.writeFileSync(input, buffer);

                await new Promise((res, rej) => {
                    ffmpeg(input)
                        .outputOptions(['-vcodec libwebp', '-vf scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0', '-loop 0', '-t 6', '-an', '-vsync 0'])
                        .toFormat('webp').save(output).on('end', res).on('error', rej);
                });

                await sock.sendMessage(jid, { sticker: fs.readFileSync(output) }, { quoted: m });
                fs.unlinkSync(input); fs.unlinkSync(output);
            } catch (e) { console.log(e); }
        }
    });
}
start();
