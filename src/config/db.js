import { MongoClient, Db } from "mongodb";
import dotenv from "dotenv";
dotenv.config();
const uri = process.env.DATABASE_URL;
const dbName = process.env.DATABASE_NAME;
if (!uri || !dbName) {
    throw new Error("MongoDB environment variables are missing");
}
const client = new MongoClient(uri);
let database;
export const connectDB = async () => {
    try {
        await client.connect();
        database = client.db(dbName);
        await database.command({ ping: 1 });
        console.log("MongoDB connected successfully!");
        return database;
    }
    catch (error) {
        console.error("MongoDB connection failed:", error);
        throw error;
    }
};
export const getDB = () => {
    if (!database) {
        throw new Error("Database is not connected");
    }
    return database;
};
// Function to create indexes for collections
export const createIndexes = async () => {
    const db = getDB();
    // Menu Items Indexes
    await db.collection("menuItems").createIndexes([
        { key: { vendorId: 1 } },
        { key: { status: 1, isAvailable: 1 } },
        { key: { category: 1 } },
        { key: { location: 1 } },
        { key: { price: 1 } },
        { key: { createdAt: -1 } },
        {
            key: { itemName: "text", description: "text" },
            name: "menu_search_index",
        },
    ]);
    // Orders Indexes
    await db.collection("orders").createIndexes([
        { key: { customerId: 1, createdAt: -1 } },
        { key: { vendorId: 1, status: 1 } },
        { key: { itemId: 1 } },
        { key: { deliveryDate: 1 } },
        { key: {
                customerId: 1,
                itemId: 1,
                deliveryDate: 1,
                status: 1,
            } }
    ]);
    // Transactions Indexes
    await db.collection("transactions").createIndexes([
        { key: { vendorId: 1, createdAt: -1 } },
        {
            key: { stripeSessionId: 1 },
            unique: true,
        },
        { key: { status: 1 } },
    ]);
    console.log("MongoDB indexes created successfully!");
};
//# sourceMappingURL=db.js.map