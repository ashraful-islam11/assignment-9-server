import express from "express";
import bcrypt from "bcryptjs";
import { getDb } from "../config/db.js";
import {
  verifyJWT,
  signToken,
  sanitizeUser,
  TOKEN_COOKIE,
} from "../middleware/auth.js";

const router = express.Router();

function cookieOptions() {
  const isProd = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? "none" : "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  };
}

function setAuthCookie(res, token) {
  res.cookie(TOKEN_COOKIE, token, cookieOptions());
}

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < 6) {
    return "Password must be at least 6 characters long.";
  }
  if (!/[A-Z]/.test(password)) {
    return "Password must contain at least one uppercase letter.";
  }
  if (!/[a-z]/.test(password)) {
    return "Password must contain at least one lowercase letter.";
  }
  return null;
}

function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

// POST /api/auth/register
router.post("/register", async (req, res) => {
  try {
    const { name, email, password, role, businessName, image } = req.body || {};
    const cleanName = typeof name === "string" ? name.trim() : "";
    const cleanEmail = normalizeEmail(email);

    if (!cleanName) return res.status(400).json({ message: "Name is required." });
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ message: "A valid email is required." });
    }
    if (role === "admin") {
      return res.status(403).json({ message: "Admin accounts cannot be created via signup." });
    }
    if (role !== "vendor" && role !== "customer") {
      return res.status(400).json({ message: "Role must be either vendor or customer." });
    }
    const pwError = validatePassword(password);
    if (pwError) return res.status(400).json({ message: pwError });
    if (role === "vendor" && (!businessName || !String(businessName).trim())) {
      return res.status(400).json({ message: "Business name is required for vendors." });
    }

    const db = await getDb();
    const users = db.collection("users");
    const existing = await users.findOne({ email: cleanEmail });
    if (existing) {
      return res.status(409).json({ message: "An account with this email already exists." });
    }

    const hashed = await bcrypt.hash(password, 10);
    const doc = {
      name: cleanName,
      email: cleanEmail,
      password: hashed,
      image: typeof image === "string" && image.trim() ? image.trim() : "",
      role,
      isBlocked: false,
      ...(role === "vendor" ? { businessName: String(businessName).trim() } : {}),
      subscriptionPlan: "free",
      subscriptionExpiresAt: null,
      createdAt: new Date(),
    };

    const result = await users.insertOne(doc);
    const user = { _id: result.insertedId, ...doc };
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.status(201).json({ token, user: sanitizeUser(user) });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: "An account with this email already exists." });
    }
    console.error("register error", err);
    return res.status(500).json({ message: "Failed to create account." });
  }
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail || !password) {
      return res.status(400).json({ message: "Email and password are required." });
    }
    const db = await getDb();
    const user = await db.collection("users").findOne({ email: cleanEmail });
    if (!user || !user.password) {
      return res.status(401).json({ message: "Invalid email or password." });
    }
    const ok = await bcrypt.compare(String(password), user.password);
    if (!ok) {
      return res.status(401).json({ message: "Invalid email or password." });
    }
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    console.error("login error", err);
    return res.status(500).json({ message: "Failed to log in." });
  }
});

// POST /api/auth/google
// Accepts a Google ID token credential and verifies it with Google's tokeninfo endpoint.
router.post("/google", async (req, res) => {
  try {
    const { credential } = req.body || {};
    if (!credential) {
      return res.status(400).json({ message: "Google credential is required." });
    }
    if (
      !process.env.GOOGLE_CLIENT_ID ||
      process.env.GOOGLE_CLIENT_ID.startsWith("pending")
    ) {
      return res.status(503).json({
        message: "Google sign-in is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
      });
    }
    const resp = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
    );
    if (!resp.ok) {
      return res.status(401).json({ message: "Invalid Google credential." });
    }
    const info = await resp.json();
    if (info.aud !== process.env.GOOGLE_CLIENT_ID) {
      return res.status(401).json({ message: "Google credential audience mismatch." });
    }
    if (info.email_verified === "false" || info.email_verified === false) {
      return res.status(401).json({ message: "Google email is not verified." });
    }
    const cleanEmail = normalizeEmail(info.email);
    if (!cleanEmail) {
      return res.status(400).json({ message: "Google account has no email." });
    }
    const db = await getDb();
    const users = db.collection("users");
    let user = await users.findOne({ email: cleanEmail });
    if (!user) {
      const doc = {
        name: info.name || cleanEmail.split("@")[0],
        email: cleanEmail,
        image: info.picture || "",
        role: "customer",
        isBlocked: false,
        subscriptionPlan: "free",
        subscriptionExpiresAt: null,
        createdAt: new Date(),
      };
      const result = await users.insertOne(doc);
      user = { _id: result.insertedId, ...doc };
    } else {
      const updates = {};
      if (!user.image && info.picture) updates.image = info.picture;
      if (!user.name && info.name) updates.name = info.name;
      if (Object.keys(updates).length) {
        await users.updateOne({ _id: user._id }, { $set: updates });
        user = { ...user, ...updates };
      }
    }
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    console.error("google auth error", err);
    return res.status(500).json({ message: "Google authentication failed." });
  }
});

// POST /api/auth/logout
router.post("/logout", (req, res) => {
  const opts = cookieOptions();
  delete opts.maxAge;
  res.clearCookie(TOKEN_COOKIE, opts);
  return res.json({ message: "Logged out successfully." });
});

// GET /api/auth/me
router.get("/me", verifyJWT, (req, res) => {
  return res.json({ user: sanitizeUser(req.user) });
});

// PATCH /api/auth/profile
router.patch("/profile", verifyJWT, async (req, res) => {
  try {
    const { name, image, businessName } = req.body || {};
    const updates = {};
    if (typeof name === "string") {
      if (!name.trim()) return res.status(400).json({ message: "Name cannot be empty." });
      updates.name = name.trim();
    }
    if (typeof image === "string") {
      updates.image = image.trim();
    }
    if (req.user.role === "vendor" && typeof businessName === "string") {
      if (!businessName.trim()) {
        return res.status(400).json({ message: "Business name cannot be empty." });
      }
      updates.businessName = businessName.trim();
    }
    // role, subscriptionPlan, isBlocked, email and password are intentionally ignored.
    if (!Object.keys(updates).length) {
      return res.json({ user: sanitizeUser(req.user) });
    }
    const db = await getDb();
    const result = await db
      .collection("users")
      .findOneAndUpdate(
        { _id: req.user._id },
        { $set: updates },
        { returnDocument: "after", projection: { password: 0 } }
      );
    return res.json({ user: result });
  } catch (err) {
    console.error("profile update error", err);
    return res.status(500).json({ message: "Failed to update profile." });
  }
});

export default router;
