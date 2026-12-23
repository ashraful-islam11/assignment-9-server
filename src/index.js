import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "path";
import { pathToFileURL } from "url";
import authRoutes from "./routes/auth.js";
import menuRoutes from "./routes/menu.js";
import orderRoutes from "./routes/orders.js";
import stripeRoutes, { stripeWebhookHandler } from "./routes/stripe.js";
import adminRoutes from "./routes/admin.js";

const app = express();

const allowedOrigins = [
  process.env.CLIENT_URL,
  "http://localhost:3000",
  "https://pizzahub-sage.vercel.app",
]
  .filter(Boolean)
  .map((u) => u.replace(/\/$/, ""));

app.set("trust proxy", 1);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const clean = origin.replace(/\/$/, "");
      if (allowedOrigins.includes(clean)) return callback(null, true);
      return callback(new Error(`CORS not allowed for origin: ${origin}`));
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

// Stripe webhook MUST receive the raw body and be mounted before express.json().
app.post(
  "/api/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhookHandler
);

app.use(express.json({ limit: "10mb" }));

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

app.use("/api/auth", authRoutes);
app.use("/api/menu", menuRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/stripe", stripeRoutes);
app.use("/api/admin", adminRoutes);

// Clean JSON 404
app.use((req, res) => {
  res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Global error handler
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.message && err.message.startsWith("CORS not allowed")) {
    return res.status(403).json({ message: err.message });
  }
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error("Unhandled error:", err);
  return res.status(status).json({
    message: err.expose || status < 500 ? err.message : "Internal server error",
  });
});

function isRunDirectly() {
  if (!process.argv[1]) return false;
  try {
    const entry = pathToFileURL(path.resolve(process.argv[1])).href;
    return import.meta.url.toLowerCase() === entry.toLowerCase();
  } catch {
    return false;
  }
}

if (isRunDirectly()) {
  const port = process.env.PORT || 5000;
  app.listen(port, () => {
    console.log(`PizzaHub server running on http://localhost:${port}`);
  });
}

export default app;
