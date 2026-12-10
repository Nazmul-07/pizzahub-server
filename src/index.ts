
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { connectDB, createIndexes, getDB } from "./config/db.js";

dotenv.config();

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
  })
);

app.use(express.json());

app.get("/", (req, res) => {
  res.send("PizzaHub Server is Running! 🍕");
});


const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();
    await createIndexes();
    app.listen(PORT, () => {
      console.log(`PizzaHub server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

startServer();