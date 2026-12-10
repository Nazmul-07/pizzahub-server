import express from "express";
import cors from "cors";
import multer from "multer";
import axios from "axios";
import FormData from "form-data";
import { ObjectId } from "mongodb";

import dotenv from "dotenv";
import { connectDB, createIndexes, getDB } from "./config/db.js";
import {
  verifyToken,
} from "./middlewares/auth.js";
import type { AuthenticatedRequest } from "./middlewares/auth.js";
import { authorizeRoles, } from "./middlewares/role.js";
import type { MenuItem } from "./types/index.js";

dotenv.config();

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
  })
);

app.use(express.json());

// Multer configuration for file uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed"));
    }

    cb(null, true);
  },
});

// Upload image to ImgBB
const uploadToImgBB = async (file: Express.Multer.File) => {
  const apiKey = process.env.IMGBB_API_KEY;

  if (!apiKey) {
    throw new Error("ImgBB API key is missing");
  }

  const form = new FormData();

  form.append("image", file.buffer, {
    filename: file.originalname,
    contentType: file.mimetype,
  });

  const response = await axios.post(
    `https://api.imgbb.com/1/upload?key=${apiKey}`,
    form,
    {
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
    }
  );

  return response.data.data.url as string;
};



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

// Customer only
app.post(
  "/api/menu-items",
  verifyToken,
  authorizeRoles("vendor"),
  upload.array("images", 5),
  async (req: AuthenticatedRequest, res) => {
    try {
      const files = req.files as Express.Multer.File[];

      if (!files || files.length === 0) {
        return res.status(400).json({
          success: false,
          message: "At least one image is required",
        });
      }

      const {
        itemName,
        category,
        description,
        price,
        location,
      } = req.body;

      const allowedCategories = [
        "classic-pizza",
        "vegetarian-pizza",
        "meat-lovers",
        "specialty-pizza",
        "sides",
        "beverages-desserts",
      ];

      if (
        !itemName?.trim() ||
        !description?.trim() ||
        !location?.trim() ||
        !allowedCategories.includes(category) ||
        !Number.isFinite(Number(price)) ||
        Number(price) <= 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item information",
        });
      }

      const images = await Promise.all(
        files.map((file) => uploadToImgBB(file))
      );

      const db = getDB();

      const newItem: MenuItem = {
        vendorId: req.user!.id,
        itemName: itemName.trim(),
        category,
        description: description.trim(),
        price: Number(price),
        location: location.trim(),
        images,
        status: "pending",
        isAvailable: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await db
        .collection<MenuItem>("menuItems")
        .insertOne(newItem);

      res.status(201).json({
        success: true,
        message: "Menu item submitted for admin approval",
        data: {
          ...newItem,
          _id: result.insertedId,
        },
      });
    } catch (error) {
      console.error("Create menu item error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to create menu item",
      });
    }
  }
);

// Menu item creation route for vendors
app.post(
  "/api/menu-items",
  verifyToken,
  authorizeRoles("vendor"),
  upload.array("images", 5),
  async (req: AuthenticatedRequest, res) => {
    try {
      const files = req.files as Express.Multer.File[];

      if (!files || files.length === 0) {
        return res.status(400).json({
          success: false,
          message: "At least one image is required",
        });
      }

      const {
        itemName,
        category,
        description,
        price,
        location,
      } = req.body;

      const allowedCategories = [
        "classic-pizza",
        "vegetarian-pizza",
        "meat-lovers",
        "specialty-pizza",
        "sides",
        "beverages-desserts",
      ];

      if (
        !itemName?.trim() ||
        !description?.trim() ||
        !location?.trim() ||
        !allowedCategories.includes(category) ||
        !Number.isFinite(Number(price)) ||
        Number(price) <= 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item information",
        });
      }

      const images = await Promise.all(
        files.map((file) => uploadToImgBB(file))
      );

      const db = getDB();

      const newItem: MenuItem = {
        vendorId: req.user!.id,
        itemName: itemName.trim(),
        category,
        description: description.trim(),
        price: Number(price),
        location: location.trim(),
        images,
        status: "pending",
        isAvailable: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await db
        .collection<MenuItem>("menuItems")
        .insertOne(newItem);

      res.status(201).json({
        success: true,
        message: "Menu item submitted for admin approval",
        data: {
          ...newItem,
          _id: result.insertedId,
        },
      });
    } catch (error) {
      console.error("Create menu item error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to create menu item",
      });
    }
  }
);

// Get menu items with filtering, sorting, and pagination
app.get("/api/menu-items", async (req, res) => {
  try {
    const db = getDB();

    const {
      search,
      category,
      location,
      minPrice,
      maxPrice,
      sort = "desc",
      page = "1",
      limit = "12",
    } = req.query;

    const currentPage = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 12));

    const filter: any = {
      status: "approved",
      isAvailable: true,
    };

    if (search && typeof search === "string") {
      filter.$text = { $search: search };
    }

    if (category && typeof category === "string") {
      filter.category = category;
    }

    if (location && typeof location === "string") {
      filter.location = {
        $regex: location,
        $options: "i",
      };
    }

    if (minPrice || maxPrice) {
      filter.price = {};

      if (minPrice) filter.price.$gte = Number(minPrice);
      if (maxPrice) filter.price.$lte = Number(maxPrice);
    }

    const sortOrder = sort === "asc" ? 1 : -1;

    const collection = db.collection("menuItems");

    const [items, total] = await Promise.all([
      collection
        .find(filter)
        .sort({ price: sortOrder })
        .skip((currentPage - 1) * pageSize)
        .limit(pageSize)
        .toArray(),

      collection.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: items,
      pagination: {
        total,
        page: currentPage,
        limit: pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    console.error("Browse menu error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to fetch menu items",
    });
  }
});

// Get a single menu item by ID
app.get(
  "/api/menu-items/:id",
  verifyToken,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (typeof id !== "string" || !ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item ID",
        });
      }

      const db = getDB();

      const item = await db.collection("menuItems").findOne({
        _id: new ObjectId(id),
        status: "approved",
        isAvailable: true,
      });

      if (!item) {
        return res.status(404).json({
          success: false,
          message: "Menu item not found",
        });
      }

      res.status(200).json({
        success: true,
        data: item,
      });
    } catch (error) {
      console.error("Get menu item error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch menu item",
      });
    }
  }
);

// Get vendor's menu items
app.get(
  "/api/vendor/menu-items",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDB();

      const items = await db
        .collection("menuItems")
        .find({ vendorId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        data: items,
      });
    } catch (error) {
      console.error("Get vendor items error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch vendor menu items",
      });
    }
  }
);

// Update a menu item by ID
app.patch(
  "/api/menu-items/:id",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (typeof id !== "string" || !ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item ID",
        });
      }

      const {
        itemName,
        category,
        description,
        price,
        location,
        isAvailable,
      } = req.body;

      const allowedCategories = [
        "classic-pizza",
        "vegetarian-pizza",
        "meat-lovers",
        "specialty-pizza",
        "sides",
        "beverages-desserts",
      ];

      const updateData: Record<string, unknown> = {};

      if (itemName !== undefined) {
        if (typeof itemName !== "string" || !itemName.trim()) {
          return res.status(400).json({
            success: false,
            message: "Invalid item name",
          });
        }
        updateData.itemName = itemName.trim();
      }

      if (category !== undefined) {
        if (!allowedCategories.includes(category)) {
          return res.status(400).json({
            success: false,
            message: "Invalid category",
          });
        }
        updateData.category = category;
      }

      if (description !== undefined) {
        if (typeof description !== "string" || !description.trim()) {
          return res.status(400).json({
            success: false,
            message: "Invalid description",
          });
        }
        updateData.description = description.trim();
      }

      if (price !== undefined) {
        if (!Number.isFinite(Number(price)) || Number(price) <= 0) {
          return res.status(400).json({
            success: false,
            message: "Invalid price",
          });
        }
        updateData.price = Number(price);
      }

      if (location !== undefined) {
        if (typeof location !== "string" || !location.trim()) {
          return res.status(400).json({
            success: false,
            message: "Invalid location",
          });
        }
        updateData.location = location.trim();
      }

      if (isAvailable !== undefined) {
        if (typeof isAvailable !== "boolean") {
          return res.status(400).json({
            success: false,
            message: "Invalid availability value",
          });
        }
        updateData.isAvailable = isAvailable;
      }

      if (Object.keys(updateData).length === 0) {
        return res.status(400).json({
          success: false,
          message: "No valid fields provided",
        });
      }

      updateData.updatedAt = new Date();

      const db = getDB();

      const result = await db.collection("menuItems").updateOne(
        {
          _id: new ObjectId(id),
          vendorId: req.user!.id,
        },
        {
          $set: updateData,
        }
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Menu item not found or access denied",
        });
      }

      res.status(200).json({
        success: true,
        message: "Menu item updated successfully",
      });
    } catch (error) {
      console.error("Update menu item error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to update menu item",
      });
    }
  }
);

// Delete a menu item by ID
app.delete(
  "/api/menu-items/:id",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (typeof id !== "string" || !ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item ID",
        });
      }

      const db = getDB();

      const result = await db.collection("menuItems").deleteOne({
        _id: new ObjectId(id),
        vendorId: req.user!.id,
      });

      if (result.deletedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Menu item not found or access denied",
        });
      }

      res.status(200).json({
        success: true,
        message: "Menu item deleted successfully",
      });
    } catch (error) {
      console.error("Delete menu item error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to delete menu item",
      });
    }
  }
);

// Admin: Get all menu items with filtering and search
app.get(
  "/api/admin/menu-items",
  verifyToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const db = getDB();

      const { status, search } = req.query;

      const filter: Record<string, any> = {};

      if (status && typeof status === "string") {
        filter.status = status;
      }

      if (search && typeof search === "string") {
        filter.itemName = {
          $regex: search,
          $options: "i",
        };
      }

      const items = await db
        .collection("menuItems")
        .find(filter)
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        data: items,
      });
    } catch (error) {
      console.error("Admin menu error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch menu items",
      });
    }
  }
);

// Admin: Approve or reject a menu item
app.patch(
  "/api/admin/menu-items/:id/status",
  verifyToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (typeof id !== "string" || !ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item ID",
        });
      }

      if (!["approved", "rejected"].includes(status)) {
        return res.status(400).json({
          success: false,
          message: "Status must be approved or rejected",
        });
      }

      const db = getDB();

      const menuItems = db.collection("menuItems");
      const users = db.collection("users");

      const item = await menuItems.findOne({
        _id: new ObjectId(id),
        status: "pending",
      });

      if (!item) {
        return res.status(404).json({
          success: false,
          message: "Pending menu item not found",
        });
      }

      if (status === "approved") {
        const vendor = await users.findOne({
          $or: [
            { _id: item.vendorId },
            { id: item.vendorId },
          ],
        });

        if (!vendor) {
          return res.status(404).json({
            success: false,
            message: "Vendor not found",
          });
        }

        const activeCount = await menuItems.countDocuments({
          vendorId: item.vendorId,
          status: "approved",
          isAvailable: true,
        });

        if (
          vendor.subscriptionPlan !== "premium" &&
          activeCount >= 3
        ) {
          return res.status(403).json({
            success: false,
            message:
              "Vendor has reached the Free plan limit. Upgrade to Premium to publish more items.",
          });
        }
      }

      await menuItems.updateOne(
        { _id: item._id, status: "pending" },
        {
          $set: {
            status,
            updatedAt: new Date(),
          },
        }
      );

      res.status(200).json({
        success: true,
        message: `Menu item ${status} successfully`,
      });
    } catch (error) {
      console.error("Menu approval error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to update menu item status",
      });
    }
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