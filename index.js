const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');

const NOMOR = '817090613860'; // <-- GANTI NOMOR TUAN DISINI, tanpa + , contoh: 6281234567890

async function start() {
    const { state, saveCreds } = await useMultiFileAuthState('auth');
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
    if (!sock.authState.creds.registered) {
        console.log('Belum terdaftar, lagi nyoba minta kode pairing...');
        // Kasih jeda 3 detik biar koneksi stabil dulu
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(NOMOR);
                console.log('=====================================');
                console.log('KODE PAIRING TUAN: ' + code);
                console.log('=====================================');
            } catch (err) {
                console.log('Gagal minta kode:', err.message);
                console.log('Coba restart manual di Render');
            }
        }, 3000);
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const reason = lastDisconnect?.error?.output?.statusCode;
            console.log('Koneksi ketutup, reason:', reason, lastDisconnect?.error?.message);
            // Kalau bukan logout, coba reconnect
            if (reason !== DisconnectReason.loggedOut) {
                console.log('Mencoba reconnect...');
                start();
            } else {
                console.log('Logged out, hapus folder auth di Render / GitHub');
            }
        } else if (connection === 'open') {
            console.log('✅ BERHASIL CONNECT! BOT ONLINE!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message || msg.key.fromMe) return;
        const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
        const from = msg.key.remoteJid;
        console.log('Pesan masuk:', text);
        if (text.toLowerCase() === 'ping') {
            await sock.sendMessage(from, { text: 'Pong! Bot aktif ✅' });
        }
    });
}

start();
