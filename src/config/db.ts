import { MongoClient, Db } from "mongodb";
import dotenv from "dotenv";

dotenv.config();

const uri = process.env.DATABASE_URL!;
const dbName = process.env.DATABASE_NAME!;

if (!uri || !dbName) {
  throw new Error("MongoDB environment variables are missing");
}

const client = new MongoClient(uri);

let database: Db;

export const connectDB = async (): Promise<Db> => {
  try {
    await client.connect();

    database = client.db(dbName);

    await database.command({ ping: 1 });

    console.log("MongoDB connected successfully!");

    return database;
  } catch (error) {
    console.error("MongoDB connection failed:", error);
    throw error;
  }
};

export const getDB = (): Db => {
  if (!database) {
    throw new Error("Database is not connected");
  }

  return database;
};
