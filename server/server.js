const express = require("express");
const cors = require("cors");
const axios = require("axios");
const db = require("./db");
const { registerGoogleAuth } = require("./googleAuth");
const app = express();
const cloudinary = require("cloudinary").v2;
const multer = require("multer");
const crypto = require("crypto");

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
}); 

const upload = multer({
  storage: multer.memoryStorage()
});

// Removes stray spaces and wrapping quotes that often sneak into env values
// (e.g. BUSINESS_SHORTCODE=" 123456 " on a hosting dashboard). Any of these
// makes Daraja answer "Invalid BusinessShortCode".
function cleanEnv(value) {
  return String(value || "").trim().replace(/^["']+|["']+$/g, "").trim();
}

const CONSUMER_KEY = cleanEnv(process.env.CONSUMER_KEY);
const CONSUMER_SECRET = cleanEnv(process.env.CONSUMER_SECRET);
const BUSINESS_SHORTCODE = cleanEnv(process.env.BUSINESS_SHORTCODE);
const TILL_NUMBER = cleanEnv(process.env.TILL_NUMBER);
const PASSKEY = cleanEnv(process.env.PASSKEY);

/* ---------- MONEY RULES ---------- */
// CampusDuka keeps 15% of every sale; the seller keeps the other 85%.
const COMMISSION_RATE = 0.15;

// Seller subscription prices in KES. The server always uses these, so a
// wrong amount sent by the subscription page can never change what is charged.
const PLAN_PRICES = { copper: 500, bronze: 1500, gold: 2500 };

// Where receipts can be opened from (used to build receipt links)
const API_PUBLIC_URL = process.env.PUBLIC_URL || "https://campusduka-api.onrender.com";

/* ---------- RECEIPTS ---------- */
function makeReceiptToken() {
  return crypto.randomBytes(12).toString("hex");
}

// Reads the M-Pesa receipt code out of a successful STK callback
function readCallbackDetails(callback) {
  const items = (callback && callback.CallbackMetadata && Array.isArray(callback.CallbackMetadata.Item))
    ? callback.CallbackMetadata.Item
    : [];
  const get = name => {
    const item = items.find(i => i.Name === name);
    return item ? item.Value : null;
  };
  return {
    receipt: get("MpesaReceiptNumber") ? String(get("MpesaReceiptNumber")) : null,
    amount: get("Amount"),
    phone: get("PhoneNumber")
  };
}

function escHtml(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function maskPhone(p) {
  const d = String(p || "").replace(/\s+/g, "");
  return d.length >= 7 ? d.slice(0, 4) + "***" + d.slice(-3) : d;
}

function formatKes(n) {
  return "KES " + Number(n || 0).toLocaleString("en-KE");
}

function nairobiTime(d) {
  return d ? new Date(d).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" }) : "";
}

// A printable receipt page. r = { heading, number, mpesa, date, rows: [[label, value]], lines: [{label, sub, amount}], total }
function receiptPage(r) {
  const info = r.rows.filter(x => x[1]).map(x =>
    `<tr><td class="k">${escHtml(x[0])}</td><td class="v">${escHtml(x[1])}</td></tr>`).join("");
  const lines = r.lines.map(l =>
    `<tr><td>${escHtml(l.label)}${l.sub ? `<div class="sub">${escHtml(l.sub)}</div>` : ""}</td><td class="amt">${formatKes(l.amount)}</td></tr>`).join("");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escHtml(r.heading)} ${escHtml(r.number)} | CampusDuka</title>
<style>
*{box-sizing:border-box;font-family:Arial,Helvetica,sans-serif}
body{margin:0;background:#f1f5f9;color:#1f2d3d;padding:24px 12px}
.card{max-width:460px;margin:0 auto;background:#fff;border-radius:14px;box-shadow:0 8px 24px rgba(15,23,42,.1);overflow:hidden}
.top{background:#164e63;color:#fff;padding:20px 24px;text-align:center}
.top h1{margin:0;font-size:22px}.top p{margin:4px 0 0;font-size:13px;opacity:.85}
.paid{display:inline-block;margin-top:10px;background:#16a34a;color:#fff;font-weight:700;font-size:12px;padding:4px 12px;border-radius:99px}
.body{padding:20px 24px}
table{width:100%;border-collapse:collapse;font-size:14px}
td{padding:8px 0;vertical-align:top}
.k{color:#64748b;width:42%}.v{font-weight:600;text-align:right}
.items{margin-top:14px;border-top:1px dashed #cbd5e1;padding-top:6px}
.items td{border-bottom:1px solid #f1f5f9}
.sub{font-size:12px;color:#64748b;margin-top:2px}.amt{text-align:right;white-space:nowrap;font-weight:600}
.total td{font-size:17px;font-weight:800;border-top:2px solid #1f2d3d;border-bottom:0;padding-top:12px}
.foot{padding:0 24px 22px;text-align:center;font-size:12px;color:#94a3b8}
button{margin:0 24px 22px;width:calc(100% - 48px);padding:12px;border:0;border-radius:10px;background:#164e63;color:#fff;font-weight:700;font-size:14px;cursor:pointer}
.note{font-size:12px;color:#64748b;margin:12px 0 0;line-height:1.5}.note a{color:#164e63;font-weight:700}
@media print{body{background:#fff;padding:0}.card{box-shadow:none}button{display:none}}
</style></head><body>
<div class="card">
  <div class="top"><h1>CampusDuka</h1><p>${escHtml(r.heading)}</p><span class="paid">PAID</span></div>
  <div class="body">
    <table>
      <tr><td class="k">Receipt no.</td><td class="v">${escHtml(r.number)}</td></tr>
      ${r.mpesa ? `<tr><td class="k">M-Pesa code</td><td class="v">${escHtml(r.mpesa)}</td></tr>` : ""}
      <tr><td class="k">Date</td><td class="v">${escHtml(nairobiTime(r.date))}</td></tr>
      ${info}
    </table>
    <table class="items">${lines}<tr class="total"><td>Total paid</td><td class="amt">${formatKes(r.total)}</td></tr></table>
    ${r.note ? `<p class="note">${r.note}</p>` : ""}
  </div>
  <button onclick="window.print()">Print / Save as PDF</button>
  <div class="foot">Thank you for using CampusDuka. Keep this receipt for your records.</div>
</div></body></html>`;
}

function isEventCategory(c) {
  return String(c || "").trim().toLowerCase() === "events";
}

// The event ticket: a different look from the purchase receipt, meant to be
// sent to the person's phone and shown at the entrance.
function ticketPage(t) {
  const rows = t.events.map(e =>
    `<tr><td>${escHtml(e.name)}${e.sub ? `<div class="sub">${escHtml(e.sub)}</div>` : ""}</td><td class="qty">x ${e.qty}</td><td class="amt">${formatKes(e.amount)}</td></tr>`).join("");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Event ticket ${escHtml(t.number)} | CampusDuka</title>
<style>
*{box-sizing:border-box;font-family:Arial,Helvetica,sans-serif}
body{margin:0;background:#0f172a;color:#1f2d3d;padding:24px 12px}
.ticket{max-width:440px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 12px 30px rgba(0,0,0,.35)}
.head{background:linear-gradient(135deg,#0f172a,#164e63 60%,#4589be);color:#fff;padding:22px 24px;text-align:center}
.head small{letter-spacing:3px;font-size:11px;opacity:.8}
.head h1{margin:6px 0 0;font-size:24px}
.admit{display:inline-block;margin-top:10px;background:#16a34a;font-weight:700;font-size:12px;padding:4px 14px;border-radius:99px}
.cut{border-top:3px dashed #cbd5e1;margin:0 14px;position:relative}
.body{padding:18px 24px}
.no{text-align:center;margin-bottom:12px}
.no span{display:block;font-size:11px;color:#64748b;letter-spacing:2px}
.no b{font-size:26px;letter-spacing:2px}
table{width:100%;border-collapse:collapse;font-size:14px}
td{padding:7px 0;vertical-align:top}
.k{color:#64748b;width:40%}.v{font-weight:600;text-align:right}
.ev td{border-bottom:1px solid #f1f5f9}
.sub{font-size:12px;color:#64748b;margin-top:2px}.qty{text-align:center;font-weight:700;white-space:nowrap}.amt{text-align:right;font-weight:600;white-space:nowrap}
.total td{font-size:16px;font-weight:800;border-top:2px solid #1f2d3d;border-bottom:0;padding-top:10px}
.rule{font-size:12px;color:#64748b;text-align:center;padding:0 24px 18px;line-height:1.5}
button{margin:0 24px 22px;width:calc(100% - 48px);padding:12px;border:0;border-radius:10px;background:#164e63;color:#fff;font-weight:700;font-size:14px;cursor:pointer}
@media print{body{background:#fff;padding:0}.ticket{box-shadow:none}button{display:none}}
</style></head><body>
<div class="ticket">
  <div class="head"><small>CAMPUSDUKA</small><h1>Event Ticket</h1><span class="admit">PAID - ADMIT</span></div>
  <div class="cut"></div>
  <div class="body">
    <div class="no"><span>TICKET NUMBER</span><b>${escHtml(t.number)}</b></div>
    <table>
      <tr><td class="k">Ticket holder</td><td class="v">${escHtml(t.holder)}</td></tr>
      ${t.phone ? `<tr><td class="k">Phone</td><td class="v">${escHtml(t.phone)}</td></tr>` : ""}
      ${t.mpesa ? `<tr><td class="k">M-Pesa code</td><td class="v">${escHtml(t.mpesa)}</td></tr>` : ""}
      <tr><td class="k">Paid on</td><td class="v">${escHtml(nairobiTime(t.date))}</td></tr>
    </table>
    <table class="ev" style="margin-top:12px">${rows}<tr class="total"><td colspan="2">Total paid</td><td class="amt">${formatKes(t.total)}</td></tr></table>
  </div>
  <div class="rule">Show this ticket (on your phone or printed) at the entrance. Each ticket is checked against the M-Pesa code above.</div>
  <button onclick="window.print()">Print / Save as PDF</button>
</div></body></html>`;
}

// Daraja wants the phone as 2547XXXXXXXX / 2541XXXXXXXX (digits only)
function formatPhone(phone) {
  let p = String(phone || "").replace(/\D/g, "");
  if (p.startsWith("0")) p = "254" + p.substring(1);
  else if (p.length === 9 && (p.startsWith("7") || p.startsWith("1"))) p = "254" + p;
  return p;
}

// Daraja timestamp, YYYYMMDDHHmmss, in Nairobi time (UTC+3)
function darajaTimestamp() {
  const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
  return d.toISOString().replace(/[-:TZ.]/g, "").substring(0, 14);
}

// Printed once at startup so you can confirm which values the live server
// actually loaded. This never prints the passkey, key or secret.
console.log("M-Pesa config -> BusinessShortCode:", JSON.stringify(BUSINESS_SHORTCODE),
  "| Till:", JSON.stringify(TILL_NUMBER),
  "| passkey set:", !!PASSKEY,
  "| consumer key set:", !!CONSUMER_KEY);

app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());
registerGoogleAuth(app, db);
(function () {
const module = {};
const crypto = require("crypto");
const db = require("./db");
  const { registerGoogleAuth } = require("./googleAuth");

const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || "");
const SECRET = String(process.env.TOKEN_SECRET || process.env.ADMIN_PASSWORD || "");

/* ---------- passwords ---------- */
function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `scrypt$${salt}$${crypto.scryptSync(String(plain), salt, 32).toString("hex")}`;
}
function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const isHashed = s => String(s || "").startsWith("scrypt$");
function checkPassword(stored, plain) {
  stored = String(stored || ""); plain = String(plain || "");
  if (!stored || !plain) return false;
  if (isHashed(stored)) {
    const [, salt, key] = stored.split("$");
    return sameText(key, crypto.scryptSync(plain, salt, 32).toString("hex"));
  }
  return sameText(stored, plain); // old plain-text password, upgraded at login
}
const safe = row => { if (!row) return row; const { password, ...rest } = row; return rest; };

/* ---------- admin token ---------- */
function makeToken() {
  const exp = String(Date.now() + 12 * 3600 * 1000);
  return exp + "." + crypto.createHmac("sha256", SECRET).update(exp).digest("hex");
}
function validToken(token) {
  if (!SECRET || !token) return false;
  const [exp, sig] = String(token).split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return sameText(sig, crypto.createHmac("sha256", SECRET).update(exp).digest("hex"));
}

/* Everything only the admin page should be able to do */
const ADMIN_RULES = [
  ["GET", /^\/(all-users|all-sellers|orders|pending-products|rejected-products|all-feedback|feature-requests|all-ads|mpesa-token|test-cloudinary|setup-extended-features|upgrade-subscriptions|apply-new-commission-to-unpaid-orders)$/],
  ["GET", /^\/(create|add|update)-[a-z-]+$/],
  ["POST", /^\/add-ad$/],
  ["PUT", /^\/mark-all-feedback-read$/],
  ["PUT", /^\/(approve-product|reject-product|edit-product|update-delivery-status|payout-seller|feature-product|unfeature-product|approve-feature-request|reject-feature-request|toggle-ad|mark-feedback-read)\/[^/]+$/],
  ["DELETE", /^\/(delete-user|delete-seller|delete-product|delete-order|delete-ad|delete-feedback)\/[^/]+$/]
];

module.exports = function (app) {
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    if (req.method === "OPTIONS") return next();
    const p = req.path;
    const adminOnly = (p.startsWith("/admin/") && p !== "/admin/login") ||
      ADMIN_RULES.some(([m, re]) => m === req.method && re.test(p));
    if (!adminOnly) return next();
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (validToken(token)) return next();
    res.status(401).json({ success: false, message: "Admin login required" });
  });

  const route = (method, path, handler) => app[method](path, async (req, res) => {
    try { await handler(req, res); }
    catch (err) {
      console.error(path, err.message);
      const dup = err.code === "23505";
      const msg = dup ? "This email is already registered." : "Something went wrong. Please try again.";
      res.status(dup ? 409 : 500).json({ success: false, error: msg, message: msg });
    }
  });
  const fail = (res, code, msg) => res.status(code).json({ success: false, error: msg, message: msg });

  /* ---------- admin login (5 tries per 10 minutes) ---------- */
  const tries = new Map();
  app.post("/admin/login", (req, res) => {
    if (!ADMIN_PASSWORD) return fail(res, 500, "ADMIN_PASSWORD is not set on the server.");
    let t = tries.get(req.ip);
    if (!t || Date.now() > t.reset) t = { n: 0, reset: Date.now() + 600000 };
    tries.set(req.ip, t);
    if (t.n >= 5) return fail(res, 429, "Too many attempts. Try again in 10 minutes.");
    if (!sameText((req.body && req.body.password) || "", ADMIN_PASSWORD)) {
      t.n++;
      return fail(res, 401, "Wrong password");
    }
    tries.delete(req.ip);
    res.json({ success: true, token: makeToken() });
  });

  /* ---------- buyers ---------- */
  route("post", "/signup", async (req, res) => {
    const { fullname, email, phone, password } = req.body;
    if (!email || String(password || "").length < 6) return fail(res, 400, "Enter an email and a password of at least 6 characters.");
    await db.query(`INSERT INTO users (fullname,email,phone,password) VALUES($1,$2,$3,$4)`,
      [fullname, String(email).trim(), phone, hashPassword(password)]);
    res.json({ success: true, message: "User created" });
  });

  route("post", "/login", async (req, res) => {
    const r = await db.query(`SELECT * FROM users WHERE LOWER(email)=LOWER($1)`, [String(req.body.email || "").trim()]);
    const u = r.rows[0];
    if (!u || !checkPassword(u.password, req.body.password))
      return res.json({ success: false, message: "Invalid email or password" });
    if (!isHashed(u.password))
      await db.query(`UPDATE users SET password=$1 WHERE id=$2`, [hashPassword(req.body.password), u.id]);
    res.json({ success: true, message: "Login successful", user: safe(u) });
  });

  /* ---------- sellers ---------- */
  route("post", "/seller-register", async (req, res) => {
    const { name, email, phone, password, seller_type, business_model, subscription_plan } = req.body;
    if (!email || String(password || "").length < 6) return fail(res, 400, "Enter an email and a password of at least 6 characters.");
    await db.query(
      `INSERT INTO sellers (name, email, phone, password, seller_type, business_model, subscription_plan)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [name, String(email).trim(), phone, hashPassword(password), seller_type, business_model, subscription_plan || "free"]);
    res.json({ success: true, message: "Account created" });
  });

  route("post", "/seller-login", async (req, res) => {
    const r = await db.query(`SELECT * FROM sellers WHERE LOWER(email)=LOWER($1)`, [String(req.body.email || "").trim()]);
    const s = r.rows[0];
    if (!s || !checkPassword(s.password, req.body.password))
      return res.json({ success: false, message: "Invalid credentials" });
    if (!isHashed(s.password))
      await db.query(`UPDATE sellers SET password=$1 WHERE id=$2`, [hashPassword(req.body.password), s.id]);
    res.json({ success: true, message: "Login successful", seller: safe(s) });
  });

  /* ---------- lists and details, never with passwords ---------- */
  route("get", "/all-users", async (req, res) => {
    const r = await db.query(`SELECT * FROM users ORDER BY id DESC`);
    res.json(r.rows.map(safe));
  });
  route("get", "/all-sellers", async (req, res) => {
    const r = await db.query(`SELECT * FROM sellers ORDER BY id DESC`);
    res.json(r.rows.map(safe));
  });
  route("get", "/seller-details/:id", async (req, res) => {
    const seller = await db.query(`SELECT * FROM sellers WHERE id=$1`, [req.params.id]);
    const products = await db.query(`SELECT * FROM products WHERE seller_id=$1 ORDER BY id DESC`, [req.params.id]);
    const orders = await db.query(`SELECT * FROM orders WHERE seller_id=$1 ORDER BY id DESC`, [req.params.id]);
    res.json({ seller: safe(seller.rows[0]), products: products.rows, orders: orders.rows });
  });

  /* The dashboard reads only this seller's own orders, never everyone's */
  route("get", "/seller-orders/:id", async (req, res) => {
    const r = await db.query(
      `SELECT o.id, o.seller_id, o.amount, o.delivery_fee, o.commission_amount, o.seller_payout,
              o.payment_status, o.created_at, p.name AS product_name
       FROM orders o LEFT JOIN products p ON o.product_id = p.id
       WHERE o.seller_id = $1 ORDER BY o.id DESC`, [req.params.id]);
    res.json(r.rows);
  });

  /* A plan can only be set after a real, confirmed payment */
  route("put", "/upgrade-plan/:seller_id", async (req, res) => {
    const plan = String(req.body.plan || "").toLowerCase();
    const paid = await db.query(
      `SELECT 1 FROM subscription_payments
       WHERE seller_id=$1 AND plan=$2 AND status='paid'
         AND COALESCE(paid_at, created_at) > NOW() - INTERVAL '2 hours' LIMIT 1`,
      [req.params.seller_id, plan]);
    if (!paid.rows.length) return fail(res, 403, "No confirmed payment found for this plan.");
    const expiry = new Date(); expiry.setDate(expiry.getDate() + 30);
    await db.query(`UPDATE sellers SET subscription_plan=$1, subscription_expiry=$2 WHERE id=$3`,
      [plan, expiry, req.params.seller_id]);
    res.json({ success: true, message: `Plan upgraded to ${plan}` });
  });

  /* Optional: scramble every old plain-text password in one go.
     Set HASH_ALL_PASSWORDS=yes on Render for one deploy, then remove it. */
  if (process.env.HASH_ALL_PASSWORDS === "yes") {
    (async () => {
      for (const table of ["users", "sellers"]) {
        try {
          const rows = await db.query(`SELECT id, password FROM ${table} WHERE password IS NOT NULL AND password <> '' AND password NOT LIKE 'scrypt$%'`);
          for (const r of rows.rows) await db.query(`UPDATE ${table} SET password=$1 WHERE id=$2`, [hashPassword(r.password), r.id]);
          console.log(`Hashed ${rows.rows.length} password(s) in ${table}`);
        } catch (err) { console.log("Could not hash " + table + ":", err.message); }
      }
    })();
  }
};

module.exports(app);
})();
(function () {
const module = {};
/* CampusDuka: seller features. Load BEFORE the other routes, so the
   routes here replace the old ones with the same address. */
const axios = require("axios");
const db = require("./db");

const env = k => String(process.env[k] || "").trim().replace(/^["']+|["']+$/g, "").trim();
const API = process.env.PUBLIC_URL || "https://campusduka-api.onrender.com";
const DAILY_RATE = 50;

function formatPhone(phone) {
  let p = String(phone || "").replace(/\D/g, "");
  if (p.startsWith("0")) p = "254" + p.substring(1);
  else if (/^[17]\d{8}$/.test(p)) p = "254" + p;
  return p;
}

async function stkPush(phone, amount, callback, reference) {
  const auth = Buffer.from(`${env("CONSUMER_KEY")}:${env("CONSUMER_SECRET")}`).toString("base64");
  const token = (await axios.get(
    "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
    { headers: { Authorization: `Basic ${auth}` } })).data.access_token;
  const timestamp = new Date(Date.now() + 3 * 3600000).toISOString().replace(/[-:TZ.]/g, "").substring(0, 14);
  const res = await axios.post("https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest", {
    BusinessShortCode: env("BUSINESS_SHORTCODE"),
    Password: Buffer.from(env("BUSINESS_SHORTCODE") + env("PASSKEY") + timestamp).toString("base64"),
    Timestamp: timestamp,
    TransactionType: "CustomerBuyGoodsOnline",
    Amount: amount,
    PartyA: phone,
    PartyB: env("TILL_NUMBER"),
    PhoneNumber: phone,
    CallBackURL: callback,
    AccountReference: reference,
    TransactionDesc: "Featured listing"
  }, { headers: { Authorization: `Bearer ${token}` } });
  return res.data;
}

async function prepare() {
  const steps = [
    `ALTER TABLE feature_requests
       ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20),
       ADD COLUMN IF NOT EXISTS amount_paid INTEGER,
       ADD COLUMN IF NOT EXISTS mpesa_receipt VARCHAR(30),
       ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP,
       ADD COLUMN IF NOT EXISTS checkout_request_id TEXT,
       ADD COLUMN IF NOT EXISTS push_sent_at TIMESTAMP`,
    `CREATE TABLE IF NOT EXISTS seller_messages(
       id SERIAL PRIMARY KEY, seller_id INTEGER, message TEXT NOT NULL,
       created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP)`,
    /* No commission for subscription sellers, whichever route saves the order */
    `CREATE OR REPLACE FUNCTION no_commission_for_subscribers() RETURNS trigger AS $$
     BEGIN
       IF EXISTS (SELECT 1 FROM sellers WHERE id = NEW.seller_id AND business_model = 'subscription') THEN
         NEW.commission_amount := 0;
         NEW.seller_payout := NEW.amount - COALESCE(NEW.delivery_fee, 0);
       END IF;
       RETURN NEW;
     END $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS subscriber_commission ON orders`,
    `CREATE TRIGGER subscriber_commission
       BEFORE INSERT OR UPDATE OF commission_amount, seller_payout ON orders
       FOR EACH ROW EXECUTE FUNCTION no_commission_for_subscribers()`,
    /* Correct orders not yet paid out to subscription sellers */
    `UPDATE orders SET commission_amount = 0 WHERE payout_status = 'pending'
       AND seller_id IN (SELECT id FROM sellers WHERE business_model = 'subscription')`
  ];
  for (const sql of steps) {
    try { await db.query(sql); }
    catch (err) { console.log("seller-features setup:", err.message); }
  }
}

module.exports = function (app) {
  prepare();

  const route = (method, path, handler) => app[method](path, async (req, res) => {
    try { await handler(req, res); }
    catch (err) {
      console.error(path, err.response ? err.response.data : err.message);
      res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
    }
  });
  const fail = (res, code, message) => res.status(code).json({ success: false, message });

  /* Approval no longer features or deducts: the seller pays first */
  route("put", "/approve-feature-request/:id", async (req, res) => {
    const r = await db.query(
      `UPDATE feature_requests SET status='approved', payment_status='unpaid'
       WHERE id=$1 AND status='pending' RETURNING id`, [req.params.id]);
    if (!r.rows.length) return fail(res, 404, "Pending request not found");
    res.json({ success: true, message: "Approved. The seller can now pay by M-Pesa." });
  });

  /* Admin's direct "feature" button also waits for the seller's payment */
  route("put", "/feature-product/:id", async (req, res) => {
    const days = Math.max(1, parseInt(req.body.days, 10) || 1);
    const r = await db.query(
      `INSERT INTO feature_requests (product_id, seller_id, requested_days, status, payment_status)
       SELECT id, seller_id, $2, 'approved', 'unpaid' FROM products WHERE id=$1 RETURNING id`,
      [req.params.id, days]);
    if (!r.rows.length) return fail(res, 404, "Product listing not found");
    res.json({ success: true, message: `Waiting for the seller to pay KES ${days * DAILY_RATE} by M-Pesa.` });
  });

  route("post", "/pay-feature-request", async (req, res) => {
    const { request_id, seller_id } = req.body;
    const phone = formatPhone(req.body.phone);
    if (!/^254[17]\d{8}$/.test(phone)) return fail(res, 400, "Invalid phone number");
    /* Claims the request for 60 seconds so two prompts are not sent */
    const r = await db.query(
      `UPDATE feature_requests SET push_sent_at=NOW()
       WHERE id=$1 AND seller_id=$2 AND status='approved' AND payment_status='unpaid'
         AND (push_sent_at IS NULL OR push_sent_at < NOW() - INTERVAL '60 seconds')
       RETURNING requested_days`, [request_id, seller_id]);
    if (!r.rows.length) return fail(res, 400, "Nothing to pay, or a prompt was just sent. Wait a minute.");
    const amount = (r.rows[0].requested_days || 1) * DAILY_RATE;
    const data = await stkPush(phone, amount, `${API}/feature-mpesa-callback`, `FEATURE_${request_id}`);
    await db.query(`UPDATE feature_requests SET checkout_request_id=$1 WHERE id=$2`,
      [data.CheckoutRequestID, request_id]);
    res.json({ success: true });
  });

  route("post", "/feature-mpesa-callback", async (req, res) => {
    const cb = req.body.Body.stkCallback;
    if (cb.ResultCode === 0) {
      const items = (cb.CallbackMetadata && cb.CallbackMetadata.Item) || [];
      const get = n => (items.find(i => i.Name === n) || {}).Value;
      const r = await db.query(
        `UPDATE feature_requests SET payment_status='paid', paid_at=NOW(), amount_paid=$2, mpesa_receipt=$3
         WHERE checkout_request_id=$1 AND payment_status='unpaid'
         RETURNING product_id, requested_days`,
        [cb.CheckoutRequestID, Math.round(get("Amount") || 0), get("MpesaReceiptNumber") || null]);
      if (r.rows.length) {
        await db.query(`UPDATE products SET featured=true, featured_days=$1 WHERE id=$2`,
          [r.rows[0].requested_days, r.rows[0].product_id]);
      }
    } else {
      /* Cancelled or failed: stays unpaid, so the seller can try again */
      await db.query(`UPDATE feature_requests SET push_sent_at=NULL WHERE checkout_request_id=$1`,
        [cb.CheckoutRequestID]);
    }
    res.json({ ResultCode: 0, ResultDesc: "Accepted" });
  });

  /* The dashboard's "message admin" form posts here */
  route("post", "/all-feedback", async (req, res) => {
    const { name, email, phone, message, type } = req.body;
    await db.query(
      `INSERT INTO feedback (user_type, name, email, message, phone, topic) VALUES ('seller',$1,$2,$3,$4,$5)`,
      [name, email, message, phone, type]);
    res.json({ success: true });
  });

  /* Admin to seller. Leave seller_id empty to message every seller. */
  route("post", "/admin/send-message", async (req, res) => {
    const message = String(req.body.message || "").trim();
    if (!message) return fail(res, 400, "Write a message first");
    await db.query(`INSERT INTO seller_messages (seller_id, message) VALUES ($1,$2)`,
      [req.body.seller_id || null, message]);
    res.json({ success: true, message: "Message sent" });
  });

  route("get", "/seller-messages/:id", async (req, res) => {
    const r = await db.query(
      `SELECT id, message, created_at FROM seller_messages
       WHERE seller_id=$1 OR seller_id IS NULL ORDER BY id DESC LIMIT 50`, [req.params.id]);
    res.json(r.rows);
  });

  /* Payouts and subscription payments for the History tab */
  route("get", "/seller-transactions/:id", async (req, res) => {
    const r = await db.query(
      `SELECT created_at AS date, 'Payout' AS type,
              orders_count || ' order(s), featured fees deducted: KES ' || featured_deduction AS description,
              net_amount AS amount
       FROM seller_transfers WHERE seller_id=$1
       UNION ALL
       SELECT COALESCE(paid_at, created_at), 'Subscription', plan || ' plan', -amount
       FROM subscription_payments WHERE seller_id=$1 AND status='paid'`, [req.params.id]);
    res.json(r.rows);
  });
};
module.exports(app);
})();
/* HOME */
app.get("/", (req, res) => {
  res.send("CampusDuka backend running");
});

/* DATABASE TEST */
app.get("/test-db", async (req, res) => {
  try {
    const result = await db.query("SELECT NOW()");
    res.json({
      success: true,
      time: result.rows[0]
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* SETUP EXTENDED DB COLUMNS AND TABLES (NEW ADMIN & FEATURE BOOST FEATURES) */
app.get("/setup-extended-features", async (req, res) => {
  try {
    // 1. Create Feedback Table
    await db.query(`
      CREATE TABLE IF NOT EXISTS feedback (
        id SERIAL PRIMARY KEY,
        user_type VARCHAR(20), -- 'buyer' or 'seller'
        name VARCHAR(100),
        email VARCHAR(100),
        message TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 2. Add structural financial columns to orders
    await db.query(`
      ALTER TABLE orders 
      ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(10,2) DEFAULT 0.00,
      ADD COLUMN IF NOT EXISTS seller_payout NUMERIC(10,2) DEFAULT 0.00,
      ADD COLUMN IF NOT EXISTS payout_status VARCHAR(20) DEFAULT 'pending'
    `);

    // 3. Add advertising feature metrics to products table
    await db.query(`
      ALTER TABLE products
      ADD COLUMN IF NOT EXISTS featured_days INTEGER DEFAULT 0,
      ADD COLUMN IF NOT EXISTS ad_charge NUMERIC(10,2) DEFAULT 0.00
    `);

    res.send("Extended Admin features database columns added successfully!");
  } catch (err) {
    res.status(500).send(err.message);
  }
});
app.get("/setup-google-auth", async (req, res) => {
  try {
    await db.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS google_id TEXT UNIQUE,
        ADD COLUMN IF NOT EXISTS auth_provider TEXT DEFAULT 'local';
    `);
    await db.query(`
      ALTER TABLE users
        ALTER COLUMN password DROP NOT NULL;
    `);
    res.send("Google auth columns added to users table!");
  } catch (err) {
    res.status(500).send(err.message);
  }
});
/* USERS TABLE */
app.get("/create-users", async (req, res) => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS users(
        id SERIAL PRIMARY KEY,
        fullname VARCHAR(100),
        email VARCHAR(100) UNIQUE,
        phone VARCHAR(20),
        password VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    res.send("Users table created");
  } catch (err) {
    res.send(err.message);
  }
});

/* SIGNUP */
app.post("/signup", async (req, res) => {
  try {
    const { fullname, email, phone, password } = req.body;
    await db.query(
      `INSERT INTO users (fullname,email,phone,password) VALUES($1,$2,$3,$4)`,
      [fullname, email, phone, password]
    );
    res.json({
      success: true,
      message: "User created"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* LOGIN */
app.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await db.query(
      `SELECT * FROM users WHERE email=$1 AND password=$2`,
      [email, password]
    );
    if (user.rows.length === 0) {
      return res.json({
        success: false,
        message: "Invalid email"
      });
    }
    res.json({
      success: true,
      message: "Login successful",
      user: user.rows[0]
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* DELETE USER ROUTE */
app.delete("/delete-user/:id", async (req, res) => {
  try {
    const id = req.params.id;
    await db.query("DELETE FROM users WHERE id=$1", [id]);
    res.json({
      success: true,
      message: "User deleted successfully"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* DELETE SELLER ROUTE */
app.delete("/delete-seller/:id", async (req, res) => {
  try {
    const id = req.params.id;
    await db.query("DELETE FROM sellers WHERE id=$1", [id]);
    res.json({
      success: true,
      message: "Seller deleted successfully"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* CREATE PRODUCTS TABLE */
app.get("/create-products", async (req, res) => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS products(
        id SERIAL PRIMARY KEY,
        name VARCHAR(100),
        description TEXT,
        price INT,
        seller_id INTEGER,
        image TEXT,
        category VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS sellers(
        id SERIAL PRIMARY KEY,
        name TEXT,
        email TEXT UNIQUE,
        phone VARCHAR(20),
        password TEXT
      )
    `);
    res.send("Products table created");
  } catch (err) {
    res.send(err.message);
  }
});

/* UPDATE PRODUCTS */
app.get("/update-products", async (req, res) => {
  try {
    await db.query(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS images TEXT[]`
    );
    res.send("Products updated");
  } catch (err) {
    res.send(err.message);
  }
});

/* Helpers that tidy the sizes, colours, quantity and condition sent by the
   add-product page and by the admin edit windows. Anything missing or
   malformed becomes an empty list / a safe default, so other pages never break. */
function cleanSizeList(sizes) {
  return Array.isArray(sizes)
    ? sizes.map(s => String(s).trim()).filter(Boolean)
    : [];
}

function cleanColorList(colors) {
  return Array.isArray(colors)
    ? colors
        .filter(c => c && c.name && String(c.name).trim())
        .map(c => ({ name: String(c.name).trim(), hex: String(c.hex || "#cccccc").trim() }))
    : [];
}

function cleanStock(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function cleanCondition(value) {
  const c = String(value || "").trim();
  return c ? c.substring(0, 30) : "New";
}

/* ADD PRODUCT */
app.post("/add-product", async (req, res) => {
  try {
    const { name, description, price, images, category, seller_id, sizes, size_type, colors, stock, condition } = req.body;
    const status = "pending";
    const featured = false;

    // Tidy what the add-product page sent
    const cleanSizes = cleanSizeList(sizes);
    const cleanSizeType = cleanSizes.length > 0 && size_type ? String(size_type).trim() : null;
    const cleanColors = cleanColorList(colors);
    const cleanStockValue = cleanStock(stock);
    const cleanConditionValue = cleanCondition(condition);

    const seller = await db.query(
      "SELECT * FROM sellers WHERE id=$1",
      [seller_id]
    );
    const sellerData = seller.rows[0];

    let limit = 0;
    if (sellerData.subscription_plan === "free") { 
      limit = 2;
    } else if (sellerData.subscription_plan === "copper") {
      limit = 20;
    } else if (sellerData.subscription_plan === "bronze") {
      limit = 100;
    } else if (sellerData.subscription_plan === "gold") {
      limit = 999999;
    }

    if (sellerData.business_model === "subscription" && sellerData.uploads_used >= limit) {
      return res.json({
        success: false,
        message: `Your ${sellerData.subscription_plan} plan upload limit has been reached.`
      });
    }

    await db.query(
      `
      INSERT INTO products
      (name, description, price, images, category, status, seller_id, featured, sizes, size_type, colors, stock, "condition")
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13)
      `,
      [
        name, description, price, images || [], category, status, seller_id, featured,
        JSON.stringify(cleanSizes), cleanSizeType, JSON.stringify(cleanColors),
        cleanStockValue, cleanConditionValue
      ]
    );

    await db.query(
      `UPDATE sellers SET uploads_used=uploads_used+1 WHERE id=$1`,
      [seller_id]
    );

    res.json({
      success: true,
      message: "Product submitted for approval"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* GET PRODUCTS */
app.get("/products", async (req, res) => {
  try {
    const products = await db.query(
      `SELECT
        products.*,
        sellers.name AS seller_name,
        sellers.email AS seller_email,
        sellers.phone AS seller_phone
      FROM products
      LEFT JOIN sellers ON products.seller_id=sellers.id
      WHERE status='approved'
      ORDER BY products.featured DESC, products.id DESC`
    );
    res.json(products.rows);
  } catch (err) {
    res.send(err.message);
  }
});

app.delete("/delete-product/:id", async (req, res) => {
  try {
    const id = req.params.id;
    await db.query("DELETE FROM products WHERE id=$1", [id]);
    res.json({
      success: true,
      message: "Deleted"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.put("/edit-product/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const { name, description, price, category, image_url, sizes, size_type, colors, stock, condition } = req.body;

    // The UPDATE is built from the fields that were actually sent, so a caller
    // that only sends name/price/etc. never wipes sizes, colours or stock.
    const sets = [];
    const values = [];
    const setField = (column, value, cast) => {
      values.push(value);
      sets.push(`${column}=$${values.length}${cast || ""}`);
    };

    setField("name", name);
    setField("description", description);
    setField("price", price);
    setField("category", category);

    if (image_url) {
      // Only touch the images array when the admin actually supplied a new
      // photo — and even then, only replace the first (primary) image so
      // any additional photos already on the product are kept.
      const current = await db.query(`SELECT images FROM products WHERE id=$1`, [id]);
      let images = (current.rows[0] && Array.isArray(current.rows[0].images)) ? [...current.rows[0].images] : [];
      if (images.length > 0) {
        images[0] = image_url;
      } else {
        images = [image_url];
      }
      setField("images", images);
    }

    if (sizes !== undefined) {
      const cleanSizes = cleanSizeList(sizes);
      setField("sizes", JSON.stringify(cleanSizes), "::jsonb");
      setField("size_type", cleanSizes.length > 0 && size_type ? String(size_type).trim() : null);
    }
    if (colors !== undefined) {
      setField("colors", JSON.stringify(cleanColorList(colors)), "::jsonb");
    }
    if (stock !== undefined && stock !== null && stock !== "") {
      setField("stock", cleanStock(stock));
    }
    if (condition !== undefined) {
      setField('"condition"', cleanCondition(condition));
    }

    values.push(id);
    await db.query(
      `UPDATE products SET ${sets.join(", ")} WHERE id=$${values.length}`,
      values
    );

    res.json({
      success: true,
      message: "Updated"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/update-status", async (req, res) => {
  try {
    await db.query(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'approved'`
    );
    res.send("Status column added");
  } catch (err) {
    res.send(err.message);
  }
});

app.get("/pending-products", async (req, res) => {
  try {
    const products = await db.query(
      `SELECT
        products.*,
        sellers.name AS seller_name,
        sellers.email AS seller_email,
        sellers.phone AS seller_phone
      FROM products
      LEFT JOIN sellers ON products.seller_id=sellers.id
      WHERE status='pending'
      ORDER BY products.id DESC`
    );
    res.json(products.rows);
  } catch (err) {
    res.send(err.message);
  }
});

app.put("/approve-product/:id", async (req, res) => {
  try {
    const id = req.params.id;
    await db.query(
      `UPDATE products SET status='approved', rejection_reason=NULL WHERE id=$1`,
      [id]
    );
    res.json({
      success: true,
      message: "Product approved"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.put("/reject-product/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const { reason } = req.body;
    await db.query(
      `UPDATE products SET status='rejected', rejection_reason=$1 WHERE id=$2`,
      [reason, id]
    );
    res.json({
      success: true,
      message: "Product rejected"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.post("/seller-register", async (req, res) => {
  try {
    const { name, email, phone, password, seller_type, business_model, subscription_plan } = req.body;
    await db.query(
      `
      INSERT INTO sellers
      (name, email, phone, password, seller_type, business_model, subscription_plan)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [name, email, phone, password, seller_type, business_model, subscription_plan || "free"]
    );
    res.json({
      success: true,
      message: "Account created"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.post("/seller-login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const seller = await db.query(
      `SELECT * FROM sellers WHERE email=$1 AND password=$2`,
      [email, password]
    );
    if (seller.rows.length === 0) {
      return res.json({
        success: false,
        message: "Invalid credentials"
      });
    }
    res.json({
      success: true,
      message: "Login successful",
      seller: seller.rows[0]
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/add-seller-id", async (req, res) => {
  try {
    await db.query(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS seller_id INTEGER`
    );
    res.send("seller_id column added");
  } catch (err) {
    res.send(err.message);
  }
});

app.get("/seller-products/:seller_id", async (req, res) => {
  try {
    const seller_id = req.params.seller_id;
    const products = await db.query(
      `SELECT * FROM products WHERE seller_id=$1 ORDER BY id DESC`,
      [seller_id]
    );
    res.json(products.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/add-seller-phone", async (req, res) => {
  try {
    await db.query(
      `ALTER TABLE sellers ADD COLUMN IF NOT EXISTS phone VARCHAR(20)`
    );
    res.send("Phone column added");
  } catch (err) {
    res.send(err.message);
  }
});

app.get("/all-sellers", async (req, res) => {
  try {
    const sellers = await db.query(`SELECT * FROM sellers ORDER BY id DESC`);
    res.json(sellers.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/all-users", async (req, res) => {
  try {
    const users = await db.query(`SELECT * FROM users ORDER BY id DESC`);
    res.json(users.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/add-rejection-reason", async (req, res) => {
  try {
    await db.query(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS rejection_reason TEXT`
    );
    res.send("rejection_reason column added");
  } catch (err) {
    res.send(err.message);
  }
});

app.get("/create-orders", async (req, res) => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS orders(
        id SERIAL PRIMARY KEY,
        buyer_name TEXT,
        buyer_phone VARCHAR(20),
        buyer_email VARCHAR(100),
        delivery_location TEXT,
        seller_id INTEGER,
        product_id INTEGER,
        amount INTEGER,
        payment_status VARCHAR(30) DEFAULT 'pending',
        delivery_status VARCHAR(30) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        commission_amount NUMERIC(10,2) DEFAULT 0.00,
        seller_payout NUMERIC(10,2) DEFAULT 0.00,
        payout_status VARCHAR(20) DEFAULT 'pending'
      )
    `);
    res.send("Orders table created");
  } catch (err) {
    res.send(err.message);
  }
});

/* ADD BUYER EMAIL COLUMN TO ORDERS
   "My Orders" now finds a buyer's orders by the email they signed in with,
   not by the phone number they paid with. Safe to run more than once. */
app.get("/add-buyer-email", async (req, res) => {
  try {
    await db.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_email VARCHAR(100)`);
    res.send("buyer_email column added to orders");
  } catch (err) {
    res.send(err.message);
  }
});

/* CREATE ORDER (AUTOMATICALLY COMPUTE COMMISSIONS / PAYOUT PARTS) */
app.post("/create-order", async (req, res) => {
  try {
    const { buyer_name, buyer_phone, buyer_email, delivery_location, seller_id, product_id, amount } = req.body;
    
    // Compute splitting fractions (15% commission fee)
    const rawAmt = parseFloat(amount);
    const commSplit = rawAmt * COMMISSION_RATE;
    const finalPayout = rawAmt - commSplit;
    const cleanEmail = buyer_email ? String(buyer_email).trim().toLowerCase() : null;

    await db.query(
      `INSERT INTO orders
      (buyer_name, buyer_phone, buyer_email, delivery_location, seller_id, product_id, amount, commission_amount, seller_payout, payout_status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [buyer_name, buyer_phone, cleanEmail, delivery_location, seller_id, product_id, rawAmt, commSplit, finalPayout, 'pending']
    );

    res.json({
      success: true,
      message: "Order created"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/mpesa-token", async (req, res) => {
  try {
    const auth = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString("base64");
    const response = await axios.get(
     "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
      { headers: { Authorization: `Basic ${auth}` } }
    );
    res.json({
      success: true,
      token: response.data.access_token
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* STK PUSH (ROBUSTLY PARSE INCOMING DATA KEYS AND ENFORCED STRICT TYPING) */
app.post("/stkpush", async (req, res) => {
  let createdOrderIds = [];
  try {
    const { fullname, phone, email, location, cart, amount } = req.body;
    
    if (!cart || cart.length === 0) {
      return res.status(400).json({ success: false, error: "Cart cannot be empty" });
    }

    // Check the M-Pesa settings BEFORE creating any orders, so a bad
    // configuration can't leave a pile of pending orders behind.
    // For Buy Goods (Till): BUSINESS_SHORTCODE = Head Office / store number,
    // TILL_NUMBER = the Till number customers pay to.
    if (!BUSINESS_SHORTCODE || !TILL_NUMBER || !PASSKEY || !CONSUMER_KEY || !CONSUMER_SECRET) {
      console.error("M-Pesa env vars missing:", {
        BUSINESS_SHORTCODE: !!BUSINESS_SHORTCODE,
        TILL_NUMBER: !!TILL_NUMBER,
        PASSKEY: !!PASSKEY,
        CONSUMER_KEY: !!CONSUMER_KEY,
        CONSUMER_SECRET: !!CONSUMER_SECRET
      });
      return res.status(500).json({
        success: false,
        error: "Payment is not configured on the server. Check BUSINESS_SHORTCODE, TILL_NUMBER, PASSKEY, CONSUMER_KEY and CONSUMER_SECRET."
      });
    }
    if (BUSINESS_SHORTCODE === "174379") {
      return res.status(500).json({
        success: false,
        error: "BUSINESS_SHORTCODE is still the sandbox value (174379). Set your live Head Office / store number."
      });
    }

    const formattedPhone = formatPhone(phone);
    if (!/^254[17]\d{8}$/.test(formattedPhone)) {
      return res.status(400).json({
        success: false,
        error: "Invalid phone number. Use a Safaricom number like 07XXXXXXXX or 2547XXXXXXXX."
      });
    }

    // Resolve the product + seller for EVERY item in the cart (not just the
    // first one), so a product and an event bought together both get an order.
    const resolvedItems = cart.map(item => ({
      item,
      productId: item.product_id || item.id || null,
      sellerId: item.seller_id || item.sellerId || null
    }));
    const unresolved = resolvedItems.find(r => !r.productId || !r.sellerId);
    if (unresolved) {
      return res.status(400).json({
        success: false,
        error: `Could not identify product/seller values for "${unresolved.item.name || "an item"}". ID: ${unresolved.productId}, Seller: ${unresolved.sellerId}`
      });
    }

    const rawAmt = parseFloat(amount);

    // Split the payment across the items: each item's own price x quantity,
    // and any delivery fee (what is left over) goes on the first non-event
    // item, because tickets are never delivered.
    const itemTotals = cart.map(i => (parseFloat(i.price) || 0) * (parseInt(i.quantity) || 1));
    const itemsSum = itemTotals.reduce((a, b) => a + b, 0);
    const deliveryFee = Math.max(0, rawAmt - itemsSum);
    let feeIndex = cart.findIndex(i => String(i.category || "").trim().toLowerCase() !== "events");
    if (feeIndex === -1) feeIndex = 0;

    // The buyer's sign-in email is what "My Orders" uses to find their orders
    const buyerEmail = email ? String(email).trim().toLowerCase() : null;

    // One order row per cart item, so the admin page lists every product and event
    const orderIds = [];
    for (let idx = 0; idx < resolvedItems.length; idx++) {
      // The delivery fee is on its own: the 15% commission and the seller's
      // share are worked out from the item price only.
      const feePart = idx === feeIndex ? Math.round(deliveryFee) : 0;
      const itemPart = Math.round(itemTotals[idx]);
      const rowAmt = itemPart + feePart;
      const commSplit = itemPart * COMMISSION_RATE;
      const finalPayout = itemPart - commSplit;
      const orderResult = await db.query(
        `
        INSERT INTO orders
        (buyer_name, buyer_phone, buyer_email, delivery_location, seller_id, product_id, amount, commission_amount, seller_payout, payout_status, delivery_fee)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING id
        `,
        [fullname, phone, buyerEmail, location, resolvedItems[idx].sellerId, resolvedItems[idx].productId, rowAmt, commSplit, finalPayout, 'pending', feePart]
      );
      orderIds.push(orderResult.rows[0].id);
    }

    // The first order id is what the waiting page tracks; the callback
    // receives all of them so every row is marked paid/failed together.
    const orderId = orderIds[0];
    createdOrderIds = orderIds;
    console.log("Orders Created:", orderIds.join(","));

    // All items of this one payment share a group, so the admin page and the
    // receipt treat them as a single payment.
    await db.query(`UPDATE orders SET payment_group=$1 WHERE id = ANY($2::int[])`, [orderId, orderIds]);

    const auth = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString("base64");
    const tokenResponse = await axios.get(
      "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
      { headers: { Authorization: `Basic ${auth}` } }
    );

    const token = tokenResponse.data.access_token;
    const timestamp = darajaTimestamp();
    const password = Buffer.from(BUSINESS_SHORTCODE + PASSKEY + timestamp).toString("base64");

    console.log("STK request -> BusinessShortCode:", BUSINESS_SHORTCODE, "| PartyB (Till):", TILL_NUMBER, "| Phone:", formattedPhone);

    const response = await axios.post(
      "https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest",
      {
        BusinessShortCode: BUSINESS_SHORTCODE,
        Password: password,
        Timestamp: timestamp,
        TransactionType: "CustomerBuyGoodsOnline",
        Amount: Math.round(rawAmt),
        PartyA: formattedPhone,
        PartyB: TILL_NUMBER,
        PhoneNumber: formattedPhone,
        // Passing the orderId as a query parameter guarantees we update the right record on return
        CallBackURL: `https://campusduka-api.onrender.com/mpesa-callback?orderId=${orderIds.join(",")}`,
        AccountReference: `ORDER_${orderId}`,
        TransactionDesc: "CampusDuka Order"
      },
      { headers: { Authorization: `Bearer ${token}` } }
    );

    await db.query(
      `UPDATE orders SET checkout_request_id=$1 WHERE id = ANY($2::int[])`,
      [response.data.CheckoutRequestID, orderIds]
    );

    res.json({
      orderId,
      ResponseCode: response.data.ResponseCode,
      CustomerMessage: response.data.CustomerMessage,
      ResponseDescription: response.data.ResponseDescription,
      CheckoutRequestID: response.data.CheckoutRequestID
    });
  } catch (err) {
    // The payment prompt never reached the customer, so none of these orders count
    if (createdOrderIds.length > 0) {
      await db.query(
        `UPDATE orders SET payment_status='failed', failure_reason=$2 WHERE id = ANY($1::int[]) AND payment_status <> 'paid'`,
        [createdOrderIds, "Payment request could not be sent"]
      ).catch(() => {});
    }
    console.error("STK Push Failure context:", err.response ? err.response.data : err.message);
    res.status(500).json({
      success: false,
      error: err.message,
      details: err.response ? err.response.data : null
    });
  }
});

/* SECURE MPESA CALLBACK
   Only a successful M-Pesa result marks an order as paid (and saves the real
   M-Pesa code). A cancelled, timed-out or failed prompt marks it failed, and
   failed orders are never counted anywhere. */
app.post("/mpesa-callback", async (req, res) => {
  console.log("CALLBACK RECEIVED");
  try {
    const callback = req.body.Body.stkCallback;
    const { orderId } = req.query; // Capturing from the dynamic query string URL parameter

    if (!orderId) {
      console.log("Warning: Callback received with no associated orderId URL param!");
      return res.status(400).json({ error: "Missing orderId" });
    }

    // orderId can be one id or several, e.g. "12,13" when a product and an
    // event were paid for together
    const orderIdList = String(orderId).split(",").map(n => parseInt(n, 10)).filter(Number.isInteger);

    if (callback.ResultCode === 0) {
      const details = readCallbackDetails(callback);
      await db.query(
        `UPDATE orders
         SET payment_status='paid', mpesa_receipt=$2, paid_at=NOW(), receipt_token=$3, failure_reason=NULL
         WHERE id = ANY($1::int[]) AND payment_status <> 'paid'`,
        [orderIdList, details.receipt, makeReceiptToken()]
      );
      console.log(`Orders ${orderIdList.join(",")} marked as PAID (M-Pesa ${details.receipt})`);
    } else {
      await db.query(
        `UPDATE orders SET payment_status='failed', failure_reason=$2
         WHERE id = ANY($1::int[]) AND payment_status <> 'paid'`,
        [orderIdList, String(callback.ResultDesc || "Payment not completed").substring(0, 200)]
      );
      console.log(`Orders ${orderIdList.join(",")} marked as FAILED (${callback.ResultCode})`);
    }

    res.status(200).json({
      ResultCode: 0,
      ResultDesc: "Accepted"
    });
  } catch (err) {
    console.error("Callback error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/orders", async (req, res) => {
  try {
    const result = await db.query(
      `SELECT
        orders.*,
        products.name AS product_name,
        products.images AS product_images,
        products.price AS product_price,
        products.category AS product_category
      FROM orders
      LEFT JOIN products ON orders.product_id = products.id
      ORDER BY orders.id DESC`
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.put("/update-delivery-status/:id", async (req, res) => {
  try {
    // Same three statuses as the My Orders page: Pending, In Transit, Delivered
    const wanted = String((req.body && req.body.status) || "").trim().toLowerCase().replace(/[-_]/g, " ");
    const allowed = { "pending": "Pending", "in transit": "In Transit", "delivered": "Delivered" };
    const status = allowed[wanted];
    if (!status) {
      return res.status(400).json({ success: false, error: "Status must be Pending, In Transit or Delivered" });
    }
    await db.query(
      `UPDATE orders SET delivery_status=$1 WHERE id=$2`,
      [status, req.params.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* ORDERS FOR ONE BUYER, FOUND BY THE EMAIL THEY SIGNED IN WITH
   (used by My Orders — independent of the phone number used to pay) */
app.get("/orders/by-email/:email", async (req, res) => {
  try {
    const result = await db.query(
      `SELECT
        orders.*,
        products.name AS product_name,
        products.images AS product_images,
        products.price AS product_price,
        sellers.name AS seller_name,
        sellers.phone AS seller_phone_number
      FROM orders
      LEFT JOIN products ON orders.product_id = products.id
      LEFT JOIN sellers ON orders.seller_id = sellers.id
      WHERE LOWER(orders.buyer_email) = LOWER($1)
      ORDER BY orders.id DESC`,
      [String(req.params.email).trim()]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/orders/:phone", async (req, res) => {
  try {
    const result = await db.query(
      `SELECT
        orders.*,
        products.name AS product_name,
        products.images AS product_images,
        products.price AS product_price,
        sellers.name AS seller_name,
        sellers.phone AS seller_phone_number
      FROM orders
      LEFT JOIN products ON orders.product_id = products.id
      LEFT JOIN sellers ON orders.seller_id = sellers.id
      WHERE orders.buyer_phone = $1
      ORDER BY orders.id DESC`,
      [req.params.phone]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.delete("/delete-order/:id", async (req, res) => {
  try {
    const order = await db.query("SELECT * FROM orders WHERE id=$1", [req.params.id]);
    if (order.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Order not found"
      });
    }
    // FIX: the admin dropdown sends "Delivered" (capital D), but this was
    // comparing against a strict lowercase "delivered" — they never matched,
    // so delete failed on every order, even ones correctly marked delivered.
    if ((order.rows[0].delivery_status || "").toLowerCase() !== "delivered") {
      return res.status(400).json({
        success: false,
        message: "Only delivered orders can be deleted"
      });
    }
    await db.query("DELETE FROM orders WHERE id=$1", [req.params.id]);
    res.json({
      success: true,
      message: "Order deleted successfully"
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/test-cloudinary", async (req, res) => {
  try {
    const result = await cloudinary.api.ping();
    res.json({
      success: true,
      result
    });
  } catch (err) {
    res.json({
      success: false,
      error: err.message
    });
  }
});

app.post("/upload-image", upload.single("image"), async (req, res) => {
  try {
    const result = await cloudinary.uploader.upload(
      `data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}`
    );
    res.json({
      success: true,
      url: result.secure_url
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    }); 
  }
});

app.get("/rejected-products", async (req, res) => {
  try {
    const products = await db.query(
      `SELECT
        products.*,
        sellers.name AS seller_name,
        sellers.email AS seller_email
      FROM products
      LEFT JOIN sellers ON products.seller_id=sellers.id
      WHERE status='rejected'
      ORDER BY products.id DESC`
    );
    res.json(products.rows);
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/seller-details/:id", async (req, res) => {
  try {
    const seller = await db.query("SELECT * FROM sellers WHERE id=$1", [req.params.id]);
    const products = await db.query(
      `SELECT * FROM products WHERE seller_id=$1 ORDER BY id DESC`,
      [req.params.id]
    );
    const orders = await db.query(
      `SELECT * FROM orders WHERE seller_id=$1 ORDER BY id DESC`,
      [req.params.id]
    );
    res.json({
      seller: seller.rows[0],
      products: products.rows,
      orders: orders.rows
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/test-upload", (req, res) => {
  res.send("UPLOAD ROUTE WORKING");
});

app.get("/add-seller-model", async (req, res) => {
  try {
    await db.query(`ALTER TABLE sellers ADD COLUMN IF NOT EXISTS seller_type VARCHAR(20)`);
    await db.query(`ALTER TABLE sellers ADD COLUMN IF NOT EXISTS business_model VARCHAR(20)`);
    res.send("seller_type and business_model added");
  } catch (err) {
    res.send(err.message);
  }
});

app.get("/upgrade-subscriptions", async (req, res) => {
  try {
    await db.query(`ALTER TABLE sellers ADD COLUMN IF NOT EXISTS subscription_plan VARCHAR(20) DEFAULT 'free'`);
    await db.query(`ALTER TABLE sellers ADD COLUMN IF NOT EXISTS uploads_used INTEGER DEFAULT 0`);
    await db.query(`ALTER TABLE sellers ADD COLUMN IF NOT EXISTS subscription_expiry DATE`);
    res.send("Subscription columns added");
  } catch (err) {
    res.send(err.message);
  }
});

app.put("/upgrade-plan/:seller_id", async (req, res) => {
  try {
    const seller_id = req.params.seller_id;
    const { plan } = req.body;
    let expiry = new Date();
    expiry.setDate(expiry.getDate() + 30);

    await db.query(
      `UPDATE sellers SET subscription_plan=$1, subscription_expiry=$2 WHERE id=$3`,
      [plan, expiry, seller_id]
    );
    res.json({
      success: true,
      message: `Plan upgraded to ${plan}`
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/add-featured", async (req, res) => {
  try {
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS featured BOOLEAN DEFAULT FALSE`);
    res.send("Featured column added");
  } catch (err) {
    res.send(err.message);
  }
});

/* SUBMIT FEEDBACK */
app.post("/feedback", async (req, res) => {
  try {
    const { user_type, name, email, message, phone, topic } = req.body;
    await db.query(
      `INSERT INTO feedback (user_type, name, email, message, phone, topic) VALUES ($1, $2, $3, $4, $5, $6)`,
      [user_type, name, email, message, phone || null, topic || null]
    );
    res.json({ success: true, message: "Thank you for your feedback!" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* GET ALL FEEDBACKS */
app.get("/all-feedback", async (req, res) => {
  try {
    const result = await db.query("SELECT * FROM feedback ORDER BY id DESC");
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* SETTLE PAYOUT */
app.put("/payout-seller/:order_id", async (req, res) => {
  try {
    await db.query(
      `UPDATE orders SET payout_status = 'paid_to_seller' WHERE id = $1`,
      [req.params.order_id]
    );
    res.json({ success: true, message: "Payout updated successfully!" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* REQUEST PRODUCT FEATURE / BOOST (With KES 50 Per Day Rate calculation logic) */
app.put("/feature-product/:id", async (req, res) => {
  try {
    const productId = req.params.id;
    
    // Fallback safely to 1 day if 'days' is missing from request body
    const days = parseInt(req.body.days) || 1; 
    const DAILY_RATE = 50;
    const totalCost = days * DAILY_RATE;

    // Persist to PostgreSQL Database
    const result = await db.query(
      `UPDATE products 
       SET featured = true, featured_days = $1, ad_charge = $2 
       WHERE id = $3 
       RETURNING id, name, featured, featured_days, ad_charge`,
      [days, totalCost, productId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Product listing not found"
      });
    }

    const updatedProduct = result.rows[0];

    res.json({
      success: true,
      message: "Product successfully scheduled for home page promotion!",
      productId: updatedProduct.id,
      name: updatedProduct.name,
      featured: updatedProduct.featured,
      days_promoted: updatedProduct.featured_days,
      total_cost: updatedProduct.ad_charge,
      payment_terms: `Payment of KES ${totalCost} will be deducted from your payout balance.`
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* STK PUSH SUBSCRIPTION */
app.post("/stkpush-subscription", async (req, res) => {
  try {
    const { seller_id, phone, plan } = req.body;
    const formattedPhone = formatPhone(phone);

    // The price comes from the server, never from the page
    const planKey = String(plan || "").trim().toLowerCase();
    const price = PLAN_PRICES[planKey];
    if (!price) {
      return res.status(400).json({
        success: false,
        error: "Unknown plan. Choose copper, bronze or gold."
      });
    }

    if (!BUSINESS_SHORTCODE || !TILL_NUMBER || !PASSKEY || !CONSUMER_KEY || !CONSUMER_SECRET) {
      return res.status(500).json({
        success: false,
        error: "Payment is not configured on the server. Check BUSINESS_SHORTCODE, TILL_NUMBER, PASSKEY, CONSUMER_KEY and CONSUMER_SECRET."
      });
    }

    const auth = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString("base64");
    const tokenResponse = await axios.get(
      "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
      { headers: { Authorization: `Basic ${auth}` } }
    );

    const token = tokenResponse.data.access_token;
    const timestamp = darajaTimestamp();
    const password = Buffer.from(BUSINESS_SHORTCODE + PASSKEY + timestamp).toString("base64");

    const payment = await db.query(
      `
      INSERT INTO subscription_payments (seller_id, plan, amount, checkout_request_id, status, phone)
      VALUES ($1, $2, $3, 'pending', 'pending', $4)
      RETURNING id
      `,
      [seller_id, planKey, price, formattedPhone]
    );

    const response = await axios.post(
      "https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest",
      {
        BusinessShortCode: BUSINESS_SHORTCODE,
        Password: password,
        Timestamp: timestamp,
        TransactionType: "CustomerBuyGoodsOnline",
        Amount: price,
        PartyA: formattedPhone,
        PartyB: TILL_NUMBER,
        PhoneNumber: formattedPhone,
        CallBackURL: "https://campusduka-api.onrender.com/subscription-callback",
        AccountReference: `SELLER_${seller_id}`,
        TransactionDesc: `${plan} Subscription`
      },
      { headers: { Authorization: `Bearer ${token}` } }
    );

    console.log("STK Response:", response.data);
    await db.query(
      `UPDATE subscription_payments SET checkout_request_id=$1 WHERE id=$2`,
      [response.data.CheckoutRequestID, payment.rows[0].id]
    );

    res.json({
      success: true,
      seller_id,
      plan,
      CheckoutRequestID: response.data.CheckoutRequestID,
      CustomerMessage: response.data.CustomerMessage
    });
  } catch (err) {
    console.error("Subscription STK Failure context:", err.response ? err.response.data : err.message);
    res.status(500).json({
      success: false,
      error: err.message,
      details: err.response ? err.response.data : null
    });
  }
});

app.get("/create-subscription-payments", async (req, res) => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS subscription_payments(
        id SERIAL PRIMARY KEY,
        seller_id INTEGER,
        plan VARCHAR(20),
        amount INTEGER,
        checkout_request_id TEXT,
        status VARCHAR(20) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    res.send("Subscription payments table created");
  } catch (err) {
    res.send(err.message);
  }
});

app.post("/subscription-callback", async (req, res) => {
  try {
    console.log("SUBSCRIPTION CALLBACK RECEIVED");

    const callback = req.body.Body.stkCallback;
    const checkoutRequestID = callback.CheckoutRequestID;

    const payment = await db.query(
      `SELECT * FROM subscription_payments WHERE checkout_request_id=$1`,
      [checkoutRequestID]
    );

    if (payment.rows.length > 0 && payment.rows[0].status !== "paid") {
      if (callback.ResultCode === 0) {
        // Real payment received: save the M-Pesa code and upgrade the seller
        const details = readCallbackDetails(callback);
        const seller_id = payment.rows[0].seller_id;
        const plan = payment.rows[0].plan;
        let expiry = new Date();
        expiry.setDate(expiry.getDate() + 30);

        await db.query(
          `UPDATE sellers SET subscription_plan=$1, subscription_expiry=$2, uploads_used=0 WHERE id=$3`,
          [plan, expiry, seller_id]
        );

        await db.query(
          `UPDATE subscription_payments
           SET status='paid', mpesa_receipt=$2, paid_at=NOW(), receipt_token=$3
           WHERE checkout_request_id=$1`,
          [checkoutRequestID, details.receipt, makeReceiptToken()]
        );
        console.log("Seller upgraded.");
      } else {
        // Cancelled or failed: never counted
        await db.query(
          `UPDATE subscription_payments SET status='failed', failure_reason=$2 WHERE checkout_request_id=$1`,
          [checkoutRequestID, String(callback.ResultDesc || "Payment not completed").substring(0, 200)]
        );
      }
    }

    res.status(200).json({
      ResultCode: 0,
      ResultDesc: "Accepted"
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

app.get("/subscription-status/:checkoutId", async (req, res) => {
  try {
    const payment = await db.query(
      `SELECT status, mpesa_receipt, receipt_token FROM subscription_payments WHERE checkout_request_id=$1`,
      [req.params.checkoutId]
    );
    if (payment.rows.length === 0) {
      return res.json({
        success: false,
        status: "not_found"
      });
    }
    const row = payment.rows[0];
    res.json({
      success: true,
      status: row.status,
      mpesa_receipt: row.mpesa_receipt || null,
      receipt_url: (row.status === "paid" && row.receipt_token) ? `${API_PUBLIC_URL}/receipt/${row.receipt_token}` : null
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/* UNFEATURE PRODUCT (remove from home page Featured Deals) */
app.put("/unfeature-product/:id", async (req, res) => {
  try {
    const result = await db.query(
      `UPDATE products SET featured = false WHERE id = $1 RETURNING id, name, featured`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Product listing not found" });
    }
    res.json({ success: true, message: "Product removed from featured deals", product: result.rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* =====================================================================
   SELLER FEATURE REQUESTS (seller asks to be featured, admin approves)
   ===================================================================== */

/* One-time setup: creates the feature_requests table */
app.get("/create-feature-requests", async (req, res) => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS feature_requests(
        id SERIAL PRIMARY KEY,
        product_id INTEGER,
        seller_id INTEGER,
        requested_days INTEGER DEFAULT 1,
        status VARCHAR(20) DEFAULT 'pending',
        seller_note TEXT,
        admin_note TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    // Also covers sellers who already had this table created before
    // seller_note existed.
    await db.query(`ALTER TABLE feature_requests ADD COLUMN IF NOT EXISTS seller_note TEXT`);
    res.send("feature_requests table created");
  } catch (err) {
    res.send(err.message);
  }
});

/* Seller sends a request to be featured on the home page */
app.post("/request-feature", async (req, res) => {
  try {
    const { product_id, seller_id, requested_days, seller_note } = req.body;
    await db.query(
      `INSERT INTO feature_requests (product_id, seller_id, requested_days, status, seller_note)
       VALUES ($1, $2, $3, 'pending', $4)`,
      [product_id, seller_id, parseInt(requested_days) || 1, seller_note || null]
    );
    res.json({ success: true, message: "Feature request sent to admin for review" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Seller: see the status of every request they've sent (pending/approved/rejected) */
app.get("/seller-feature-requests/:seller_id", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        feature_requests.*,
        products.name AS product_name,
        products.price AS product_price
      FROM feature_requests
      LEFT JOIN products ON feature_requests.product_id = products.id
      WHERE feature_requests.seller_id = $1
      ORDER BY feature_requests.id DESC
    `, [req.params.seller_id]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Admin: list pending requests, with product + seller details attached */
app.get("/feature-requests", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        feature_requests.*,
        products.name AS product_name,
        products.price AS product_price,
        products.category AS product_category,
        sellers.name AS seller_name,
        sellers.email AS seller_email,
        sellers.phone AS seller_phone
      FROM feature_requests
      LEFT JOIN products ON feature_requests.product_id = products.id
      LEFT JOIN sellers ON feature_requests.seller_id = sellers.id
      WHERE feature_requests.status = 'pending'
      ORDER BY feature_requests.id DESC
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Admin approves a request: features the product for the requested days */
app.put("/approve-feature-request/:id", async (req, res) => {
  try {
    const request = await db.query(`SELECT * FROM feature_requests WHERE id=$1`, [req.params.id]);
    if (request.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Request not found" });
    }
    const { product_id, requested_days } = request.rows[0];
    const DAILY_RATE = 50;
    const totalCost = (requested_days || 1) * DAILY_RATE;

    await db.query(
      `UPDATE products SET featured = true, featured_days = $1, ad_charge = $2 WHERE id = $3`,
      [requested_days || 1, totalCost, product_id]
    );
    await db.query(`UPDATE feature_requests SET status='approved' WHERE id=$1`, [req.params.id]);

    res.json({ success: true, message: "Request approved — product is now featured on the home page" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Admin rejects a request */
app.put("/reject-feature-request/:id", async (req, res) => {
  try {
    const { reason } = req.body;
    await db.query(
      `UPDATE feature_requests SET status='rejected', admin_note=$1 WHERE id=$2`,
      [reason || null, req.params.id]
    );
    res.json({ success: true, message: "Request rejected" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* =====================================================================
   HOMEPAGE ADS
   ===================================================================== */

/* One-time setup: creates the ads table */
app.get("/create-ads", async (req, res) => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS ads(
        id SERIAL PRIMARY KEY,
        title TEXT,
        description TEXT,
        cta_text VARCHAR(50) DEFAULT 'Learn More',
        cta_link TEXT,
        placement VARCHAR(20) DEFAULT 'top',
        active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    res.send("ads table created");
  } catch (err) {
    res.send(err.message);
  }
});

/* Public: homepage fetches only active ads */
app.get("/ads", async (req, res) => {
  try {
    const result = await db.query(`SELECT * FROM ads WHERE active = true ORDER BY id DESC`);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Admin: sees every ad, active or not */
app.get("/all-ads", async (req, res) => {
  try {
    const result = await db.query(`SELECT * FROM ads ORDER BY id DESC`);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/add-ad", async (req, res) => {
  try {
    const { title, description, cta_text, cta_link, placement, image_url } = req.body;
    await db.query(
      `INSERT INTO ads (title, description, cta_text, cta_link, placement, image_url, active)
       VALUES ($1, $2, $3, $4, $5, $6, true)`,
      [title, description, cta_text || 'Learn More', cta_link, placement || 'top', image_url || null]
    );
    res.json({ success: true, message: "Ad added" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put("/toggle-ad/:id", async (req, res) => {
  try {
    const result = await db.query(
      `UPDATE ads SET active = NOT active WHERE id = $1 RETURNING id, active`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Ad not found" });
    }
    res.json({ success: true, active: result.rows[0].active });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/delete-ad/:id", async (req, res) => {
  try {
    await db.query(`DELETE FROM ads WHERE id=$1`, [req.params.id]);
    res.json({ success: true, message: "Ad deleted" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* =====================================================================
   REVENUE SUMMARY (products & food combined, events separate,
   subscriptions from real payments, and money owed to sellers)
   ===================================================================== */
app.get("/admin/revenue-summary", async (req, res) => {
  try {
    // Products & food revenue vs events revenue, split by category on the
    // joined product. Anything not categorised "Events" counts as products/food.
    const salesResult = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN p.category IS DISTINCT FROM 'Events' THEN o.amount ELSE 0 END), 0) AS products_gross,
        COALESCE(SUM(CASE WHEN p.category IS DISTINCT FROM 'Events' THEN o.commission_amount ELSE 0 END), 0) AS products_commission,
        COALESCE(SUM(CASE WHEN p.category = 'Events' THEN o.amount ELSE 0 END), 0) AS events_gross,
        COALESCE(SUM(CASE WHEN p.category = 'Events' THEN o.commission_amount ELSE 0 END), 0) AS events_commission,
        COALESCE(SUM(CASE WHEN o.payout_status = 'pending' THEN o.seller_payout ELSE 0 END), 0) AS payouts_owed
      FROM orders o
      LEFT JOIN products p ON o.product_id = p.id
      WHERE o.payment_status = 'paid'
    `);

    // Subscription revenue: only what has actually been paid, from the real
    // payments table — not guessed per-plan prices.
    const subsResult = await db.query(`
      SELECT COALESCE(SUM(amount), 0) AS subscriptions_total
      FROM subscription_payments
      WHERE status = 'paid'
    `);

    res.json({
      success: true,
      products_gross: parseFloat(salesResult.rows[0].products_gross),
      products_commission: parseFloat(salesResult.rows[0].products_commission), 
      events_gross: parseFloat(salesResult.rows[0].events_gross),
      events_commission: parseFloat(salesResult.rows[0].events_commission),
      payouts_owed: parseFloat(salesResult.rows[0].payouts_owed),
      subscriptions_total: parseFloat(subsResult.rows[0].subscriptions_total)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* =====================================================================
   PAYMENTS, RECEIPTS AND SELLER PAYOUTS
   Everything here counts REAL payments only: an order or subscription is
   counted when M-Pesa confirmed the payment. Cancelled, timed-out and failed
   requests are never included.
   ===================================================================== */

/* Admin: every real payment, with where each shilling went */
app.get("/admin/payments", async (req, res) => {
  try {
    const orders = await db.query(`
      SELECT o.id, o.payment_group, o.buyer_name, o.buyer_phone, o.buyer_email, o.amount,
             o.commission_amount, o.seller_payout, o.delivery_fee,
             o.mpesa_receipt, o.paid_at, o.created_at, o.receipt_token,
             p.name AS product_name, p.category AS category, s.name AS seller_name
      FROM orders o
      LEFT JOIN products p ON o.product_id = p.id
      LEFT JOIN sellers s ON o.seller_id = s.id
      WHERE o.payment_status = 'paid'
      ORDER BY o.id DESC
    `);

    // items paid together in one M-Pesa payment are one row
    const groups = {};
    const ordered = [];
    orders.rows.forEach(o => {
      const key = o.payment_group != null ? "g" + o.payment_group : "o" + o.id;
      if (!groups[key]) {
        groups[key] = {
          date: o.paid_at || o.created_at,
          paid_by: o.buyer_name || "Buyer",
          phone: o.buyer_phone || "",
          contact: o.buyer_phone || o.buyer_email || "",
          items: [],
          amount: 0, sellers: 0, commission: 0, delivery: 0,
          hasProducts: false, hasEvents: false,
          mpesa_receipt: o.mpesa_receipt || null,
          receipt_token: o.receipt_token || null
        };
        ordered.push(groups[key]);
      }
      const g = groups[key];
      const isEvent = isEventCategory(o.category);
      if (isEvent) g.hasEvents = true; else g.hasProducts = true;
      g.items.push((o.product_name || "Item") + (o.seller_name ? " (" + o.seller_name + ")" : ""));
      g.amount += Number(o.amount || 0);
      g.sellers += Number(o.seller_payout || 0);
      g.commission += Number(o.commission_amount || 0);
      g.delivery += Number(o.delivery_fee || 0);
    });

    const subs = await db.query(`
      SELECT sp.*, s.name AS seller_name, s.phone AS seller_phone, s.email AS seller_email
      FROM subscription_payments sp
      LEFT JOIN sellers s ON sp.seller_id = s.id
      WHERE sp.status = 'paid'
      ORDER BY sp.id DESC
    `);

    const payments = ordered.map(g => ({
      kind: "purchase",
      date: g.date,
      paid_by: g.paid_by,
      contact: g.contact,
      phone: g.phone,
      description: g.items.join(", "),
      amount: g.amount,
      breakdown: { sellers: g.sellers, commission: g.commission, delivery: g.delivery, subscription: 0 },
      mpesa_receipt: g.mpesa_receipt,
      receipt_url: (g.hasProducts && g.receipt_token) ? `${API_PUBLIC_URL}/receipt/${g.receipt_token}` : null,
      ticket_url: (g.hasEvents && g.receipt_token) ? `${API_PUBLIC_URL}/ticket/${g.receipt_token}` : null
    })).concat(subs.rows.map(r => ({
      kind: "subscription",
      date: r.paid_at || r.created_at,
      paid_by: r.seller_name || ("Seller #" + r.seller_id),
      contact: r.seller_phone || r.phone || r.seller_email || "",
      phone: r.seller_phone || r.phone || "",
      description: String(r.plan || "") + " plan",
      amount: Number(r.amount || 0),
      breakdown: { sellers: 0, commission: 0, delivery: 0, subscription: Number(r.amount || 0) },
      mpesa_receipt: r.mpesa_receipt || null,
      receipt_url: r.receipt_token ? `${API_PUBLIC_URL}/receipt/${r.receipt_token}` : null,
      ticket_url: null
    })));

    payments.sort((a, b) => new Date(b.date) - new Date(a.date));

    const sum = (key) => payments.reduce((n, p) => n + Number(p.breakdown[key] || 0), 0);

    res.json({
      success: true,
      total_received: payments.reduce((n, p) => n + p.amount, 0),
      sellers_total: sum("sellers"),
      commission_total: sum("commission"),
      delivery_total: sum("delivery"),
      subscriptions_total: sum("subscription"),
      payments
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* A buyer's page can ask whether an order is paid and get its receipt link */
app.get("/order-receipt/:orderId", async (req, res) => {
  try {
    const result = await db.query(
      `SELECT payment_status, mpesa_receipt, receipt_token FROM orders WHERE id=$1`,
      [req.params.orderId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const row = result.rows[0];
    res.json({
      success: true,
      status: row.payment_status,
      paid: row.payment_status === "paid",
      mpesa_receipt: row.mpesa_receipt || null,
      receipt_url: (row.payment_status === "paid" && row.receipt_token) ? `${API_PUBLIC_URL}/receipt/${row.receipt_token}` : null
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* The purchase receipt: a printable page, opened with the private receipt link.
   Event tickets are on their own page (/ticket/...), so this one only lists
   products and the delivery fee. */
app.get("/receipt/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "");

    const purchase = await db.query(`
      SELECT o.*, p.name AS product_name, p.category AS category, s.name AS seller_name
      FROM orders o
      LEFT JOIN products p ON o.product_id = p.id
      LEFT JOIN sellers s ON o.seller_id = s.id
      WHERE o.receipt_token = $1 AND o.payment_status = 'paid'
      ORDER BY o.id
    `, [token]);

    if (purchase.rows.length > 0) {
      const productRows = purchase.rows.filter(o => !isEventCategory(o.category));
      if (productRows.length === 0) return res.redirect("/ticket/" + token);
      const hasEvents = productRows.length < purchase.rows.length;
      const first = productRows[0];

      const lines = productRows.map(o => ({
        label: o.product_name || "Item",
        sub: o.seller_name ? "Sold by " + o.seller_name : "",
        amount: Number(o.amount || 0) - Number(o.delivery_fee || 0)
      }));
      const delivery = productRows.reduce((n, o) => n + Number(o.delivery_fee || 0), 0);
      if (delivery > 0) lines.push({ label: "Delivery fee", sub: "", amount: delivery });

      return res.send(receiptPage({
        heading: "Payment receipt",
        number: "CD-" + String(first.id).padStart(6, "0"),
        mpesa: first.mpesa_receipt,
        date: first.paid_at || first.created_at,
        rows: [
          ["Paid by", first.buyer_name],
          ["Phone", maskPhone(first.buyer_phone)],
          ["Delivery location", first.delivery_location]
        ],
        lines,
        total: productRows.reduce((n, o) => n + Number(o.amount || 0), 0),
        note: hasEvents ? `Event tickets paid for in the same payment are on a separate ticket: <a href="${escHtml(API_PUBLIC_URL + "/ticket/" + token)}">open the ticket</a>.` : ""
      }));
    }

    const subscription = await db.query(`
      SELECT sp.*, s.name AS seller_name
      FROM subscription_payments sp
      LEFT JOIN sellers s ON sp.seller_id = s.id
      WHERE sp.receipt_token = $1 AND sp.status = 'paid'
    `, [token]);

    if (subscription.rows.length > 0) {
      const r = subscription.rows[0];
      const planName = String(r.plan || "").charAt(0).toUpperCase() + String(r.plan || "").slice(1);
      return res.send(receiptPage({
        heading: "Subscription receipt",
        number: "CDS-" + String(r.id).padStart(6, "0"),
        mpesa: r.mpesa_receipt,
        date: r.paid_at || r.created_at,
        rows: [
          ["Seller", r.seller_name],
          ["Phone", maskPhone(r.phone)]
        ],
        lines: [{ label: planName + " plan (30 days)", sub: "", amount: r.amount }],
        total: r.amount
      }));
    }

    res.status(404).send("<p style='font-family:Arial;padding:24px'>Receipt not found.</p>");
  } catch (err) {
    res.status(500).send("<p style='font-family:Arial;padding:24px'>Could not load this receipt.</p>");
  }
});

/* The event ticket: its own page, made to be sent to the buyer's phone */
app.get("/ticket/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "");
    const result = await db.query(`
      SELECT o.*, p.name AS product_name, p.category AS category, p.price AS unit_price
      FROM orders o
      LEFT JOIN products p ON o.product_id = p.id
      WHERE o.receipt_token = $1 AND o.payment_status = 'paid'
      ORDER BY o.id
    `, [token]);

    const eventRows = result.rows.filter(o => isEventCategory(o.category));
    if (eventRows.length === 0) {
      return res.status(404).send("<p style='font-family:Arial;padding:24px'>Ticket not found.</p>");
    }
    const first = eventRows[0];

    res.send(ticketPage({
      number: "TKT-" + String(first.id).padStart(6, "0"),
      holder: first.buyer_name || "Ticket holder",
      phone: maskPhone(first.buyer_phone),
      mpesa: first.mpesa_receipt,
      date: first.paid_at || first.created_at,
      events: eventRows.map(o => {
        const unit = Number(o.unit_price || 0);
        return {
          name: o.product_name || "Event",
          sub: "",
          qty: unit > 0 ? Math.max(1, Math.round(Number(o.amount || 0) / unit)) : 1,
          amount: Number(o.amount || 0)
        };
      }),
      total: eventRows.reduce((n, o) => n + Number(o.amount || 0), 0)
    }));
  } catch (err) {
    res.status(500).send("<p style='font-family:Arial;padding:24px'>Could not load this ticket.</p>");
  }
});

/* Admin: what each seller is owed. Only PAID orders that have not been
   transferred yet count, less any featured-listing fees still owed. */
app.get("/admin/seller-balances", async (req, res) => {
  try {
    const sellers = await db.query(`SELECT id, name, email, phone FROM sellers ORDER BY id DESC`);
    const pending = await db.query(`
      SELECT seller_id, COUNT(*)::int AS pending_orders, COALESCE(SUM(seller_payout), 0) AS pending_gross
      FROM orders
      WHERE payment_status = 'paid' AND payout_status = 'pending'
      GROUP BY seller_id
    `);
    const fees = await db.query(`SELECT seller_id, COALESCE(SUM(ad_charge), 0) AS fees FROM products GROUP BY seller_id`);
    const done = await db.query(`
      SELECT seller_id, COALESCE(SUM(featured_deduction), 0) AS deducted, COALESCE(SUM(net_amount), 0) AS sent
      FROM seller_transfers GROUP BY seller_id
    `);

    const byId = (rows) => { const m = {}; rows.forEach(r => { m[String(r.seller_id)] = r; }); return m; };
    const pendingMap = byId(pending.rows), feeMap = byId(fees.rows), doneMap = byId(done.rows);

    const list = sellers.rows.map(s => {
      const pend = pendingMap[String(s.id)] || {};
      const pendingGross = parseFloat(pend.pending_gross || 0);
      const feesTotal = parseFloat((feeMap[String(s.id)] || {}).fees || 0);
      const dn = doneMap[String(s.id)] || {};
      const outstanding = Math.max(0, feesTotal - parseFloat(dn.deducted || 0));
      const deduction = Math.min(outstanding, pendingGross);
      return {
        id: s.id,
        name: s.name,
        email: s.email,
        phone: s.phone,
        pending_orders: pend.pending_orders || 0,
        pending_gross: pendingGross,
        outstanding_fees: outstanding,
        deduction,
        net_to_transfer: pendingGross - deduction,
        total_sent: parseFloat(dn.sent || 0)
      };
    });

    const transfers = await db.query(`
      SELECT t.*, s.name AS seller_name
      FROM seller_transfers t
      LEFT JOIN sellers s ON t.seller_id = s.id
      ORDER BY t.id DESC LIMIT 100
    `);

    res.json({ success: true, sellers: list, transfers: transfers.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Admin: record a payout to a seller's portal (marks their paid orders as paid out) */
app.post("/admin/transfer-to-seller/:id", async (req, res) => {
  try {
    const sellerId = parseInt(req.params.id, 10);
    const note = String((req.body && req.body.note) || "").substring(0, 300);

    const seller = await db.query(`SELECT id, name FROM sellers WHERE id=$1`, [sellerId]);
    if (seller.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Seller not found" });
    }

    const orders = await db.query(
      `SELECT id, seller_payout FROM orders WHERE seller_id=$1 AND payment_status='paid' AND payout_status='pending'`,
      [sellerId]
    );
    if (orders.rows.length === 0) {
      return res.json({ success: false, message: "This seller has no paid orders waiting to be transferred." });
    }

    const gross = orders.rows.reduce((n, o) => n + parseFloat(o.seller_payout || 0), 0);
    const feesRow = await db.query(`SELECT COALESCE(SUM(ad_charge), 0) AS fees FROM products WHERE seller_id=$1`, [sellerId]);
    const doneRow = await db.query(`SELECT COALESCE(SUM(featured_deduction), 0) AS deducted FROM seller_transfers WHERE seller_id=$1`, [sellerId]);
    const outstanding = Math.max(0, parseFloat(feesRow.rows[0].fees) - parseFloat(doneRow.rows[0].deducted));
    const deduction = Math.min(outstanding, gross);
    const net = gross - deduction;

    const ids = orders.rows.map(o => o.id);
    await db.query(`UPDATE orders SET payout_status='paid_to_seller' WHERE id = ANY($1::int[])`, [ids]);
    await db.query(
      `INSERT INTO seller_transfers (seller_id, orders_count, gross_amount, featured_deduction, net_amount, note)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [sellerId, ids.length, gross, deduction, net, note || null]
    );

    res.json({
      success: true,
      message: `Transferred ${formatKes(net)} to ${seller.rows[0].name || "the seller"}'s portal.`
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* One-time fix used by the amber helper button: puts the 15% split on every
   paid order that has not been transferred to a seller yet. */
app.get("/apply-new-commission-to-unpaid-orders", async (req, res) => {
  try {
    const result = await db.query(
      `UPDATE orders
       SET commission_amount = ROUND((amount - COALESCE(delivery_fee, 0)) * $1, 2),
           seller_payout = (amount - COALESCE(delivery_fee, 0)) - ROUND((amount - COALESCE(delivery_fee, 0)) * $1, 2)
       WHERE payout_status = 'pending'`,
      [COMMISSION_RATE]
    );
    res.json({ success: true, message: `15% commission (delivery fees left out) applied to ${result.rowCount} order(s) not yet transferred.` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* Admin: clear all orders / all payments. Needs the word DELETE. Paid orders
   whose seller has not been paid out yet are kept unless include_owed is true,
   so a seller's money is never wiped by accident. */
app.post("/admin/clear-orders", async (req, res) => {
  try {
    if (!req.body || req.body.confirm !== "DELETE") {
      return res.status(400).json({ success: false, message: "Confirmation missing." });
    }
    const includeOwed = req.body.include_owed === true;
    const guard = includeOwed
      ? "TRUE"
      : "NOT (payment_status = 'paid' AND COALESCE(payout_status, 'pending') = 'pending')";
    const result = await db.query(`DELETE FROM orders WHERE ${guard}`);
    const left = await db.query(`SELECT COUNT(*)::int AS n FROM orders`);
    res.json({
      success: true,
      deleted: result.rowCount,
      kept: left.rows[0].n,
      message: `Deleted ${result.rowCount} order(s).` + (left.rows[0].n > 0 ? ` Kept ${left.rows[0].n} paid order(s) that sellers have not been paid for yet.` : "")
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post("/admin/clear-payments", async (req, res) => {
  try {
    if (!req.body || req.body.confirm !== "DELETE") {
      return res.status(400).json({ success: false, message: "Confirmation missing." });
    }
    const includeOwed = req.body.include_owed === true;
    const guard = includeOwed ? "TRUE" : "COALESCE(payout_status, 'pending') <> 'pending'";
    const subs = await db.query(`DELETE FROM subscription_payments`);
    const purchases = await db.query(`DELETE FROM orders WHERE payment_status = 'paid' AND ${guard}`);
    const left = await db.query(`SELECT COUNT(*)::int AS n FROM orders WHERE payment_status = 'paid'`);
    res.json({
      success: true,
      message: `Deleted ${subs.rowCount} subscription payment(s) and ${purchases.rowCount} purchase payment(s).` + (left.rows[0].n > 0 ? ` Kept ${left.rows[0].n} paid order(s) that sellers have not been paid for yet.` : "")
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/* Messages inbox: read / unread / delete */
app.put("/mark-feedback-read/:id", async (req, res) => {
  try {
    const markRead = !(req.body && req.body.read === false);
    await db.query(`UPDATE feedback SET is_read=$1 WHERE id=$2`, [markRead, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put("/mark-all-feedback-read", async (req, res) => {
  try {
    await db.query(`UPDATE feedback SET is_read=TRUE`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/delete-feedback/:id", async (req, res) => {
  try {
    await db.query(`DELETE FROM feedback WHERE id=$1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* Database columns and tables for payments, receipts and payouts. They are
   created automatically on every start, so no one-time URL is needed. */
(async () => {
  const steps = [
    [`CREATE TABLE IF NOT EXISTS feedback (
        id SERIAL PRIMARY KEY, user_type VARCHAR(20), name VARCHAR(100), email VARCHAR(100),
        message TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`, "feedback table"],
    [`ALTER TABLE feedback
        ADD COLUMN IF NOT EXISTS phone VARCHAR(30),
        ADD COLUMN IF NOT EXISTS topic VARCHAR(100),
        ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT FALSE`, "feedback columns"],
    [`ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(10,2) DEFAULT 0.00,
        ADD COLUMN IF NOT EXISTS seller_payout NUMERIC(10,2) DEFAULT 0.00,
        ADD COLUMN IF NOT EXISTS payout_status VARCHAR(20) DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS payment_group INTEGER,
        ADD COLUMN IF NOT EXISTS mpesa_receipt VARCHAR(30),
        ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS receipt_token VARCHAR(40),
        ADD COLUMN IF NOT EXISTS checkout_request_id TEXT, 
        ADD COLUMN IF NOT EXISTS failure_reason TEXT,
        ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(10,2) DEFAULT 0`, "orders payment columns"],
    [`CREATE TABLE IF NOT EXISTS subscription_payments(
        id SERIAL PRIMARY KEY, seller_id INTEGER, plan VARCHAR(20), amount INTEGER,
        checkout_request_id TEXT, status VARCHAR(20) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`, "subscription_payments table"],
    [`ALTER TABLE subscription_payments
        ADD COLUMN IF NOT EXISTS phone VARCHAR(20),
        ADD COLUMN IF NOT EXISTS mpesa_receipt VARCHAR(30),
        ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS receipt_token VARCHAR(40),
        ADD COLUMN IF NOT EXISTS failure_reason TEXT`, "subscription payment columns"],
    [`ALTER TABLE products
        ADD COLUMN IF NOT EXISTS featured_days INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS ad_charge NUMERIC(10,2) DEFAULT 0.00`, "featured fee columns"],
    [`CREATE TABLE IF NOT EXISTS feature_requests(
        id SERIAL PRIMARY KEY, product_id INTEGER, seller_id INTEGER, requested_days INTEGER DEFAULT 1,
        status VARCHAR(20) DEFAULT 'pending', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`, "feature_requests table"],
    [`ALTER TABLE feature_requests
        ADD COLUMN IF NOT EXISTS seller_note TEXT,
        ADD COLUMN IF NOT EXISTS admin_note TEXT`, "feature request notes columns"],
    [`CREATE TABLE IF NOT EXISTS seller_transfers(
        id SERIAL PRIMARY KEY, seller_id INTEGER, orders_count INTEGER DEFAULT 0,
        gross_amount NUMERIC(12,2) DEFAULT 0, featured_deduction NUMERIC(12,2) DEFAULT 0,
        net_amount NUMERIC(12,2) DEFAULT 0, note TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`, "seller_transfers table"]
  ];
  for (const [sql, label] of steps) {
    try {
      await db.query(sql);
    } catch (err) {
      console.log("Could not prepare " + label + ":", err.message);
    }
  }
  console.log("payments, receipts and payouts are ready");
})();

/* Make sure the orders table has the buyer_email column every time the
   server starts, so saving an order can never fail because the one-time
   /add-buyer-email URL was forgotten. Harmless if the column exists. */
db.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_email VARCHAR(100)`)
  .then(() => console.log("orders.buyer_email is ready"))
  .catch(err => console.log("Could not ensure orders.buyer_email:", err.message));

/* Same idea for product colours, sizes, quantity and condition: the columns
   are created automatically on every start, so no one-time URL is needed.
   Harmless if they already exist. Existing products get empty lists, no
   quantity limit (stock stays empty until someone sets it) and condition New. */
db.query(`
  ALTER TABLE products
  ADD COLUMN IF NOT EXISTS sizes JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS size_type VARCHAR(20),
  ADD COLUMN IF NOT EXISTS colors JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS stock INTEGER,
  ADD COLUMN IF NOT EXISTS "condition" VARCHAR(30) DEFAULT 'New'
`)
  .then(() => console.log("products.sizes / size_type / colors / stock / condition are ready"))
  .catch(err => console.log("Could not ensure products variant columns:", err.message));

db.query(`ALTER TABLE ads ADD COLUMN IF NOT EXISTS image_url TEXT`).catch(err => console.log(err.message));
db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS deal_of_day BOOLEAN DEFAULT FALSE`)
  .catch(err => console.log(err.message));

app.put("/admin/deal", async (req, res) => {
  try {
    await db.query(`UPDATE products SET deal_of_day = COALESCE(id = $1::int, FALSE)`,
      [req.body.product_id || null]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
db.query(`CREATE TABLE IF NOT EXISTS site_content(key TEXT PRIMARY KEY, value JSONB)`)
  .catch(err => console.log(err.message));

app.get("/site/products", async (req, res) => {
  try {
    const r = await db.query(`SELECT value FROM site_content WHERE key='products'`);
    res.json(r.rows[0] ? r.rows[0].value : {});
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/admin/site/products", async (req, res) => {
  try {
    await db.query(
      `INSERT INTO site_content(key, value) VALUES('products', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(req.body)]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
["food", "events", "home"].forEach(page => {
  app.get(`/site/${page}`, async (req, res) => {
    try {
      const r = await db.query(`SELECT value FROM site_content WHERE key=$1`, [page]);
      res.json(r.rows[0] ? r.rows[0].value : {});
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.put(`/admin/site/${page}`, async (req, res) => {
    try {
      await db.query(
        `INSERT INTO site_content(key, value) VALUES($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [page, JSON.stringify(req.body)]);
      res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
  });
});
app.get("/site/slides", async (req, res) => {
  try {
    const r = await db.query(`SELECT value FROM site_content WHERE key='slides'`);
    res.json(r.rows[0] ? r.rows[0].value : []);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/admin/site/slides", async (req, res) => {
  try {
    await db.query(
      `INSERT INTO site_content(key, value) VALUES('slides', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(req.body.ids || [])]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
app.get("/site/slides/:page", async (req, res) => {
  try {
    const r = await db.query(`SELECT value FROM site_content WHERE key=$1`, ["slides-" + req.params.page]);
    res.json(r.rows[0] ? r.rows[0].value : []);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/admin/site/slides/:page", async (req, res) => {
  try {
    await db.query(
      `INSERT INTO site_content(key, value) VALUES($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      ["slides-" + req.params.page, JSON.stringify(req.body.ids || [])]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
const PORT = process.env.PORT || 3000;
/* Ensure sellers table has Google/plan columns on startup. Harmless if they already exist. */
db.query(`
  ALTER TABLE sellers
    ADD COLUMN IF NOT EXISTS requested_plan TEXT,
    ADD COLUMN IF NOT EXISTS seller_type TEXT DEFAULT 'student',
    ADD COLUMN IF NOT EXISTS business_model TEXT DEFAULT 'subscription',
    ADD COLUMN IF NOT EXISTS subscription_plan TEXT DEFAULT 'free',
    ADD COLUMN IF NOT EXISTS commission_rate NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS google_id TEXT,
    ADD COLUMN IF NOT EXISTS auth_provider TEXT DEFAULT 'local'
`)
  .then(() => console.log("sellers Google/plan columns are ready"))
  .catch(err => console.log("Could not ensure sellers columns:", err.message));
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
