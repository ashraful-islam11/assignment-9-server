import jwt from "jsonwebtoken";
import { getDb } from "../config/db.js";
import { toObjectId } from "../utils/objectId.js";

export const TOKEN_COOKIE = "pizzahub_token";

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function extractToken(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[TOKEN_COOKIE] || null;
}

export function signToken(user) {
  return jwt.sign(
    { sub: String(user._id), role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { password, ...safe } = user;
  return safe;
}

async function loadUserFromToken(token) {
  if (!process.env.JWT_SECRET) {
    throw Object.assign(new Error("JWT_SECRET is not configured"), { status: 500 });
  }
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    const e = new Error(
      err.name === "TokenExpiredError" ? "Token expired" : "Invalid token"
    );
    e.status = 401;
    throw e;
  }
  const oid = toObjectId(payload.sub);
  if (!oid) {
    throw Object.assign(new Error("Invalid token"), { status: 401 });
  }
  const db = await getDb();
  const user = await db.collection("users").findOne(
    { _id: oid },
    { projection: { password: 0 } }
  );
  if (!user) {
    throw Object.assign(new Error("User no longer exists"), { status: 401 });
  }
  return user;
}

export async function verifyJWT(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }
    req.user = await loadUserFromToken(token);
    return next();
  } catch (err) {
    return res.status(err.status || 401).json({ message: err.message || "Unauthorized" });
  }
}

export async function optionalVerifyJWT(req, res, next) {
  try {
    const token = extractToken(req);
    if (token) {
      req.user = await loadUserFromToken(token);
    }
  } catch {
    req.user = null;
  }
  return next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: "Authentication required" });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        message: "You do not have permission to perform this action.",
      });
    }
    return next();
  };
}
