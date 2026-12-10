import { ObjectId } from "mongodb";
export type UserRole = "admin" | "vendor" | "customer";
export type SubscriptionPlan = "free" | "premium";
export type MenuCategory = "classic-pizza" | "vegetarian-pizza" | "meat-lovers" | "specialty-pizza" | "sides" | "beverages-desserts";
export type MenuStatus = "pending" | "approved" | "rejected" | "inactive";
export type OrderStatus = "pending" | "accepted" | "rejected" | "cancelled";
export interface MenuItem {
    _id?: ObjectId;
    vendorId: string;
    itemName: string;
    category: MenuCategory;
    description: string;
    price: number;
    location: string;
    images: string[];
    status: MenuStatus;
    isAvailable: boolean;
    createdAt: Date;
    updatedAt: Date;
}
export interface Order {
    _id?: ObjectId;
    itemId: ObjectId;
    vendorId: string;
    customerId: string;
    deliveryDate: Date;
    deliveryAddress: string;
    message?: string;
    status: OrderStatus;
    createdAt: Date;
    updatedAt: Date;
}
export interface Transaction {
    _id?: ObjectId;
    vendorId: string;
    plan: SubscriptionPlan;
    amount: number;
    currency: string;
    stripeSessionId: string;
    stripeSubscriptionId?: string;
    status: "pending" | "paid" | "failed" | "cancelled";
    createdAt: Date;
}
//# sourceMappingURL=index.d.ts.map