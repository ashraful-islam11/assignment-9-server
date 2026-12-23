import "dotenv/config";
import bcrypt from "bcryptjs";
import { getDb, closeDb } from "./config/db.js";
import { validatePassword } from "./routes/auth.js";

async function main() {
  const email = (
    process.env.ADMIN_EMAIL ||
    process.argv[2] ||
    ""
  )
    .trim()
    .toLowerCase();
  const password = process.env.ADMIN_PASSWORD || process.argv[3] || "";
  const name = process.env.ADMIN_NAME || process.argv[4] || "PizzaHub Admin";

  if (!email || !password) {
    console.error(
      "Usage: ADMIN_EMAIL=admin@pizzahub.com ADMIN_PASSWORD=Admin123 npm run seed-admin\n" +
        "   or: node src/seedAdmin.js admin@pizzahub.com Admin123 \"Admin Name\""
    );
    process.exit(1);
  }

  const pwError = validatePassword(password);
  if (pwError) {
    console.error(pwError);
    process.exit(1);
  }

  const db = await getDb();
  const users = db.collection("users");
  const existing = await users.findOne({ email });
  const hashed = await bcrypt.hash(password, 10);

  if (existing) {
    await users.updateOne(
      { _id: existing._id },
      {
        $set: {
          name,
          password: hashed,
          role: "admin",
          isBlocked: false,
          subscriptionPlan: "free",
        },
      }
    );
    console.log(`Admin account updated: ${email}`);
  } else {
    await users.insertOne({
      name,
      email,
      password: hashed,
      image: "",
      role: "admin",
      isBlocked: false,
      subscriptionPlan: "free",
      subscriptionExpiresAt: null,
      createdAt: new Date(),
    });
    console.log(`Admin account created: ${email}`);
  }
  await closeDb();
}

main().catch(async (err) => {
  console.error("Failed to seed admin:", err);
  try {
    await closeDb();
  } catch {
    // ignore
  }
  process.exit(1);
});
