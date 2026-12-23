import { MongoClient } from "mongodb";

let clientPromise = null;
let indexesReady = false;

function getClientPromise() {
  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is not configured");
  }
  if (!clientPromise) {
    const client = new MongoClient(process.env.MONGO_URI, {
      maxPoolSize: 10,
    });
    clientPromise = client.connect().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

async function ensureOneIndex(db, collection, keys, options, label) {
  try {
    await db.collection(collection).createIndex(keys, options);
  } catch (err) {
    // Existing equivalent indexes may have a different name; log and continue.
    console.error(`MongoDB index warning (${label}):`, err.message);
  }
}

async function ensureIndexes(db) {
  if (indexesReady) return;
  await ensureOneIndex(
    db,
    "users",
    { email: 1 },
    { unique: true, name: "unique_user_email" },
    "users.email"
  );
  await ensureOneIndex(
    db,
    "transactions",
    { stripeSessionId: 1 },
    { unique: true, sparse: true, name: "unique_stripe_session" },
    "transactions.stripeSessionId"
  );
  await ensureOneIndex(
    db,
    "menuItems",
    { status: 1, vendorId: 1, createdAt: -1 },
    { name: "menu_status_vendor_created" },
    "menuItems"
  );
  await ensureOneIndex(
    db,
    "orders",
    { customerId: 1, createdAt: -1 },
    { name: "orders_customer_created" },
    "orders.customer"
  );
  await ensureOneIndex(
    db,
    "orders",
    { vendorId: 1, createdAt: -1 },
    { name: "orders_vendor_created" },
    "orders.vendor"
  );
  indexesReady = true;
}

export async function getDb() {
  const client = await getClientPromise();
  const db = client.db(); // uses database name from MONGO_URI (pizzahub)
  await ensureIndexes(db);
  return db;
}

export async function closeDb() {
  if (clientPromise) {
    const client = await clientPromise;
    await client.close();
    clientPromise = null;
    indexesReady = false;
  }
}
