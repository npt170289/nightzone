// A2U Batch — NightZone (Testnet app, pay THẬT trên blockchain)
// ============================================================================
// LUỒNG CHUẨN theo Pi SDK Integration Guide (giống Lumia 909 đã chạy 5/5
// on-chain 2026-12-03 và Lumina 909 api/a2u.js):
//   1. POST /v2/payments -> { identifier, recipient }
//   2. Load ví app (mỗi lần, lấy sequence mới) + base fee + timebounds
//   3. Build Stellar tx: Payment native 1 Pi -> recipient, memo = payment identifier
//   4. Ký bằng PI_WALLET_SEED, submit lên Horizon Testnet
//   5. POST /v2/payments/{id}/complete { txid }
//   -> KHÔNG dùng /approve (A2U không cần), KHÔNG dùng txid giả.
//   -> 1 UID / 1 lần gọi (sequence ví app + Vercel Hobby timeout 10s);
//      trang a2u.html gọi lần lượt 5 UID. Không có uid trong body -> pay cả 5.
// ----------------------------------------------------------------------------
// A2U LÀ TEST: pay Test-Pi TỪ VÍ APP TEST (ví test trong mục App Wallets
// của Portal, app NightZone Testnet) nên Horizon + passphrase vẫn là Pi Testnet.
// KHÓA ADMIN: chỉ admin mới được pay. Verify accessToken qua Pi /v2/me,
// UID phải == ADMIN_UID. Không có token -> 401; token không hợp lệ -> 401;
// UID không phải admin -> 403. Khóa admin đặt TRƯỚC khi kiểm tra PI_API_KEY
// (giữ nguyên khóa đã live từ 2026-11-25).
// PI_API_KEY / PI_WALLET_SEED / ADMIN_UID lấy từ Environment Variables
// trên Vercel — KHÔNG hardcode key/seed trong file này.
// PHÍ: Pi Testnet đòi phí 0,01 Pi (100.000 stroops) — KHÔNG phải BASE_FEE 100
// (bài học 2026-12-04: tx phí 100 stroops rớt tx_insufficient_fee trên
// Stellar Lab). Code lấy phí từ mạng (fetchBaseFee) và ÉP TỐI THIỂU 100000.
// ============================================================================
// LỊCH SỬ: bản cũ của file này (Meta AI viết) chỉ gọi Pi API tạo payment
// rồi báo success, KHÔNG có code Stellar nên không thể chuyển Test-Pi
// on-chain — mọi "success" nó báo đều là giả. Bản cũ còn dùng txid giả
// 'nightzone_retry_complete' ở bước complete. Bản này thay toàn bộ phần
// pay bằng luồng thật; giữ nguyên khóa admin + danh sách 5 UID + tên
// endpoint api/pay5uid.js (không đổi đường dẫn).

import StellarSdk from '@stellar/stellar-sdk';

// Danh sách 5 UID app NightZone Testnet (lấy qua uid.html 2026-11-25).
// Username chỉ là nhãn hiển thị — Pi API chỉ cần UID đúng.
// UID đầu tiên (thuongsheva) cũng là ADMIN_UID.
// LƯU Ý: cả 5 người phải đăng nhập 1 lần ở trang a2u.html / cap-quyen-vi.html
// (cấp quyền wallet_address) thì Pi API mới cho phép tạo payment tới ví
// của họ (thiếu quyền này sẽ lỗi missing_scope).
const TARGET_UIDS = [
  { username: "thuongsheva", uid: "b38efa68-4778-4f60-b62e-f76793d64668" },
  { username: "user-b4acb64e", uid: "b4acb64e-92a4-4807-9e21-eb089cb5f89a" },
  { username: "user-6b1f43f1", uid: "6b1f43f1-3220-4a92-b1cd-aac769edeca6" },
  { username: "user-5f1fe442", uid: "5f1fe442-51e8-4542-87a5-5991d41992f6" },
  { username: "user-af95ea0c", uid: "af95ea0c-147a-4c95-8454-f35a285785bf" }
];

const PI_API_BASE = 'https://api.minepi.com'; // Platform API — CHUNG cho Testnet + Mainnet
const HORIZON_URL = 'https://api.testnet.minepi.com'; // Stellar Testnet (Horizon) — A2U là Test-Pi
const NETWORK_PASSPHRASE = 'Pi Testnet';
// Địa chỉ ví app test (xem trong Portal > App Wallets, app NightZone Testnet).
// Đặt PI_APP_WALLET trong Vercel env khi đã biết địa chỉ —
// nếu chưa đặt thì bỏ qua bước đối chiếu này.
const EXPECTED_WALLET = process.env.PI_APP_WALLET || null;
const AMOUNT = '1'; // 1 Test-Pi / user, CỐ ĐỊNH (không lấy từ body để tránh rút sạch ví)
// Phí tối thiểu Pi Testnet = 0,01 Pi = 100.000 stroops (bài học 2026-12-04).
const MIN_FEE_STROOPS = 100000;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ success: false, error: "Method Not Allowed" });
  }

  // --- KHOA ADMIN (2026-11-25, giữ nguyên bản đã live) ---
  // Chi admin moi duoc pay A2U. Verify accessToken qua Pi /v2/me, UID phai == ADMIN_UID.
  // Khong co token -> 401; token khong hop le -> 401; UID khong phai admin -> 403.
  // Admin UID: thuongsheva trong app NightZone (lay qua uid.html 2026-11-25; trung UID dau tien trong TARGET_UIDS).
  const ADMIN_UID = process.env.ADMIN_UID || 'b38efa68-4778-4f60-b62e-f76793d64668';
  const _accessToken = (req.body || {}).accessToken;
  if (!_accessToken) {
    return res.status(401).json({ success: false, error: 'Thieu accessToken — dang nhap Pi truoc khi pay.' });
  }
  try {
    const _meRes = await fetch('https://api.minepi.com/v2/me', { headers: { Authorization: `Bearer ${_accessToken}` } });
    const _meData = await _meRes.json().catch(() => ({}));
    if (!_meRes.ok || !_meData.uid) {
      return res.status(401).json({ success: false, error: 'accessToken khong hop le.' });
    }
    if (_meData.uid !== ADMIN_UID) {
      return res.status(403).json({ success: false, error: '403 Forbidden — Chi chinh chu (admin) moi duoc pay A2U.' });
    }
  } catch (e) {
    return res.status(401).json({ success: false, error: 'accessToken khong hop le.' });
  }

  try {
    const apiKey = process.env.PI_API_KEY;
    const seed = process.env.PI_WALLET_SEED;
    if (!apiKey) throw new Error('Thieu PI_API_KEY trong Environment Variables tren Vercel!');
    if (!seed) throw new Error('Thieu PI_WALLET_SEED trong Environment Variables tren Vercel!');

    const keypair = StellarSdk.Keypair.fromSecret(seed);
    const appWallet = keypair.publicKey();
    if (EXPECTED_WALLET && appWallet !== EXPECTED_WALLET) {
      throw new Error(`PI_WALLET_SEED khong khop vi app Test (${EXPECTED_WALLET}). Dung lai de tranh pay nham vi!`);
    }

    const server = new StellarSdk.Horizon.Server(HORIZON_URL);

    // Chon danh sach pay: body.uid hop le -> 1 user; khong co uid -> ca 5
    // (tuong thich voi ban cu: ban cu nhan body.uids (mang) hoac body.uid;
    // ban nay chi nhan body.uid — trang a2u.html goi tung UID mot.)
    const body = parseBody(req.body);
    let targets = TARGET_UIDS;
    if (body.uid) {
      const one = TARGET_UIDS.find(u => u.uid === body.uid);
      if (!one) {
        return res.status(400).json({ success: false, error: 'UID khong nam trong danh sach 5 UID A2U.' });
      }
      targets = [one];
    }

    // Kiem tra so du vi app truoc khi pay (can tong + phi du phong 0,01 Pi / tx)
    const appAccount = await server.loadAccount(appWallet);
    const nativeBal = appAccount.balances.find(b => b.asset_type === 'native');
    const balance = parseFloat(nativeBal ? nativeBal.balance : '0');
    const need = targets.length * (parseFloat(AMOUNT) + 0.01);
    if (balance < need) {
      return res.status(402).json({
        success: false,
        error: `Vi app chi con ${balance} Test-Pi, can toi thieu ${need} Test-Pi de pay ${targets.length} UID. Nap Test-Pi vao ${appWallet} roi chay lai.`,
        balance
      });
    }

    // Fee + timebounds (lay 1 lan cho ca batch).
    // Pi Testnet doi phi 0,01 Pi — ep toi thieu 100000 stroops.
    let fee = MIN_FEE_STROOPS;
    try {
      const netFee = parseInt(await server.fetchBaseFee(), 10);
      if (!Number.isNaN(netFee)) fee = Math.max(netFee, MIN_FEE_STROOPS);
    } catch (_) { /* giu MIN_FEE_STROOPS */ }
    let timebounds = { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 180 };
    try { timebounds = await server.fetchTimebounds(180); } catch (_) { /* giu mac dinh */ }

    const results = [];
    for (let i = 0; i < targets.length; i++) {
      const user = targets[i];
      try {
        const r = await payOne(user, { apiKey, keypair, appWallet, server, fee, timebounds });
        results.push({
          index: i + 1, username: user.username, uid: user.uid,
          ok: true, paymentId: r.paymentId, txid: r.txid, to: r.to
        });
      } catch (payErr) {
        console.error(`Loi A2U cho UID ${user.uid}:`, payErr.message);
        results.push({
          index: i + 1, username: user.username, uid: user.uid,
          ok: false, error: payErr.message
        });
      }
      if (i < targets.length - 1) await new Promise(r => setTimeout(r, 1500));
    }

    const okCount = results.filter(r => r.ok).length;
    const allOk = okCount === results.length;
    return res.status(200).json({
      success: allOk,
      message: allOk
        ? `Da pay that ${results.length} UID tren blockchain.`
        : `Hoan tat ${okCount}/${results.length} UID — xem chi tiet trong data (co UID that bai).`,
      data: results
    });
  } catch (e) {
    console.error('Fatal A2U Error:', e);
    return res.status(500).json({ success: false, error: e.message });
  }
}

// Parse body an toàn (Vercel thường parse sẵn JSON; chuỗi thì parse tay)
function parseBody(body) {
  if (!body) return {};
  if (typeof body === 'object') return body;
  if (typeof body === 'string') {
    try { return JSON.parse(body); } catch (_) { return {}; }
  }
  return {};
}

// Pay thật 1 user: create -> Stellar tx (ký + submit) -> complete
// Nếu Pi API báo có payment đang dở (ongoing_payment_found) thì hủy payment dở
// đó (thường là test cũ bị kẹt) rồi thử tạo lại 1 lần.
// KHÔNG dùng txid giả ở bất kỳ bước nào.
async function payOne(user, ctx, retried) {
  const { apiKey, keypair, appWallet, server, fee, timebounds } = ctx;

  // 1. Tạo payment trên Pi API (body PHẢI bọc trong { payment: ... } theo pi-backend SDK chính thức)
  const createRes = await fetch(`${PI_API_BASE}/v2/payments`, {
    method: 'POST',
    headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      payment: {
        uid: user.uid,
        amount: parseFloat(AMOUNT),
        memo: `NightZone A2U Reward for ${user.username}`,
        metadata: { type: 'batch_a2u_nightzone' }
      }
    })
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    const blocking = createData.payment;
    if (createData.error === 'ongoing_payment_found' && blocking && blocking.identifier && !retried) {
      console.log(`Phat hien payment do ${blocking.identifier} (tu ${blocking.created_at}, ${blocking.amount} Pi), dang huy de tao moi...`);
      const cancelRes = await fetch(`${PI_API_BASE}/v2/payments/${blocking.identifier}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' }
      });
      const cancelData = await cancelRes.json().catch(() => ({}));
      if (cancelRes.ok) {
        console.log(`Da huy payment do ${blocking.identifier}, thu tao lai...`);
        return payOne(user, ctx, true);
      }
      throw new Error(`Co payment do ${blocking.identifier} chan tao moi; huy that bai: ${cancelData.message || cancelData.error || JSON.stringify(cancelData)}`);
    }
    throw new Error(`Tao payment that bai (HTTP ${createRes.status}): ${createData.message || createData.error || JSON.stringify(createData)}`);
  }
  const paymentId = createData.identifier || createData.id;
  const recipient = createData.recipient || createData.to_address;
  if (!paymentId) throw new Error('Pi API khong tra payment identifier.');
  if (!recipient) throw new Error('Pi API khong tra dia chi vi nguoi nhan (recipient).');
  if (Buffer.byteLength(paymentId, 'utf8') > 28) {
    throw new Error(`Payment identifier dai ${paymentId.length} ky tu (>28 byte, khong lam memo Stellar duoc).`);
  }

  // 2. Load lại account (sequence mới) + build Stellar tx (memo = paymentId)
  const account = await server.loadAccount(appWallet);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: String(fee),
    networkPassphrase: NETWORK_PASSPHRASE,
    timebounds
  })
    .addOperation(StellarSdk.Operation.payment({
      destination: recipient,
      asset: StellarSdk.Asset.native(),
      amount: AMOUNT
    }))
    .addMemo(StellarSdk.Memo.text(paymentId))
    .build();

  // 3. Ký bằng seed ví app + submit lên blockchain
  tx.sign(keypair);
  let submitRes;
  try {
    submitRes = await server.submitTransaction(tx);
  } catch (e) {
    const detail = e.response && e.response.data
      ? JSON.stringify(e.response.data.extras || e.response.data)
      : e.message;
    throw new Error(`Submit len blockchain that bai: ${detail}`);
  }
  const txid = submitRes.id || submitRes.hash;
  if (!txid) throw new Error('Blockchain khong tra txid sau khi submit.');

  // 4. Complete trên Pi API với txid THẬT
  const completeRes = await fetch(`${PI_API_BASE}/v2/payments/${paymentId}/complete`, {
    method: 'POST',
    headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txid })
  });
  const completeData = await completeRes.json().catch(() => ({}));
  if (!completeRes.ok) {
    throw new Error(`Complete that bai (HTTP ${completeRes.status}): ${completeData.message || JSON.stringify(completeData)} (txid: ${txid})`);
  }

  return { paymentId, txid, to: recipient };
}
