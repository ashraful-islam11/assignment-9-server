import express from "express";
import { getDb } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { requireObjectId, toObjectId } from "../utils/objectId.js";
import { MENU_STATUSES, USER_ROLES } from "../utils/constants.js";

const router = express.Router();

router.use(verifyJWT, requireRole("admin"));

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function monthKey(date) {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function lastSixMonths() {
  const out = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(monthKey(d));
  }
  return out;
}

// GET /api/admin/overview
router.get("/overview", async (req, res) => {
  try {
    const db = await getDb();
    const [
      usersCount,
      vendorsCount,
      customersCount,
      adminsCount,
      menuCount,
      pendingMenuCount,
      approvedMenuCount,
      ordersCount,
      pendingOrdersCount,
      transactions,
      premiumCount,
    ] = await Promise.all([
      db.collection("users").countDocuments(),
      db.collection("users").countDocuments({ role: "vendor" }),
      db.collection("users").countDocuments({ role: "customer" }),
      db.collection("users").countDocuments({ role: "admin" }),
      db.collection("menuItems").countDocuments(),
      db.collection("menuItems").countDocuments({ status: "pending" }),
      db.collection("menuItems").countDocuments({ status: "approved" }),
      db.collection("orders").countDocuments(),
      db.collection("orders").countDocuments({ status: "pending" }),
      db.collection("transactions").find({}).toArray(),
      db
        .collection("users")
        .countDocuments({ role: "vendor", subscriptionPlan: "premium" }),
    ]);

    const [orders, allTransactions] = await Promise.all([
      db.collection("orders").find({}).toArray(),
      Promise.resolve(transactions),
    ]);

    const revenue = allTransactions.reduce(
      (sum, t) => sum + (Number(t.amount) || 0),
      0
    );

    const months = lastSixMonths();
    const ordersByMonthMap = Object.fromEntries(months.map((m) => [m, 0]));
    const revenueByMonthMap = Object.fromEntries(months.map((m) => [m, 0]));
    const ordersByStatusMap = { pending: 0, accepted: 0, rejected: 0, cancelled: 0 };

    for (const o of orders) {
      const key = monthKey(o.createdAt);
      if (key in ordersByMonthMap) ordersByMonthMap[key] += 1;
      if (o.status in ordersByStatusMap) ordersByStatusMap[o.status] += 1;
    }
    for (const t of allTransactions) {
      const key = monthKey(t.createdAt);
      if (key in revenueByMonthMap) {
        revenueByMonthMap[key] += Number(t.amount) || 0;
      }
    }

    return res.json({
      stats: {
        usersCount,
        vendorsCount,
        customersCount,
        adminsCount,
        menuCount,
        pendingMenuCount,
        approvedMenuCount,
        ordersCount,
        pendingOrdersCount,
        transactionsCount: allTransactions.length,
        premiumCount,
        revenue: Number(revenue.toFixed(2)),
      },
      charts: {
        ordersByMonth: months.map((m) => ({ month: m, orders: ordersByMonthMap[m] })),
        revenueByMonth: months.map((m) => ({
          month: m,
          revenue: Number(revenueByMonthMap[m].toFixed(2)),
        })),
        ordersByStatus: Object.entries(ordersByStatusMap).map(([status, count]) => ({
          status,
          count,
        })),
      },
    });
  } catch (err) {
    console.error("admin overview error", err);
    return res.status(500).json({ message: "Failed to load overview." });
  }
});

// GET /api/admin/users?search=&role=
router.get("/users", async (req, res) => {
  try {
    const { search, role } = req.query;
    const filter = {};
    if (role && USER_ROLES.includes(role)) filter.role = role;
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: "i" };
      filter.$or = [{ name: rx }, { email: rx }, { businessName: rx }];
    }
    const db = await getDb();
    const users = await db
      .collection("users")
      .find(filter, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ users });
  } catch (err) {
    console.error("admin users error", err);
    return res.status(500).json({ message: "Failed to load users." });
  }
});

// GET /api/admin/menu?search=&status=&category=
router.get("/menu", async (req, res) => {
  try {
    const { search, status, category } = req.query;
    const filter = {};
    if (status && MENU_STATUSES.includes(status)) filter.status = status;
    if (category) filter.category = category;
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: "i" };
      filter.$or = [{ itemName: rx }, { description: rx }, { location: rx }];
    }
    const db = await getDb();
    const items = await db
      .collection("menuItems")
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();
    const vendorIds = [...new Set(items.map((i) => String(i.vendorId)))];
    const vendors = await db
      .collection("users")
      .find(
        { _id: { $in: vendorIds.map((id) => toObjectId(id)).filter(Boolean) } },
        { projection: { password: 0 } }
      )
      .toArray();
    const vendorMap = new Map(vendors.map((v) => [String(v._id), v]));
    const shaped = items.map((item) => {
      const v = vendorMap.get(String(item.vendorId)) || {};
      return {
        ...item,
        images: item.images || [],
        vendorName: v.name || "",
        vendorBusinessName: v.businessName || "",
        vendorEmail: v.email || "",
        vendorSubscriptionPlan: v.subscriptionPlan || "free",
      };
    });
    return res.json({ items: shaped });
  } catch (err) {
    console.error("admin menu error", err);
    return res.status(500).json({ message: "Failed to load menu items." });
  }
});

// PATCH /api/admin/menu/:id/status
router.patch("/menu/:id/status", async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "menu item ID");
    const { status } = req.body || {};
    if (!MENU_STATUSES.includes(status)) {
      return res.status(400).json({
        message: `Status must be one of: ${MENU_STATUSES.join(", ")}.`,
      });
    }
    const db = await getDb();
    const result = await db
      .collection("menuItems")
      .updateOne({ _id: oid }, { $set: { status } });
    if (!result.matchedCount) {
      return res.status(404).json({ message: "Menu item not found." });
    }
    const item = await db.collection("menuItems").findOne({ _id: oid });
    return res.json({ item });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("admin menu status error", err);
    return res.status(500).json({ message: "Failed to update menu item status." });
  }
});

// DELETE /api/admin/menu/:id
router.delete("/menu/:id", async (req, res) => {
  try {
    const oid = requireObjectId(req.params.id, "menu item ID");
    const db = await getDb();
    const result = await db.collection("menuItems").deleteOne({ _id: oid });
    if (!result.deletedCount) {
      return res.status(404).json({ message: "Menu item not found." });
    }
    return res.json({ message: "Menu item deleted." });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error("admin menu delete error", err);
    return res.status(500).json({ message: "Failed to delete menu item." });
  }
});

// GET /api/admin/transactions (read-only)
router.get("/transactions", async (req, res) => {
  try {
    const db = await getDb();
    const transactions = await db
      .collection("transactions")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
    const vendorIds = [...new Set(transactions.map((t) => String(t.vendorId)))];
    const vendors = await db
      .collection("users")
      .find(
        { _id: { $in: vendorIds.map((id) => toObjectId(id)).filter(Boolean) } },
        { projection: { password: 0 } }
      )
      .toArray();
    const vendorMap = new Map(vendors.map((v) => [String(v._id), v]));
    const shaped = transactions.map((t) => {
      const v = vendorMap.get(String(t.vendorId)) || {};
      return {
        ...t,
        vendorName: v.name || "",
        vendorBusinessName: v.businessName || "",
        vendorEmail: v.email || "",
      };
    });
    return res.json({ transactions: shaped });
  } catch (err) {
    console.error("admin transactions error", err);
    return res.status(500).json({ message: "Failed to load transactions." });
  }
});

export default router;
