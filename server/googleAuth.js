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

function verifySessionToken(token) {
  if (!TOKEN_SECRET || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [header, body, sig] = parts;
  const data = `${header}.${body}`;
  const expectedSig = crypto
    .createHmac("sha256", TOKEN_SECRET)
    .update(data)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;

  return payload;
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
      const { credential } = req.body || {};
      if (!credential) {
        return res.status(400).json({ message: "Missing Google credential." });
      }
      if (!GOOGLE_CLIENT_ID) {
        return res.status(500).json({ message: "Server GOOGLE_CLIENT_ID is not configured." });
      }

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
        const inserted = await pool.query(
          `INSERT INTO users (fullname, email, google_id, auth_provider)
           VALUES ($1, $2, $3, 'google')
           RETURNING id, fullname, email, phone, google_id, auth_provider`,
          [fullname, email, googleId]
        );
        user = inserted.rows[0];
        isNew = true;
      } else {
        user = existing.rows[0];
        if (!user.google_id) {
          const updated = await pool.query(
            `UPDATE users
             SET google_id = $1, auth_provider = COALESCE(auth_provider, 'google')
             WHERE id = $2
             RETURNING id, fullname, email, phone, google_id, auth_provider`,
            [googleId, user.id]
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

  app.post("/update-phone", async (req, res) => {
    try {
      const authHeader = req.headers.authorization || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
      const decoded = verifySessionToken(token);

      if (!decoded || !decoded.sub) {
        return res.status(401).json({ message: "Unauthorized or expired session." });
      }

      const phone = normalizeKenyanPhone(req.body?.phone);
      if (!/^254[17]\d{8}$/.test(phone)) {
        return res.status(400).json({
          message: "Enter a valid Kenyan mobile number (e.g. 0712345678 or 254712345678).",
        });
      }

      const updated = await pool.query(
        `UPDATE users
         SET phone = $1
         WHERE id = $2
         RETURNING id, fullname, email, phone, auth_provider`,
        [phone, decoded.sub]
      );

      if (updated.rows.length === 0) {
        return res.status(404).json({ message: "User not found." });
      }

      return res.status(200).json({
        message: "Phone number saved.",
        user: updated.rows[0],
      });
    } catch (err) {
      console.error("POST /update-phone error:", err);
      return res.status(500).json({ message: "Could not save phone number." });
    }
  });
}

module.exports = { registerGoogleAuth };
