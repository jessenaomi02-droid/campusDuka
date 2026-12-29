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
        "SELECT id, fullname, email, google_id FROM users WHERE LOWER(email) = $1 LIMIT 1",
        [email]
      );

      let user;
      let isNew = false;

      if (existing.rows.length === 0) {
        const inserted = await pool.query(
          `INSERT INTO users (fullname, email, google_id, auth_provider)
           VALUES ($1, $2, $3, 'google')
           RETURNING id, fullname, email`,
          [fullname, email, googleId]
        );
        user = inserted.rows[0];
        isNew = true;
      } else {
        user = existing.rows[0];
        if (!user.google_id) {
          await pool.query("UPDATE users SET google_id = $1 WHERE id = $2", [googleId, user.id]);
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
        },
      });
    } catch (err) {
      console.error("POST /google-auth error:", err);
      return res.status(401).json({ message: "Google sign-in verification failed." });
    }
  });
}

module.exports = { registerGoogleAuth };
