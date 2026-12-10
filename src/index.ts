
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { connectDB, createIndexes, getDB } from "./config/db.js";
import {
  verifyToken,
} from "./middlewares/auth.js";
import type { AuthenticatedRequest } from "./middlewares/auth.js";
import { authorizeRoles, } from "./middlewares/role.js";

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

// Any authenticated user
app.get(
  "/api/test-auth",
  verifyToken,
  (req: AuthenticatedRequest, res) => {
    res.json({
      success: true,
      message: "Authentication successful",
      user: req.user,
    });
  }
);

// Admin only
app.get(
  "/api/test-admin",
  verifyToken,
  authorizeRoles("admin"),
  (req, res) => {
    res.json({
      success: true,
      message: "Welcome Admin!",
    });
  }
);

// Vendor only
app.get(
  "/api/test-vendor",
  verifyToken,
  authorizeRoles("vendor"),
  (req, res) => {
    res.json({
      success: true,
      message: "Welcome Vendor!",
    });
  }
);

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