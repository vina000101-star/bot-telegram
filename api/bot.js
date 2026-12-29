import QRCode from 'qrcode';
const { BOT_TOKEN, SECRET, PERKASA_API_KEY, FIREBASE_SECRET } = process.env;
const DB = 'https://asentans-default-rtdb.asia-southeast1.firebasedatabase.app';
const rp = n => 'Rp' + Number(n || 0).toLocaleString('id-ID');
const esc = v => String(v ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const sell = p => Math.ceil(p * 110 / 100); // komisi 10%
const line = '━━━━━━━━━━━━━━━';
const btn = (text, callback_data) => ({ text, callback_data });
const home = [btn('🏠 Menu Utama', 'menu')];

async function tg(method, body) {
  const form = body instanceof FormData;
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', headers: form ? {} : { 'Content-Type': 'application/json' }, body: form ? body : JSON.stringify(body) });
  return r.json();
}
async function show(c, text, keys) {
  const msg = { chat_id: c.chat, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: keys } };
  if (c.mid && (await tg('editMessageText', { ...msg, message_id: c.mid })).ok) return;
  await tg('sendMessage', msg);
}
async function pf(path, body, key) {
  const headers = { Authorization: `Bearer ${PERKASA_API_KEY}`, 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) };
  const r = await fetch('https://perkasafastotp.biz.id/api/v1' + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.data === undefined) throw Object.assign(Error(j.error?.message || `Server pusat bermasalah (${r.status})`), { status: r.status });
  return j.data;
}
// Ubah data user secara atomik (ETag), aman dari klik ganda
async function tx(id, fn) {
  const url = `${DB}/botnokos/${id}.json?auth=${encodeURIComponent(FIREBASE_SECRET)}`;
  for (let i = 0; i < 5; i++) {
    const g = await fetch(url, { headers: { 'X-Firebase-ETag': 'true' } });
    if (!g.ok) throw Error('Database gagal, cek FIREBASE_SECRET');
    const u = (await g.json()) || {};
    fn(u);
    const p = await fetch(url, { method: 'PUT', headers: { 'if-match': g.headers.get('etag') }, body: JSON.stringify(u) });
    if (p.ok) return u;
  }
  throw Error('Sedang sibuk, coba lagi');
}
function mutasi(u, n, ket) {
  u.saldo = (u.saldo || 0) + n;
  u.mutasi = [...(u.mutasi || []), { n, ket }].slice(-10);
}
function finish(u, id, status) {
  const o = u.order;
  if (!o || o.id !== id) return;
  if (status !== 'selesai') mutasi(u, o.price, 'Refund ' + o.service);
  u.history = [...(u.history || []), { ...o, status }].slice(-10);
  delete u.order;
}
function pager(items, page, prefix, make) {
  const rows = [], part = items.slice(page * 8, page * 8 + 8);
  for (let i = 0; i < part.length; i += 2) rows.push(part.slice(i, i + 2).map(make));
  const nav = [];
  if (page > 0) nav.push(btn('⬅️ Sebelumnya', `${prefix}|${page - 1}`));
  if ((page + 1) * 8 < items.length) nav.push(btn('Berikutnya ➡️', `${prefix}|${page + 1}`));
  return [...rows, nav, home];
}

async function menu(c) {
  const u = await tx(c.chat, () => {});
  await show(c, `🌸✨ <b>VANNOKOS STORE</b> ✨🌸
<i>Nomor virtual OTP, otomatis 24 jam</i>

👋 Halo, <b>${esc(c.name)}</b>!

<blockquote>💰 Saldo   : <b>${rp(u.saldo)}</b>
📦 Pesanan : <b>${u.order ? '1 aktif' : 'tidak ada'}</b>
🆔 ID kamu : <code>${c.chat}</code></blockquote>
⚡ Proses otomatis tanpa admin
🔁 Saldo kembali jika pesanan batal
🔍 Ketik nama aplikasi untuk mencari

<i>Powered by PerkasaFastOTP Reseller API</i>`,
    [[btn('🛒 BELI NOKOS SEKARANG', 's|0')], [btn('💳 Isi Saldo', 'top'), btn('📦 Pesanan', 'ord')], [btn('🧾 Riwayat', 'his'), btn('❓ Bantuan', 'help')]]);
}
async function services(c, page, q = '') {
  const list = (await pf('/services')).filter(s => s.name.toLowerCase().includes(q));
  await show(c, list.length ? '🛒 <b>Pilih aplikasi</b>' : 'Aplikasi tidak ditemukan 🙏', pager(list, page, 's', s => btn('📱 ' + s.name, `c|${s.slug}|0`)));
}
async function countries(c, slug, page) {
  const list = await pf('/countries?service=' + encodeURIComponent(slug));
  await tx(c.chat, u => { u.sel = { service: slug }; });
  await show(c, `🌍 <b>Pilih negara</b> untuk ${esc(slug)}`, pager(list, page, 'c|' + slug, x => btn(`${x.name} (${x.stock})`, 'p|' + x.country_code)));
}
const getPrices = s => pf('/prices?' + new URLSearchParams({ service: s.service, country: s.country }));
async function prices(c, country) {
  const u = await tx(c.chat, u => { u.sel = { ...u.sel, country }; });
  const list = (await getPrices(u.sel)).slice(0, 10);
  await show(c, `💎 <b>Pilih server</b>\n${esc(u.sel.service)} · ${esc(country)}\n\nTekan harga untuk langsung membeli.`,
    [...list.map((p, i) => [btn(`Server ${i + 1} — ${rp(sell(p.price))}`, `b|${p.id}|${sell(p.price)}`)]), home]);
}
async function buy(c, offer, shown) {
  const { sel } = await tx(c.chat, () => {});
  const p = (await getPrices(sel)).find(x => x.id === offer);
  if (!p || sell(p.price) !== shown) throw Error('Harga berubah, pilih ulang');
  const tmp = 'tg-' + c.event, price = shown;
  await tx(c.chat, u => {
    if (u.order) throw Error('Selesaikan pesanan aktif dulu');
    if ((u.saldo || 0) < price) throw Error('Saldo tidak cukup, isi saldo dulu');
    mutasi(u, -price, 'Beli ' + sel.service);
    u.order = { id: tmp, ...sel, price, status: 'diproses' };
  });
  let d;
  try { d = await pf('/order/create', { ...sel, price: p.price, offer }, tmp); }
  catch (e) {
    if (e.status >= 400 && e.status < 500) { await tx(c.chat, u => finish(u, tmp, 'gagal')); throw e; }
    throw Error('Status pesanan belum pasti, saldo ditahan sementara');
  }
  await tx(c.chat, u => { u.order = { ...u.order, id: d.id, number: d.number || '', status: d.status }; });
  await order(c);
}
async function order(c) {
  let u = await tx(c.chat, () => {});
  let o = u.order;
  if (!o) return show(c, '📦 Belum ada pesanan aktif.', [[btn('🛒 Beli Nokos', 's|0')], home]);
  if (!o.id.startsWith('tg-')) {
    const d = await pf('/order/status?id=' + encodeURIComponent(o.id));
    u = await tx(c.chat, u => {
      if (u.order?.id !== d.id) return;
      Object.assign(u.order, { status: d.status, number: d.number || '', otp: d.otp_code || u.order.otp || '' });
      o = { ...u.order };
      if (d.status === 'completed' && u.order.otp) finish(u, d.id, 'selesai');
      else if (!u.order.otp && ['cancelled', 'expired', 'failed'].includes(d.status)) { finish(u, d.id, 'batal'); o.status = 'batal, saldo kembali'; }
    });
  }
  await show(c, `📦 <b>PESANAN</b>\n${line}\n📱 ${esc(o.service)} · ${esc(o.country)}\n📞 <code>${esc(o.number || 'menunggu nomor')}</code>\n🔑 OTP: <code>${esc(o.otp || '⏳ menunggu')}</code>\n📌 ${esc(o.status)}\n💵 ${rp(o.price)}`,
    [u.order ? [btn('🔄 Cek OTP', 'ord'), ...(o.otp ? [] : [btn('❌ Batalkan', 'cancel')])] : [btn('🛒 Beli Lagi', 's|0')], home]);
}
async function deposit(c, amount) {
  const u = await tx(c.chat, () => {});
  if (u.deposit) throw Error('Masih ada pembayaran aktif. Buka 💳 Isi Saldo');
  const d = await pf('/deposits', { amount }, 'dep-' + c.event);
  await tx(c.chat, u => { if (!u.deposit) u.deposit = { id: d.id, amount, total: d.total_payment || amount }; });
  const form = new FormData();
  form.append('chat_id', String(c.chat));
  form.append('parse_mode', 'HTML');
  form.append('caption', `💳 <b>BAYAR QRIS</b>\n${line}\nTotal bayar: <b>${rp(d.total_payment || amount)}</b>\nSaldo masuk: <b>${rp(amount)}</b>\n\nBayar tepat sesuai total, lalu tekan Cek Pembayaran.`);
  form.append('reply_markup', JSON.stringify({ inline_keyboard: [[btn('✅ Cek Pembayaran', 'cek')], [btn('✖️ Tutup (jangan bayar lagi)', 'close')]] }));
  form.append('photo', new Blob([await QRCode.toBuffer(d.qr_string, { width: 600 })], { type: 'image/png' }), 'qris.png');
  if (!(await tg('sendPhoto', form)).ok) throw Error('QR gagal dikirim');
}
async function checkDeposit(c, close) {
  const dep = (await tx(c.chat, () => {})).deposit;
  if (!dep) return menu({ ...c, mid: null });
  const d = await pf('/deposits/status?id=' + encodeURIComponent(dep.id));
  const paid = d.credited || ['paid', 'success', 'completed'].includes(d.status);
  if (!paid && !close && !['expired', 'failed', 'cancelled'].includes(d.status)) throw Error('Pembayaran belum masuk, coba lagi sebentar');
  await tx(c.chat, u => {
    if (u.deposit?.id !== dep.id) return;
    if (paid) mutasi(u, dep.amount, 'Top up QRIS');
    delete u.deposit;
  });
  await show({ ...c, mid: null }, paid ? `✅ Saldo ${rp(dep.amount)} berhasil masuk!` : 'Pembayaran ditutup.', [home]);
}

async function route(c, data) {
  const [a, x, y] = data.split('|');
  if (a === 'menu') return menu(c);
  if (a === 's') return services(c, +x);
  if (a === 'c') return countries(c, x, +y);
  if (a === 'p') return prices(c, x);
  if (a === 'b') return buy(c, x, +y);
  if (a === 'ord') return order(c);
  if (a === 'cancel') {
    const o = (await tx(c.chat, () => {})).order;
    if (o && !o.id.startsWith('tg-')) await pf('/order/cancel', { id: o.id });
    return order(c);
  }
  if (a === 'top') {
    const u = await tx(c.chat, () => {});
    if (u.deposit) return show(c, `Ada pembayaran ${rp(u.deposit.total)} yang belum selesai.`, [[btn('✅ Cek', 'cek'), btn('✖️ Tutup', 'close')], home]);
    return show(c, '💳 <b>Pilih nominal isi saldo</b>', [[btn('Rp10.000', 'd|10000'), btn('Rp20.000', 'd|20000')], [btn('Rp50.000', 'd|50000'), btn('Rp100.000', 'd|100000')], home]);
  }
  if (a === 'd' && [10000, 20000, 50000, 100000].includes(+x)) return deposit(c, +x);
  if (a === 'cek') return checkDeposit(c, false);
  if (a === 'close') return checkDeposit(c, true);
  if (a === 'his') {
    const u = await tx(c.chat, () => {});
    const h = (u.history || []).map(o => `• ${esc(o.service)} ${esc(o.number)} — ${o.status}`).join('\n') || 'Belum ada';
    const m = (u.mutasi || []).map(x => `${x.n > 0 ? '🟢 +' : '🔴 '}${rp(x.n)} ${esc(x.ket)}`).join('\n') || 'Belum ada';
    return show(c, `🧾 <b>Riwayat</b>\n${h}\n\n💰 <b>Mutasi</b>\n${m}`, [home]);
  }
  return show(c, '❓ <b>Cara pakai</b>\n1. Isi saldo via QRIS\n2. Pilih aplikasi, negara, server\n3. Tekan Cek OTP\n4. OTP tidak masuk? Batalkan, saldo kembali setelah dikonfirmasi.', [home]);
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    if (!SECRET || req.query.setup !== SECRET) return res.status(200).send('Bot aktif');
    const cek = async fn => { try { await fn(); return '✅ OK'; } catch (e) { return '❌ ' + e.message; } };
    const hook = await tg('setWebhook', { url: `https://${req.headers.host}/api/bot`, secret_token: SECRET, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
    await tg('setMyCommands', { commands: [{ command: 'start', description: '🏠 Menu utama' }] });
    const me = await tg('getMe', {});
    return res.status(200).json({
      telegram: hook.ok ? '✅ OK @' + me.result?.username : '❌ ' + hook.description,
      firebase: await cek(() => tx('_cek', () => {})),
      perkasa: await cek(() => pf('/balance'))
    });
  }
  if (!SECRET || req.headers['x-telegram-bot-api-secret-token'] !== SECRET) return res.status(401).end();
  const { message: m, callback_query: q, update_id } = req.body || {};
  const msg = q?.message || m;
  if (msg?.chat.type !== 'private') return res.status(200).end();
  const c = { chat: msg.chat.id, mid: q ? msg.message_id : null, name: (q?.from || m.from).first_name, event: update_id };
  try {
    if (q) { await tg('answerCallbackQuery', { callback_query_id: q.id }); await route(c, q.data); }
    else if (m.text && !m.text.startsWith('/')) await services(c, 0, m.text.toLowerCase());
    else await menu(c);
  } catch (e) {
    await tg('sendMessage', { chat_id: c.chat, text: '⚠️ ' + e.message, reply_markup: { inline_keyboard: [home] } });
  }
  res.status(200).end();
}
