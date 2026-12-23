# PizzaHub Server

Backend API for **PizzaHub — Pizza Ordering & Delivery Platform**, built with **Node.js, Express.js, and the official `mongodb` driver** (no Mongoose). Pure JavaScript ES Modules (`"type": "module"`).

## Features

- JWT authentication with httpOnly cookie + Bearer token support, role-based authorization (`vendor`, `customer`, `admin`), Google ID token verification, profile updates.
- Public menu browsing with search, category/location filters, price sorting, and Premium vendor priority.
- Vendor menu management with Free plan limit (3 active items) and unlimited Premium items.
- Customer ordering without online payment, duplicate/self-order protection, cancel pending orders.
- Vendor order management (accept/reject pending orders once).
- Stripe subscription checkout for vendors (Free → Premium) plus raw-body idempotent webhook activation.
- Admin dashboard APIs for overview analytics, users, menu moderation, and read-only transactions.
- Four business collections only: `users`, `menuItems`, `orders`, `transactions` in the `pizzahub` database.

## Tech Stack

- Node.js 18+, Express 5, official `mongodb` driver, `jsonwebtoken`, `bcryptjs`, `stripe`, `cors`, `dotenv`.

## Project Structure

```
pizza-server/
├── api/index.js               # Vercel serverless entry (exports the Express app)
├── vercel.json                # Rewrites all routes to api/index.js
├── src/
│   ├── index.js               # Express app, CORS, webhook raw body, routes, listen guard
│   ├── seedAdmin.js           # CLI script to create/update one admin account
│   ├── config/db.js           # Cached MongoClient + getDb() for serverless cold starts
│   ├── middleware/auth.js     # verifyJWT, optionalVerifyJWT, requireRole
│   ├── utils/objectId.js      # Safe ObjectId validator (400 on invalid IDs)
│   ├── utils/constants.js     # Categories, statuses, plan helpers
│   └── routes/
│       ├── auth.js
│       ├── menu.js
│       ├── orders.js
│       ├── stripe.js
│       └── admin.js
├── .env.example
└── package.json
```

## Environment Variables

Copy `.env.example` to `.env`:

| Variable | Purpose |
| --- | --- |
| `PORT` | Local server port (default `5000`) |
| `CLIENT_URL` | Frontend base URL used for CORS and Stripe redirects |
| `MONGO_URI` | MongoDB connection string |
| `JWT_SECRET` | Secret used to sign/verify JWTs |
| `STRIPE_SECRET_KEY` | Stripe secret key |
| `STRIPE_PREMIUM_PRICE_ID` | Recurring Premium price ID (falls back to inline $19.99/month price if missing) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (placeholder skips signature verification for local dev) |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Optional inputs for `npm run seed-admin` only |

## Commands

```bash
npm install
npm run dev          # node --watch src/index.js
npm start            # node src/index.js
npm run seed-admin   # CLI admin seeding (requires ADMIN_EMAIL & ADMIN_PASSWORD or args)
```

Syntax check all files:

```bash
node --check src/index.js
```

## API Overview

Base URL locally: `http://localhost:5000`

### Health

- `GET /health` → `{ "ok": true }`

### Auth (`/api/auth`)

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/register` | Public | Only `vendor` or `customer`; `admin` rejected with 403. Password: 6+ chars, 1 uppercase, 1 lowercase. |
| POST | `/login` | Public | Email + password |
| POST | `/google` | Public | Google ID token `credential` verified via Google tokeninfo |
| POST | `/logout` | Public | Clears auth cookie |
| GET | `/me` | Auth | Reload-safe session restore |
| PATCH | `/profile` | Auth | Updates `name`, `image`, vendor `businessName`; strips `role` and `subscriptionPlan` |

### Menu (`/api/menu`)

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/` | Public | Only `approved` items + vendor info. Query params: `search`, `category`, `location`, `sort=price_asc\|price_desc`. Premium vendors sorted first. |
| GET | `/vendor/mine` | Vendor | All own items with any status |
| POST | `/` | Vendor | Creates item with `status: "pending"`; Free plan max 3 pending/approved items |
| GET | `/:id` | Optional auth | Approved items public. Vendor requesting another vendor's item gets 403 `"Vendors cannot view details or order another vendor's pizza."`. Invalid ID → 400, missing → 404, non-approved hidden from public. |
| PATCH | `/:id` | Vendor owner | Edit own item (status not editable by vendor) |
| DELETE | `/:id` | Vendor owner | Delete own item |

### Orders (`/api/orders`)

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/` | Customer | No Stripe. Vendors get 403 `"Vendors cannot place customer orders."`; admins get 403. Only approved items; blocks self-order and duplicate active `itemId` + `deliveryDate`. |
| GET | `/mine` | Customer | Own orders with item/vendor info |
| PATCH | `/:id/cancel` | Customer owner | Only `pending` orders |
| GET | `/vendor` | Vendor | Orders for own store with customer info |
| PATCH | `/:id/status` | Vendor owner | `accepted` or `rejected`; only from `pending`, applied once |

### Stripe (`/api/stripe` + webhook)

- `POST /api/stripe/create-checkout-session` — vendor only; uses authenticated vendor ID in metadata, never trusts client-sent vendor ID; redirects to `CLIENT_URL/payment/success` and `/payment/cancel`.
- `POST /api/webhooks/stripe` — mounted with `express.raw({ type: "application/json" })` **before** `express.json()`. Verifies signature when `STRIPE_WEBHOOK_SECRET` is a real `whsec_...` value, inserts `transactions` idempotently by `stripeSessionId`, and sets `users.subscriptionPlan = "premium"`. The frontend success redirect never activates Premium.

### Admin (`/api/admin`, all admin-only)

- `GET /overview` — stats + charts data
- `GET /users?search=&role=`
- `GET /menu?search=&status=&category=`
- `PATCH /menu/:id/status` — `pending | approved | rejected | inactive`
- `DELETE /menu/:id`
- `GET /transactions` — read-only (no edit/delete endpoints)

## JWT Middleware Flow

1. Token is read from `Authorization: Bearer <token>` first, then the `pizzahub_token` cookie.
2. `verifyJWT` verifies with `JWT_SECRET`, extracts `sub`, loads the user fresh from `users` (excluding `password`), and attaches `req.user`. Missing/invalid/expired token → `401`. Client-sent roles or user IDs are never trusted.
3. `optionalVerifyJWT` attaches `req.user` when a valid token is present and otherwise continues anonymously (used by public menu details).
4. `requireRole(...roles)` returns `403` when `req.user.role` is not allowed.
5. Auth responses also set an httpOnly cookie (`SameSite=None; Secure` in production) so `/api/auth/me` restores sessions after reload.

## Database Collections

1. `users` — `name`, `email` (lowercase unique), `password`, `image`, `role`, `isBlocked`, `businessName`, `subscriptionPlan`, `subscriptionExpiresAt`, `createdAt`
2. `menuItems` — `vendorId`, `itemName`, `category`, `description`, `price`, `location`, `images`, `status`, `createdAt`
3. `orders` — `itemId`, `vendorId`, `customerId`, `deliveryDate`, `deliveryAddress`, `message`, `status`, `createdAt`
4. `transactions` — `vendorId`, `plan`, `amount`, `currency`, `stripeSessionId` (sparse unique), `stripeSubscriptionId`, `status`, `createdAt`

## Seeding an Admin

Admin accounts cannot be created via public signup.

```bash
ADMIN_EMAIL=admin@pizzahub.com ADMIN_PASSWORD=Admin123 npm run seed-admin
# or
node src/seedAdmin.js admin@pizzahub.com Admin123 "Admin Name"
```

## Deployment (Vercel)

1. Push this folder as its own repository.
2. Import it in Vercel as a project; `vercel.json` routes everything to `api/index.js`.
3. Add all env vars in Vercel Project Settings (`MONGO_URI`, `JWT_SECRET`, `CLIENT_URL`, `STRIPE_*`, `GOOGLE_*`). Set `CLIENT_URL` to the deployed frontend URL.
4. After deployment, create/update the Stripe webhook endpoint to `https://<your-server-domain>/api/webhooks/stripe` for `checkout.session.completed`, then set the real `STRIPE_WEBHOOK_SECRET`.
5. Allow MongoDB Atlas network access from Vercel (or `0.0.0.0/0`).
6. Run `seed-admin` locally pointed at the production `MONGO_URI`, or run it in an environment with access to the DB.
7. Never commit `.env` files.
