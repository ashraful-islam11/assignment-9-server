import express from "express";
import { getDb } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { toObjectId, requireObjectId } from "../utils/objectId.js";

const router = express.Router();

async function populateOrders(db, orders) {
  if (!orders.length) return [];
  const itemIds = [...new Set(orders.map((o) => String(o.itemId)))];
  const vendorIds = [...new Set(orders.map((o) => String(o.vendorId)))];
  const customerIds = [...new Set(orders.map((o) => String(o.customerId)))];
  const toOids = (ids) => ids.map((id) => toObjectId(id)).filter(Boolean);

  const [items, vendors, customers] = await Promise.all([
    db.collection("menuItems").find({ _id: { $in: toOids(itemIds) } }).toArray(),
    db
      .collection("users")
      .find(
        { _id: { $in: toOids(vendorIds) } },
        { projection: { password: 0, email: 0 } }
      )
      .toArray(),
    db
      .collection("users")
      .find(
        { _id: { $in: toOids(customerIds) } },
        { projection: { password: 0 } }
      )
      .toArray(),
  ]);
  const itemMap = new Map(items.map((i) => [String(i._id), i]));
  const vendorMap = new Map(vendors.map((v) => [String(v._id), v]));
  const customerMap = new Map(customers.map((c) => [String(c._id), c]));

  return orders.map((o) => {
    const item = itemMap.get(String(o.itemId));
    const vendor = vendorMap.get(String(o.vendorId));
    const customer = customerMap.get(String(o.customerId));
    return {
      _id: o._id,
      itemId: o.itemId,
      vendorId: o.vendorId,
      customerId: o.customerId,
      deliveryDate: o.deliveryDate,
      deliveryAddress: o.deliveryAddress,
      message: o.message || "",
      status: o.status,
      createdAt: o.createdAt,
      item: item
        ? {
            _id: item._id,
            itemName: item.itemName,
            category: item.category,
            price: item.price,
            location: item.location,
            images: item.images || [],
          }
        : null,
      vendor: vendor
        ? {
            _id: vendor._id,
            name: vendor.name,
            businessName: vendor.businessName || "",
            image: vendor.image || "",
          }
        : null,
      customer: customer
        ? {
            _id: customer._id,
            name: customer.name,
            email: customer.email,
            image: customer.image || "",
          }
        : null,
    };
  });
}

// POST /api/orders (customer only, no payment)
router.post("/", verifyJWT, async (req, res) => {
  try {
    if (req.user.role === "vendor") {
      return res.status(403).json({ message: "Vendors cannot place customer orders." });
    }
    if (req.user.role === "admin") {
      return res.status(403).json({ message: "Admins cannot place customer orders." });
    }
    if (req.user.role !== "customer") {
      return res.status(403).json({ message: "Only customers can place orders." });
    }

    const { itemId, deliveryDate, deliveryAddress, message } = req.body || {};
    const itemOid = toObjectId(String(itemId || ""));
    if (!itemOid) return res.status(400).json({ message: "Invalid menu item ID." });
    if (!deliveryDate) {
      return res.status(400).json({ message: "Delivery date is required." });
    }
    const parsedDate = new Date(deliveryDate);
    if (Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ message: "Invalid delivery date." });
    }
    if (!deliveryAddress || !String(deliveryAddress).trim()) {
      return res.status(400).json({ message: "Delivery address is required." });
    }

    const db = await getDb();
    const item = await db.collection("menuItems").findOne({ _id: itemOid });
    if (!item) return res.status(404).json({ message: "Menu item not found." });
    if (item.status !== "approved") {
      return res.status(400).json({ message: "This item is not available for ordering." });
    }

    const customerId = req.user._id;
    const vendorId = item.vendorId;
    if (String(customerId) === String(vendorId)) {
      return res.status(400).json({ message: "You cannot order your own pizza." });
    }

    const duplicate = await db.collection("orders").findOne({
      itemId: item._id,
      customerId,
      deliveryDate: parsedDate,
      status: { $in: ["pending", "accepted"] },
    });
    if (duplicate) {
      return res.status(409).json({
        message: "You already have an active order for this item on that delivery date.",
      });
    }

    const doc = {
      itemId: item._id,
      vendorId,
      customerId,
      deliveryDate: parsedDate,
      deliveryAddress: String(deliveryAddress).trim(),
      message: typeof message === "string" ? message.trim() : "",
      status: "pending",
      createdAt: new Date(),
    };
    const result = await db.collection("orders").insertOne(doc);
    const [shaped] = await populateOrders(db, [{ _id: result.insertedId, ...doc }]);
    return res.status(201).json({ order: shaped });
  } catch (err) {
    console.error("order create error", err);
    return res.status(500).json({ message: "Failed to place order." });
  }
});

// GET /api/orders/mine (customer)
router.get("/mine", verifyJWT, requireRole("customer"), async (req, res) => {
  try {
    const db = await getDb();
    const orders = await db
      .collection("orders")
      .find({ customerId: req.user._id })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ orders: await populateOrders(db, orders) });
  } catch (err) {
    console.error("my orders error", err);
    return res.status(500).json({ message: "Failed to load your orders." });
  }
});

// GET /api/orders/vendor (vendor)
router.get("/vendor", verifyJWT, requireRole("vendor"), async (req, res) => {
  try {
    const db = await getDb();
    const orders = await db
      .collection("orders")
      .find({ vendorId: req.user._id })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ orders: await populateOrders(db, orders) });
  } catch (err) {
    console.error("vendor orders error", err);
    return res.status(500).json({ message: "Failed to load vendor orders." });
  }
});

// PATCH /api/orders/:id/cancel (customer owner, pending only)
router.patch("/:id/cancel", verifyJWT, requireRole("customer"), async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "order ID");
    const db = await getDb();
    const orders = db.collection("orders");
    const order = await orders.findOne({ _id: oid });
    if (!order) return res.status(404).json({ message: "Order not found." });
    if (String(order.customerId) !== String(req.user._id)) {
      return res.status(403).json({ message: "You can only cancel your own orders." });
    }
    if (order.status !== "pending") {
      return res.status(400).json({ message: "Only pending orders can be cancelled." });
    }
    await orders.updateOne({ _id: oid }, { $set: { status: "cancelled" } });
    const [shaped] = await populateOrders(db, [{ ...order, status: "cancelled" }]);
    return res.json({ order: shaped });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("cancel order error", err);
    return res.status(500).json({ message: "Failed to cancel order." });
  }
});

// PATCH /api/orders/:id/status (vendor owner, pending -> accepted/rejected once)
router.patch("/:id/status", verifyJWT, requireRole("vendor"), async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "order ID");
    const { status } = req.body || {};
    if (status !== "accepted" && status !== "rejected") {
      return res.status(400).json({ message: "Status must be accepted or rejected." });
    }
    const db = await getDb();
    const orders = db.collection("orders");
    const order = await orders.findOne({ _id: oid });
    if (!order) return res.status(404).json({ message: "Order not found." });
    if (String(order.vendorId) !== String(req.user._id)) {
      return res.status(403).json({ message: "You can only manage orders for your own store." });
    }
    if (order.status !== "pending") {
      return res.status(400).json({ message: "Only pending orders can be accepted or rejected." });
    }
    const result = await orders.updateOne(
      { _id: oid, status: "pending" },
      { $set: { status } }
    );
    if (!result.modifiedCount) {
      return res.status(409).json({ message: "Order was already updated." });
    }
    const [shaped] = await populateOrders(db, [{ ...order, status }]);
    return res.json({ order: shaped });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("order status error", err);
    return res.status(500).json({ message: "Failed to update order status." });
  }
});

export default router;
