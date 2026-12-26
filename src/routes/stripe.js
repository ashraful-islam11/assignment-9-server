// import express from "express";
// import Stripe from "stripe";
// import { getDb } from "../config/db.js";
// import { verifyJWT, requireRole } from "../middleware/auth.js";
// import { toObjectId } from "../utils/objectId.js";

// const router = express.Router();

// let stripeClient = null;
// function getStripe() {
//   if (!process.env.STRIPE_SECRET_KEY) {
//     throw Object.assign(new Error("Stripe is not configured."), { status: 500 });
//   }
//   if (!stripeClient) {
//     stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
//   }
//   return stripeClient;
// }

// function clientUrl() {
//   return (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");
// }

// // POST /api/stripe/create-checkout-session (vendor only)
// router.post(
//   "/create-checkout-session",
//   verifyJWT,
//   requireRole("vendor"),
//   async (req, res) => {
//     try {
//       const stripe = getStripe();
//       // Always use the authenticated vendor; never accept a vendorId from the body.
//       const vendorId = String(req.user._id);
//       const base = clientUrl();
//       const priceId = process.env.STRIPE_PREMIUM_PRICE_ID;

//       const usePriceId =
//         priceId && priceId.startsWith("price_") && !priceId.includes("replace");

//       const lineItems = usePriceId
//         ? [{ price: priceId, quantity: 1 }]
//         : [
//             {
//               price_data: {
//                 currency: "usd",
//                 product_data: { name: "PizzaHub Vendor Premium" },
//                 unit_amount: 1999,
//                 recurring: { interval: "month" },
//               },
//               quantity: 1,
//             },
//           ];

//       const session = await stripe.checkout.sessions.create({
//         mode: "subscription",
//         line_items: lineItems,
//         customer_email: req.user.email,
//         metadata: { vendorId },
//         subscription_data: { metadata: { vendorId } },
//         success_url: `${base}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
//         cancel_url: `${base}/payment/cancel`,
//       });

//       return res.json({ id: session.id, url: session.url });
//     } catch (err) {
//       console.error("stripe checkout error", err);
//       return res
//         .status(err.status || 500)
//         .json({ message: err.message || "Failed to create checkout session." });
//     }
//   }
// );

// function isRealWebhookSecret(secret) {
//   if (!secret) return false;
//   if (!secret.startsWith("whsec_")) return false;
//   if (secret.includes("pending") || secret.includes("replace")) return false;
//   return true;
// }

// // Raw-body webhook handler. Mounted in src/index.js BEFORE express.json().
// export async function stripeWebhookHandler(req, res) {
//   try {
//     const secret = process.env.STRIPE_WEBHOOK_SECRET;
//     let event;

//     if (isRealWebhookSecret(secret)) {
//       const signature = req.headers["stripe-signature"];
//       const stripe = getStripe();
//       try {
//         event = stripe.webhooks.constructEvent(req.body, signature, secret);
//       } catch (err) {
//         console.error("webhook signature error", err.message);
//         return res.status(400).send(`Webhook Error: ${err.message}`);
//       }
//     } else if (process.env.NODE_ENV === "production") {
//       // Never accept unsigned webhook payloads in production.
//       console.error(
//         "STRIPE_WEBHOOK_SECRET is missing or still a placeholder in production"
//       );
//       return res
//         .status(503)
//         .json({ message: "Stripe webhook is not configured." });
//     } else {
//       // Local/dev fallback while the webhook secret is a placeholder.
//       try {
//         const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : req.body;
//         event = typeof raw === "string" ? JSON.parse(raw) : raw;
//       } catch {
//         return res.status(400).json({ message: "Invalid webhook payload." });
//       }
//     }

//     if (!event || event.type !== "checkout.session.completed") {
//       return res.json({ received: true });
//     }

//     const session = event.data?.object || {};
//     const vendorIdString = session.metadata?.vendorId;
//     const vendorOid = toObjectId(vendorIdString);
//     if (!vendorOid) {
//       return res.json({ received: true, skipped: "missing vendorId" });
//     }

//     const db = await getDb();
//     const now = new Date();
//     const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

//     // Idempotent insert keyed by stripeSessionId (unique sparse index).
//     await db.collection("transactions").updateOne(
//       { stripeSessionId: session.id },
//       {
//         $setOnInsert: {
//           vendorId: vendorOid,
//           plan: "premium",
//           amount: typeof session.amount_total === "number" ? session.amount_total / 100 : 19.99,
//           currency: session.currency || "usd",
//           stripeSessionId: session.id,
//           stripeSubscriptionId: session.subscription || null,
//           status: session.payment_status || "paid",
//           createdAt: now,
//         },
//       },
//       { upsert: true }
//     );

//     await db.collection("users").updateOne(
//       { _id: vendorOid },
//       {
//         $set: {
//           subscriptionPlan: "premium",
//           subscriptionExpiresAt: expiresAt,
//         },
//       }
//     );

//     return res.json({ received: true });
//   } catch (err) {
//     console.error("stripe webhook error", err);
//     return res.status(500).json({ message: "Webhook handler failed." });
//   }
// }

// export default router;


import express from "express";
import Stripe from "stripe";
import { getDb } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { toObjectId } from "../utils/objectId.js";

const router = express.Router();

let stripeClient = null;
function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw Object.assign(new Error("Stripe is not configured."), { status: 500 });
  }
  if (!stripeClient) {
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
}

function clientUrl() {
  return (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");
}

function isRealWebhookSecret(secret) {
  if (!secret) return false;
  if (!secret.startsWith("whsec_")) return false;
  if (secret.includes("pending") || secret.includes("replace")) return false;
  return true;
}

// POST /api/stripe/create-checkout-session (vendor only)
router.post(
  "/create-checkout-session",
  verifyJWT,
  requireRole("vendor"),
  async (req, res) => {
    try {
      const stripe = getStripe();
      // Always use the authenticated vendor; never accept a vendorId from the body.
      const vendorId = String(req.user._id);
      const base = clientUrl();
      const priceId = process.env.STRIPE_PREMIUM_PRICE_ID;

      const usePriceId =
        priceId && priceId.startsWith("price_") && !priceId.includes("replace");

      const lineItems = usePriceId
        ? [{ price: priceId, quantity: 1 }]
        : [
            {
              price_data: {
                currency: "usd",
                product_data: { name: "PizzaHub Vendor Premium" },
                unit_amount: 1999,
                recurring: { interval: "month" },
              },
              quantity: 1,
            },
          ];

      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        line_items: lineItems,
        customer_email: req.user.email,
        metadata: { vendorId },
        subscription_data: { metadata: { vendorId } },
        success_url: `${base}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/payment/cancel`,
      });

      return res.json({ id: session.id, url: session.url });
    } catch (err) {
      console.error("stripe checkout error", err);
      return res
        .status(err.status || 500)
        .json({ message: err.message || "Failed to create checkout session." });
    }
  }
);

// Raw-body webhook handler. Mounted in src/index.js BEFORE express.json().
export async function stripeWebhookHandler(req, res) {
  try {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    let event;

    if (isRealWebhookSecret(secret)) {
      const signature = req.headers["stripe-signature"];
      const stripe = getStripe();
      try {
        event = stripe.webhooks.constructEvent(req.body, signature, secret);
      } catch (err) {
        console.error("webhook signature error", err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
      }
    } else if (process.env.NODE_ENV === "production") {
      // Never accept unsigned webhook payloads in production.
      console.error(
        "STRIPE_WEBHOOK_SECRET is missing or still a placeholder in production"
      );
      return res
        .status(503)
        .json({ message: "Stripe webhook is not configured." });
    } else {
      // Local/dev fallback while the webhook secret is a placeholder.
      try {
        const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : req.body;
        event = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch {
        return res.status(400).json({ message: "Invalid webhook payload." });
      }
    }

    if (!event || !event.type) {
      return res.json({ received: true });
    }

    const db = await getDb();
    const now = new Date();

    if (event.type === "checkout.session.completed") {
      const session = event.data?.object || {};
      const vendorOid = toObjectId(session.metadata?.vendorId);
      if (!vendorOid) {
        return res.json({ received: true, skipped: "missing vendorId" });
      }

      const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      // Idempotent insert keyed by stripeSessionId (unique sparse index).
      await db.collection("transactions").updateOne(
        { stripeSessionId: session.id },
        {
          $setOnInsert: {
            vendorId: vendorOid,
            plan: "premium",
            amount:
              typeof session.amount_total === "number"
                ? session.amount_total / 100
                : 19.99,
            currency: session.currency || "usd",
            stripeSessionId: session.id,
            stripeSubscriptionId: session.subscription || null,
            stripeCustomerId: session.customer || null,
            status: session.payment_status || "paid",
            createdAt: now,
          },
        },
        { upsert: true }
      );

      await db.collection("users").updateOne(
        { _id: vendorOid },
        {
          $set: {
            subscriptionPlan: "premium",
            subscriptionStatus: "active",
            stripeCustomerId: session.customer || null,
            stripeSubscriptionId: session.subscription || null,
            subscriptionExpiresAt: expiresAt,
          },
        }
      );

      return res.json({ received: true });
    }

    if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated"
    ) {
      const subscription = event.data?.object || {};
      const vendorOid = toObjectId(subscription.metadata?.vendorId);
      if (!vendorOid) {
        return res.json({ received: true, skipped: "missing vendorId" });
      }

      const isActive =
        subscription.status === "active" || subscription.status === "trialing";
      const expiresAt = subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000)
        : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      await db.collection("users").updateOne(
        { _id: vendorOid },
        {
          $set: {
            subscriptionPlan: isActive ? "premium" : "free",
            subscriptionStatus: subscription.status || "inactive",
            stripeCustomerId: subscription.customer || null,
            stripeSubscriptionId: subscription.id || null,
            subscriptionExpiresAt: expiresAt,
          },
        }
      );

      return res.json({ received: true });
    }

    if (event.type === "customer.subscription.deleted") {
      const subscription = event.data?.object || {};
      const vendorOid = toObjectId(subscription.metadata?.vendorId);
      if (!vendorOid) {
        return res.json({ received: true, skipped: "missing vendorId" });
      }

      await db.collection("users").updateOne(
        { _id: vendorOid },
        {
          $set: {
            subscriptionPlan: "free",
            subscriptionStatus: "canceled",
            subscriptionExpiresAt: now,
          },
        }
      );

      return res.json({ received: true });
    }

    return res.json({ received: true });
  } catch (err) {
    console.error("stripe webhook error", err);
    return res.status(500).json({ message: "Webhook handler failed." });
  }
}

export default router;