import { ObjectId } from "mongodb";

const HEX_24 = /^[0-9a-fA-F]{24}$/;

export function isValidObjectId(value) {
  return typeof value === "string" && HEX_24.test(value);
}

export function toObjectId(value) {
  if (!isValidObjectId(value)) return null;
  try {
    return new ObjectId(value);
  } catch {
    return null;
  }
}

// Express helper: converts req.params.id (or another value) and throws a 400 error.
export function requireObjectId(value, label = "ID") {
  const oid = toObjectId(String(value || ""));
  if (!oid) {
    const err = new Error(`Invalid ${label}`);
    err.status = 400;
    throw err;
  }
  return oid;
}

export function jsonError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}
