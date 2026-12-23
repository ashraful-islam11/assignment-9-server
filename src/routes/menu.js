import express from "express";
import { getDb } from "../config/db.js";
import {
  verifyJWT,
  requireRole,
  optionalVerifyJWT,
} from "../middleware/auth.js";
import { toObjectId, requireObjectId } from "../utils/objectId.js";
import { MENU_CATEGORIES, FREE_PLAN_MENU_LIMIT, isPremiumUser } from "../utils/constants.js";

const router = express.Router();

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function shapeMenuItem(item, vendor) {
  const v = vendor || item.vendor || {};
  return {
    _id: item._id,
    vendorId: item.vendorId,
    itemName: item.itemName,
    category: item.category,
    description: item.description,
    price: item.price,
    location: item.location,
    images: item.images || [],
    status: item.status,
    createdAt: item.createdAt,
    vendorName: v.name || "",
    vendorBusinessName: v.businessName || "",
    vendorSubscriptionPlan: v.subscriptionPlan || "free",
    vendorImage: v.image || "",
  };
}

// GET /api/menu (public, approved only)
router.get("/", async (req, res) => {
  try {
    const { search, category, location, sort } = req.query;
    const db = await getDb();
    const filter = { status: "approved" };
    if (category && MENU_CATEGORIES.includes(category)) {
      filter.category = category;
    }
    if (location && String(location).trim()) {
      filter.location = { $regex: escapeRegex(String(location).trim()), $options: "i" };
    }
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: "i" };
      filter.$or = [{ itemName: rx }, { description: rx }, { location: rx }];
    }

    const items = await db.collection("menuItems").find(filter).toArray();
    const vendorIds = [...new Set(items.map((i) => String(i.vendorId)))];
    const oids = vendorIds.map((id) => toObjectId(id)).filter(Boolean);
    const vendors = await db
      .collection("users")
      .find(
        { _id: { $in: oids } },
        { projection: { password: 0 } }
      )
      .toArray();
    const vendorMap = new Map(vendors.map((v) => [String(v._id), v]));

    let shaped = items.map((item) => shapeMenuItem(item, vendorMap.get(String(item.vendorId))));

    const premiumRank = (item) => (item.vendorSubscriptionPlan === "premium" ? 1 : 0);
    if (sort === "price_asc") {
      shaped.sort((a, b) => premiumRank(b) - premiumRank(a) || a.price - b.price);
    } else if (sort === "price_desc") {
      shaped.sort((a, b) => premiumRank(b) - premiumRank(a) || b.price - a.price);
    } else {
      shaped.sort(
        (a, b) =>
          premiumRank(b) - premiumRank(a) ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    }

    return res.json({ items: shaped, count: shaped.length });
  } catch (err) {
    console.error("menu list error", err);
    return res.status(500).json({ message: "Failed to load menu." });
  }
});

// GET /api/menu/vendor/mine (vendor)
router.get("/vendor/mine", verifyJWT, requireRole("vendor"), async (req, res) => {
  try {
    const db = await getDb();
    const items = await db
      .collection("menuItems")
      .find({ vendorId: req.user._id })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ items: items.map((item) => shapeMenuItem(item, req.user)) });
  } catch (err) {
    console.error("vendor menu error", err);
    return res.status(500).json({ message: "Failed to load your menu." });
  }
});

// POST /api/menu (vendor)
router.post("/", verifyJWT, requireRole("vendor"), async (req, res) => {
  try {
    const { itemName, category, description, price, location, images } = req.body || {};
    if (!itemName || !String(itemName).trim()) {
      return res.status(400).json({ message: "Item name is required." });
    }
    if (!MENU_CATEGORIES.includes(category)) {
      return res.status(400).json({ message: "Please choose a valid category." });
    }
    const numPrice = Number(price);
    if (!Number.isFinite(numPrice) || numPrice <= 0) {
      return res.status(400).json({ message: "Price must be a positive number." });
    }
    if (!description || !String(description).trim()) {
      return res.status(400).json({ message: "Description is required." });
    }
    if (!location || !String(location).trim()) {
      return res.status(400).json({ message: "Location is required." });
    }
    const cleanImages = Array.isArray(images)
      ? images.filter((img) => typeof img === "string" && img.trim()).map((img) => img.trim())
      : [];

    const db = await getDb();
    const menu = db.collection("menuItems");

    if (!isPremiumUser(req.user)) {
      const activeCount = await menu.countDocuments({
        vendorId: req.user._id,
        status: { $in: ["pending", "approved"] },
      });
      if (activeCount >= FREE_PLAN_MENU_LIMIT) {
        return res.status(403).json({
          message: `Free plan allows up to ${FREE_PLAN_MENU_LIMIT} active menu items. Upgrade to Premium for unlimited items.`,
        });
      }
    }

    const doc = {
      vendorId: req.user._id,
      itemName: String(itemName).trim(),
      category,
      description: String(description).trim(),
      price: Number(numPrice.toFixed(2)),
      location: String(location).trim(),
      images: cleanImages,
      status: "pending",
      createdAt: new Date(),
    };
    const result = await menu.insertOne(doc);
    const item = { _id: result.insertedId, ...doc };
    return res.status(201).json({ item: shapeMenuItem(item, req.user) });
  } catch (err) {
    console.error("menu create error", err);
    return res.status(500).json({ message: "Failed to create menu item." });
  }
});

// GET /api/menu/:id (optional auth)
router.get("/:id", optionalVerifyJWT, async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "menu item ID");
    const db = await getDb();
    const item = await db.collection("menuItems").findOne({ _id: oid });
    if (!item) {
      return res.status(404).json({ message: "Menu item not found." });
    }

    if (req.user && req.user.role === "vendor" && String(item.vendorId) !== String(req.user._id)) {
      return res.status(403).json({
        message: "Vendors cannot view details or order another vendor's pizza.",
      });
    }

    const isOwner = req.user && String(item.vendorId) === String(req.user._id);
    const isAdmin = req.user && req.user.role === "admin";
    if (item.status !== "approved" && !isOwner && !isAdmin) {
      return res.status(404).json({ message: "Menu item not found." });
    }

    const vendor = await db
      .collection("users")
      .findOne(
        { _id: item.vendorId },
        { projection: { password: 0, email: 0 } }
      );
    return res.json({ item: shapeMenuItem(item, vendor || {}) });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("menu detail error", err);
    return res.status(500).json({ message: "Failed to load menu item." });
  }
});

// PATCH /api/menu/:id (vendor owner)
router.patch("/:id", verifyJWT, requireRole("vendor"), async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "menu item ID");
    const db = await getDb();
    const menu = db.collection("menuItems");
    const existing = await menu.findOne({ _id: oid });
    if (!existing) return res.status(404).json({ message: "Menu item not found." });
    if (String(existing.vendorId) !== String(req.user._id)) {
      return res.status(403).json({ message: "You can only edit your own menu items." });
    }

    const { itemName, category, description, price, location, images } = req.body || {};
    const updates = {};
    if (itemName !== undefined) {
      if (!String(itemName).trim()) {
        return res.status(400).json({ message: "Item name cannot be empty." });
      }
      updates.itemName = String(itemName).trim();
    }
    if (category !== undefined) {
      if (!MENU_CATEGORIES.includes(category)) {
        return res.status(400).json({ message: "Please choose a valid category." });
      }
      updates.category = category;
    }
    if (description !== undefined) {
      if (!String(description).trim()) {
        return res.status(400).json({ message: "Description cannot be empty." });
      }
      updates.description = String(description).trim();
    }
    if (price !== undefined) {
      const numPrice = Number(price);
      if (!Number.isFinite(numPrice) || numPrice <= 0) {
        return res.status(400).json({ message: "Price must be a positive number." });
      }
      updates.price = Number(numPrice.toFixed(2));
    }
    if (location !== undefined) {
      if (!String(location).trim()) {
        return res.status(400).json({ message: "Location cannot be empty." });
      }
      updates.location = String(location).trim();
    }
    if (images !== undefined) {
      updates.images = Array.isArray(images)
        ? images.filter((img) => typeof img === "string" && img.trim()).map((img) => img.trim())
        : [];
    }
    // Vendors cannot change status; admin moderation controls approval.
    if (Object.keys(updates).length) {
      await menu.updateOne({ _id: oid }, { $set: updates });
    }
    const updated = await menu.findOne({ _id: oid });
    return res.json({ item: shapeMenuItem(updated, req.user) });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("menu update error", err);
    return res.status(500).json({ message: "Failed to update menu item." });
  }
});

// DELETE /api/menu/:id (vendor owner)
router.delete("/:id", verifyJWT, requireRole("vendor"), async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "menu item ID");
    const db = await getDb();
    const menu = db.collection("menuItems");
    const existing = await menu.findOne({ _id: oid });
    if (!existing) return res.status(404).json({ message: "Menu item not found." });
    if (String(existing.vendorId) !== String(req.user._id)) {
      return res.status(403).json({ message: "You can only delete your own menu items." });
    }
    await menu.deleteOne({ _id: oid });
    return res.json({ message: "Menu item deleted." });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("menu delete error", err);
    return res.status(500).json({ message: "Failed to delete menu item." });
  }
});

export default router;
