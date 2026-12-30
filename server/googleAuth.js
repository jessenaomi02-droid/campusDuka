const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");

const TOKEN_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET;

let cachedClient = null;
let cachedClientId = null;

function getGoogleClient() {
  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  if (!clientId) return null;
  if (!cachedClient || cachedClientId !== clientId) {
    cachedClient = new OAuth2Client(clientId);
    cachedClientId = clientId;
  }
  return cachedClient;
}

function signSessionToken(payload) {
  if (!TOKEN_SECRET) {
    throw new Error("Missing JWT_SECRET or SESSION_SECRET in environment.");
  }
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7 })
  ).toString("base64url");
  const data = `${header}.${body}`;
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

function normalizeKenyanPhone(input) {
  let cleaned = String(input || "").replace(/[\s\-()]/g, "").trim();
  if (cleaned.startsWith("+")) cleaned = cleaned.slice(1);
  if (cleaned.startsWith("0")) cleaned = "254" + cleaned.slice(1);
  return cleaned;
}

function registerGoogleAuth(app, pool) {
  app.post("/google-auth", async (req, res) => {
    const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
    const googleClient = getGoogleClient();

    if (!googleClient) {
      return res.status(500).json({ message: "Server GOOGLE_CLIENT_ID is not configured." });
    }

    const {
      credential,
      phone: rawPhone,
      role: rawRole,
      mode = "signup",
      name: customName,
      seller_type = "student",
      business_model = "subscription",
      subscription_plan,
      requested_plan = null,
      commission_rate,
    } = req.body || {};

    if (!credential) {
      return res.status(400).json({ message: "Missing Google credential." });
    }

    let payload;
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: clientId,
      });
      payload = ticket.getPayload();
    } catch (err) {
      console.error("Google ID token verification failed:", err.message);
      return res.status(401).json({ message: "Invalid or expired Google token." });
    }

    if (!payload || !payload.email || !payload.email_verified) {
      return res.status(401).json({ message: "Google email is not verified." });
    }

    const role = rawRole === "seller" ? "seller" : "buyer";
    const phone = normalizeKenyanPhone(rawPhone);
    const hasValidPhone = /^254[17]\d{8}$/.test(phone);
    const email = payload.email.trim().toLowerCase();
    const fullname = (customName || payload.name || email.split("@")[0]).trim();
    const googleId = payload.sub;

    try {
      if (role === "seller") {
        const existingSeller = await pool.query(
          "SELECT * FROM sellers WHERE LOWER(email) = $1 LIMIT 1",
          [email]
        );

        let seller;
        let isNew = false;

        if (existingSeller.rows.length === 0) {
          if (mode === "login") {
            return res.status(404).json({
              success: false,
              userNotFound: true,
              email,
              message: "No seller account found for this Google account. Please register first.",
            });
          }
          if (!hasValidPhone) {
            return res.status(400).json({
              message: "Please enter a valid mobile number (e.g. 0712345678) before continuing with Google.",
            });
          }

          const model = business_model === "commission" ? "commission" : "subscription";
          const plan = subscription_plan || (model === "commission" ? "commission" : "free");
          const rate = typeof commission_rate === "number" ? commission_rate : (model === "commission" ? 15 : 0);

          const insertedSeller = await pool.query(
            `INSERT INTO sellers (
               name, email, phone, seller_type, business_model,
               subscription_plan, requested_plan, commission_rate,
               google_id, auth_provider
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'google')
             RETURNING *`,
            [fullname, email, phone, seller_type, model, plan, requested_plan, rate, googleId]
          );
          seller = insertedSeller.rows[0];
          isNew = true;
        } else {
          seller = existingSeller.rows[0];
          if (!seller.phone && !hasValidPhone) {
            return res.status(400).json({
              message: "Please enter a valid mobile number (e.g. 0712345678) before continuing with Google.",
            });
          }
          if (!seller.google_id || (!seller.phone && hasValidPhone)) {
            const updatedSeller = await pool.query(
              `UPDATE sellers
               SET google_id = COALESCE(google_id, $1),
                   phone = COALESCE(phone, $2),
                   auth_provider = COALESCE(auth_provider, 'google')
               WHERE id = $3
               RETURNING *`,
              [googleId, hasValidPhone ? phone : null, seller.id]
            );
            seller = updatedSeller.rows[0];
          }
        }

        const token = signSessionToken({ sub: seller.id, email: seller.email, role: "seller" });
        return res.status(200).json({
          success: true,
          isNew,
          token,
          seller,
          user: {
            id: seller.id,
            fullname: seller.name || fullname,
            email: seller.email,
            phone: seller.phone || null,
            role: "seller",
            auth_provider: seller.auth_provider || "google",
          },
        });
      }

      const existing = await pool.query(
        "SELECT id, fullname, email, phone, google_id, auth_provider FROM users WHERE LOWER(email) = $1 LIMIT 1",
        [email]
      );

      let user;
      let isNew = false;

      if (existing.rows.length === 0) {
        if (mode === "login") {
          return res.status(404).json({
            success: false,
            userNotFound: true,
            email,
            message: "No account found for this Google profile. Please sign up first.",
          });
        }
        if (!hasValidPhone) {
          return res.status(400).json({
            message: "Please enter a valid mobile number (e.g. 0712345678) before continuing with Google.",
          });
        }

        const inserted = await pool.query(
          `INSERT INTO users (fullname, email, phone, google_id, auth_provider)
           VALUES ($1, $2, $3, $4, 'google')
           RETURNING id, fullname, email, phone, google_id, auth_provider`,
          [fullname, email, phone, googleId]
        );
        user = inserted.rows[0];
        isNew = true;
      } else {
        user = existing.rows[0];
        if (!user.phone && !hasValidPhone) {
          return res.status(400).json({
            message: "Please enter a valid mobile number (e.g. 0712345678) before continuing with Google.",
          });
        }
        if (!user.google_id || (!user.phone && hasValidPhone)) {
          const updated = await pool.query(
            `UPDATE users
             SET google_id = COALESCE(google_id, $1),
                 phone = COALESCE(phone, $2),
                 auth_provider = COALESCE(auth_provider, 'google')
             WHERE id = $3
             RETURNING id, fullname, email, phone, google_id, auth_provider`,
            [googleId, hasValidPhone ? phone : null, user.id]
          );
          user = updated.rows[0];
        }
      }

      const token = signSessionToken({ sub: user.id, email: user.email, role: "buyer" });
      return res.status(200).json({
        success: true,
        isNew,
        token,
        user: {
          id: user.id,
          fullname: user.fullname,
          email: user.email,
          phone: user.phone || null,
          role: "buyer",
          auth_provider: user.auth_provider || "google",
        },
      });
    } catch (err) {
      console.error("POST /google-auth database/session error:", err);
      return res.status(500).json({ message: "Failed to save Google account session." });
    }
  });
}

module.exports = { registerGoogleAuth };
