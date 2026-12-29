const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const TOKEN_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET;
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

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
    try {
      const { credential, phone: rawPhone } = req.body || {};
      if (!credential) {
        return res.status(400).json({ message: "Missing Google credential." });
      }
      if (!GOOGLE_CLIENT_ID) {
        return res.status(500).json({ message: "Server GOOGLE_CLIENT_ID is not configured." });
      }

      const phone = normalizeKenyanPhone(rawPhone);
      const hasValidPhone = /^254[17]\d{8}$/.test(phone);

      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: GOOGLE_CLIENT_ID,
      });
      const payload = ticket.getPayload();

      if (!payload || !payload.email || !payload.email_verified) {
        return res.status(401).json({ message: "Google email is not verified." });
      }

      const email = payload.email.trim().toLowerCase();
      const fullname = (payload.name || email.split("@")[0]).trim();
      const googleId = payload.sub;

      const existing = await pool.query(
        "SELECT id, fullname, email, phone, google_id, auth_provider FROM users WHERE LOWER(email) = $1 LIMIT 1",
        [email]
      );

      let user;
      let isNew = false;

      if (existing.rows.length === 0) {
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

      const token = signSessionToken({ sub: user.id, email: user.email });

      return res.status(200).json({
        isNew,
        token,
        user: {
          id: user.id,
          fullname: user.fullname,
          email: user.email,
          phone: user.phone || null,
          auth_provider: user.auth_provider || "google",
        },
      });
    } catch (err) {
      console.error("POST /google-auth error:", err);
      return res.status(401).json({ message: "Google sign-in verification failed." });
    }
  });
}

module.exports = { registerGoogleAuth };
