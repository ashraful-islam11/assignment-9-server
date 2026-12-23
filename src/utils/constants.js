export const MENU_CATEGORIES = [
  "Classic Pizzas",
  "Vegetarian Pizzas",
  "Meat Lovers",
  "Specialty / Gourmet Pizzas",
  "Sides & Appetizers",
  "Beverages & Desserts",
];

export const ORDER_STATUSES = ["pending", "accepted", "rejected", "cancelled"];
export const MENU_STATUSES = ["pending", "approved", "rejected", "inactive"];
export const USER_ROLES = ["vendor", "customer", "admin"];
export const FREE_PLAN_MENU_LIMIT = 3;

export function isPremiumUser(user) {
  if (!user || user.subscriptionPlan !== "premium") return false;
  if (!user.subscriptionExpiresAt) return true;
  return new Date(user.subscriptionExpiresAt).getTime() > Date.now();
}
