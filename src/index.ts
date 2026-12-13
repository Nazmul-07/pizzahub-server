import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import cors from "cors";
import multer from "multer";
import axios from "axios";
import FormData from "form-data";
import { ObjectId } from "mongodb";

import dotenv from "dotenv";
import { connectDB, createIndexes, getDB } from "./config/db.js";
import { verifyToken } from "./middlewares/auth.js";
import type { AuthenticatedRequest } from "./middlewares/auth.js";
import { authorizeRoles } from "./middlewares/role.js";
import type { MenuItem, Order } from "./types/index.js";
import Stripe from "stripe";
import { fileTypeFromBuffer } from "file-type";

dotenv.config();

const app = express();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

// Webhook endpoint for Stripe
app.post(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const signature = req.headers["stripe-signature"];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!signature || !webhookSecret) {
      return res.status(400).send("Missing Stripe signature or secret");
    }

    let event: Stripe.Event;

    // Verify Stripe signature
    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        signature,
        webhookSecret,
      );
    } catch (error) {
      console.error("Webhook signature verification failed:", error);
      return res.status(400).send("Invalid webhook signature");
    }

    try {
      const db = getDB();

      // Checkout completed
      if (event.type === "checkout.session.completed") {
        const session = event.data.object as Stripe.Checkout.Session;

        if (session.mode !== "subscription") {
          return res.json({ received: true });
        }

        const vendorId =
          session.metadata?.vendorId || session.client_reference_id;

        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id;

        if (!vendorId || !subscriptionId) {
          throw new Error("Vendor ID or subscription ID missing");
        }

        // Verify subscription status directly with Stripe
        const subscription =
          await stripe.subscriptions.retrieve(subscriptionId);

        if (
          subscription.status !== "active" &&
          subscription.status !== "trialing"
        ) {
          return res.json({ received: true });
        }

        // Activate vendor Premium plan
        const vendorFilter = ObjectId.isValid(vendorId)
          ? {
              $or: [{ id: vendorId }, { _id: new ObjectId(vendorId) }],
              role: "vendor",
            }
          : { id: vendorId, role: "vendor" };

        await db.collection("users").updateOne(vendorFilter, {
          $set: {
            subscriptionPlan: "premium",
            stripeSubscriptionId: subscriptionId,
            subscriptionStatus: subscription.status,
            updatedAt: new Date(),
          },
        });

        // Update transaction
        await db.collection("transactions").updateOne(
          { stripeSessionId: session.id },
          {
            $set: {
              stripeSubscriptionId: subscriptionId,
              status: "paid",
              updatedAt: new Date(),
            },
          },
        );
      }
      // Subscription updated or renewed
      if (event.type === "customer.subscription.updated") {
        const subscription = event.data.object as Stripe.Subscription;

        const vendorId = subscription.metadata.vendorId;

        if (!vendorId) {
          return res.json({ received: true });
        }

        const vendorFilter = ObjectId.isValid(vendorId)
          ? {
              $or: [{ id: vendorId }, { _id: new ObjectId(vendorId) }],
              role: "vendor",
            }
          : { id: vendorId, role: "vendor" };

        const isActive =
          subscription.status === "active" ||
          subscription.status === "trialing";

        await db.collection("users").updateOne(vendorFilter, {
          $set: {
            subscriptionPlan: isActive ? "premium" : "free",
            subscriptionStatus: subscription.status,
            subscriptionExpiresAt: new Date(
              subscription.items.data[0]!.current_period_end * 1000,
            ),
            updatedAt: new Date(),
          },
        });

        await db.collection("transactions").updateOne(
          { stripeSubscriptionId: subscription.id },
          {
            $set: {
              status: isActive ? "paid" : "inactive",
              updatedAt: new Date(),
            },
          },
        );
      }

      // Subscription cancelled or deleted
      if (event.type === "customer.subscription.deleted") {
        const subscription = event.data.object as Stripe.Subscription;

        const vendorId = subscription.metadata.vendorId;

        if (vendorId) {
          await db.collection("users").updateOne(
            ObjectId.isValid(vendorId)
              ? {
                  $or: [{ id: vendorId }, { _id: new ObjectId(vendorId) }],
                  role: "vendor",
                  stripeSubscriptionId: subscription.id,
                }
              : {
                  id: vendorId,
                  role: "vendor",
                  stripeSubscriptionId: subscription.id,
                },
            {
              $set: {
                subscriptionPlan: "free",
                subscriptionStatus: "canceled",
                updatedAt: new Date(),
              },
              $unset: {
                subscriptionExpiresAt: "",
              },
            },
          );

          await db.collection("transactions").updateOne(
            { stripeSubscriptionId: subscription.id },
            {
              $set: {
                status: "cancelled",
                updatedAt: new Date(),
              },
            },
          );
        }
      }

      return res.json({ received: true });
    } catch (error) {
      console.error("Webhook processing error:", error);

      // Stripe can retry when it receives a 500 response
      return res.status(500).json({
        success: false,
        message: "Webhook processing failed",
      });
    }
  },
);

app.use(
  cors({
    origin: process.env.CLIENT_URL,
    credentials: true,
  }),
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
const uploadToImgBB = async (
  file: Express.Multer.File,
  verifiedMime: string,
  verifiedExt: string,
) => {
  const apiKey = process.env.IMGBB_API_KEY;

  if (!apiKey) {
    throw new Error("ImgBB API key is missing");
  }

  const form = new FormData();

  form.append("image", file.buffer, {
    filename: `upload.${verifiedExt}`,
    contentType: verifiedMime,
  });

  const response = await axios.post(
    `https://api.imgbb.com/1/upload?key=${apiKey}`,
    form,
    {
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
    },
  );

  return response.data.data.url as string;
};

function buildUserIdFilter(userId: string) {
  return ObjectId.isValid(userId)
    ? { $or: [{ _id: new ObjectId(userId) }, { id: userId }] }
    : { id: userId };
}

app.get("/", (req, res) => {
  res.send("PizzaHub Server is Running! 🍕");
});

app.post(
  "/api/profile/photo",
  verifyToken,
  upload.single("image"),
  async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({
        success: false,
        message: "Please choose a profile photo to upload",
      });
    }

    try {
      const detectedType = await fileTypeFromBuffer(file.buffer);
      if (
        !detectedType ||
        !["image/jpeg", "image/png", "image/webp"].includes(detectedType.mime)
      ) {
        return res.status(400).json({
          success: false,
          message: "Only valid JPEG, PNG, or WebP images are allowed",
        });
      }

      const image = await uploadToImgBB(
        file,
        detectedType.mime,
        detectedType.ext,
      );
      const result = await getDB()
        .collection("users")
        .updateOne(buildUserIdFilter(req.user!.id), {
          $set: { image, updatedAt: new Date() },
        });

      if (result.matchedCount !== 1) {
        return res.status(404).json({
          success: false,
          message: "User profile was not found",
        });
      }

      return res.status(200).json({
        success: true,
        message: "Profile photo uploaded successfully",
        data: { image },
      });
    } catch (error) {
      console.error("Profile photo upload error:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to upload profile photo",
      });
    }
  },
);

app.delete(
  "/api/profile/photo",
  verifyToken,
  async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getDB()
        .collection("users")
        .updateOne(buildUserIdFilter(req.user!.id), {
          $unset: { image: "" },
          $set: { updatedAt: new Date() },
        });

      if (result.matchedCount !== 1) {
        return res.status(404).json({
          success: false,
          message: "User profile was not found",
        });
      }

      return res.status(200).json({
        success: true,
        message: "Profile photo removed",
        data: { image: null },
      });
    } catch (error) {
      console.error("Profile photo removal error:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to remove profile photo",
      });
    }
  },
);

// Any authenticated user
app.get("/api/test-auth", verifyToken, (req: AuthenticatedRequest, res) => {
  res.json({
    success: true,
    message: "Authentication successful",
    user: req.user,
  });
});

// Admin only
app.get("/api/test-admin", verifyToken, authorizeRoles("admin"), (req, res) => {
  res.json({
    success: true,
    message: "Welcome Admin!",
  });
});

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
  },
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

      const { itemName, category, description, price, location } = req.body;

      const allowedCategories = [
        "classic-pizza",
        "vegetarian-pizza",
        "meat-lovers",
        "specialty-pizza",
        "sides",
        "beverages-desserts",
      ];

      if (
        typeof itemName !== "string" ||
        !itemName.trim() ||
        typeof description !== "string" ||
        !description.trim() ||
        typeof location !== "string" ||
        !location.trim() ||
        typeof category !== "string" ||
        !allowedCategories.includes(category) ||
        !Number.isFinite(Number(price)) ||
        Number(price) <= 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item information",
        });
      }

      const detectedTypes = await Promise.all(
        files.map((file) => fileTypeFromBuffer(file.buffer)),
      );

      const allowedImageTypes = ["image/jpeg", "image/png", "image/webp"];

      if (
        detectedTypes.some(
          (type) => !type || !allowedImageTypes.includes(type.mime),
        )
      ) {
        return res.status(400).json({
          success: false,
          message: "Only valid JPEG, PNG, or WebP images are allowed",
        });
      }

      const images = await Promise.all(
        files.map((file, index) =>
          uploadToImgBB(
            file,
            detectedTypes[index]!.mime,
            detectedTypes[index]!.ext,
          ),
        ),
      );

      const db = getDB();

      const newItem: MenuItem = {
        vendorId: req.user!.id,
        itemName: itemName.trim(),
        category: category as MenuItem["category"],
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
  },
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

    // Validate query string types
    if (
      (search !== undefined && typeof search !== "string") ||
      (category !== undefined && typeof category !== "string") ||
      (location !== undefined && typeof location !== "string") ||
      (minPrice !== undefined && typeof minPrice !== "string") ||
      (maxPrice !== undefined && typeof maxPrice !== "string") ||
      typeof sort !== "string" ||
      typeof page !== "string" ||
      typeof limit !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid query parameters",
      });
    }

    // Validate pagination
    const currentPage = Number(page);
    const pageSize = Number(limit);

    if (
      !Number.isInteger(currentPage) ||
      currentPage < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 50
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid page or limit",
      });
    }

    // Validate sorting
    if (sort !== "asc" && sort !== "desc") {
      return res.status(400).json({
        success: false,
        message: "Sort must be asc or desc",
      });
    }

    // Validate price filters
    const min = minPrice !== undefined ? Number(minPrice) : undefined;
    const max = maxPrice !== undefined ? Number(maxPrice) : undefined;

    if (
      (min !== undefined && (!Number.isFinite(min) || min < 0)) ||
      (max !== undefined && (!Number.isFinite(max) || max < 0)) ||
      (min !== undefined && max !== undefined && min > max)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid price range",
      });
    }

    const filter: any = {
      status: "approved",
      isAvailable: true,
    };

    if (search?.trim()) {
      filter.$text = { $search: search.trim() };
    }

    if (category?.trim()) {
      filter.category = category.trim();
    }

    if (location?.trim()) {
      // Escape regex special characters
      const escapedLocation = location
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      filter.location = {
        $regex: escapedLocation,
        $options: "i",
      };
    }

    if (min !== undefined || max !== undefined) {
      filter.price = {};

      if (min !== undefined) filter.price.$gte = min;
      if (max !== undefined) filter.price.$lte = max;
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
  },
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
  },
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

      const { itemName, category, description, price, location, isAvailable } =
        req.body;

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
        },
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
  },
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
  },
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

      if (
        (status !== undefined && typeof status !== "string") ||
        (search !== undefined && typeof search !== "string")
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid query parameters",
        });
      }

      const allowedStatuses = ["pending", "approved", "rejected"];

      if (status && !allowedStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item status",
        });
      }

      const filter: Record<string, any> = {};

      if (status) {
        filter.status = status;
      }

      if (search?.trim()) {
        const escapedSearch = search
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        filter.itemName = {
          $regex: escapedSearch,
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
  },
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
        const vendorId = item.vendorId;

        const vendorFilter = ObjectId.isValid(vendorId)
          ? {
              $or: [{ id: vendorId }, { _id: new ObjectId(vendorId) }],
            }
          : { id: vendorId };

        const vendor = await users.findOne(vendorFilter);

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

        if (vendor.subscriptionPlan !== "premium" && activeCount >= 3) {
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
        },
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
  },
);

// Create a new order
app.post(
  "/api/orders",
  verifyToken,
  authorizeRoles("customer"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { itemId, deliveryDate, deliveryAddress, message } = req.body;

      // Validate item ID
      if (!ObjectId.isValid(itemId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu item ID",
        });
      }

      // Validate delivery address
      if (typeof deliveryAddress !== "string" || !deliveryAddress.trim()) {
        return res.status(400).json({
          success: false,
          message: "Delivery address is required",
        });
      }

      // Validate delivery date
      if (
        typeof deliveryDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid delivery date",
        });
      }

      const parsedDate = new Date(`${deliveryDate}T00:00:00.000Z`);

      if (
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== deliveryDate
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid delivery date",
        });
      }

      // Delivery date must not be in the past
      const todayInDhaka = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Dhaka",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());

      if (deliveryDate < todayInDhaka) {
        return res.status(400).json({
          success: false,
          message: "Delivery date cannot be in the past",
        });
      }

      if (
        message !== undefined &&
        (typeof message !== "string" || message.length > 500)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid order message",
        });
      }

      const db = getDB();

      // Find approved and available menu item
      const item = await db.collection("menuItems").findOne({
        _id: new ObjectId(itemId),
        status: "approved",
        isAvailable: true,
      });

      if (!item) {
        return res.status(404).json({
          success: false,
          message: "Menu item not found or unavailable",
        });
      }

      // Prevent ordering own item
      if (item.vendorId === req.user!.id) {
        return res.status(403).json({
          success: false,
          message: "You cannot order your own menu item",
        });
      }

      // Verify vendor still exists and is not blocked
      const vendorId = item.vendorId;

      const vendorFilter = ObjectId.isValid(vendorId)
        ? {
            $or: [{ id: vendorId }, { _id: new ObjectId(vendorId) }],
          }
        : { id: vendorId };

      const users = db.collection("users");
      const vendor = await users.findOne(vendorFilter);

      if (!vendor || vendor.role !== "vendor" || vendor.isBlocked === true) {
        return res.status(400).json({
          success: false,
          message: "This restaurant is currently unavailable",
        });
      }

      // Prevent duplicate active orders
      const existingOrder = await db.collection("orders").findOne({
        customerId: req.user!.id,
        itemId: new ObjectId(itemId),
        deliveryDate: parsedDate,
        status: { $in: ["pending", "accepted"] },
      });

      if (existingOrder) {
        return res.status(409).json({
          success: false,
          message: "You already have an active order for this item and date",
        });
      }

      const newOrder: Order = {
        itemId: new ObjectId(itemId),
        vendorId: item.vendorId,
        customerId: req.user!.id,
        deliveryDate: parsedDate,
        deliveryAddress: deliveryAddress.trim(),
        message: message?.trim() || "",
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await db.collection<Order>("orders").insertOne(newOrder);

      res.status(201).json({
        success: true,
        message: "Order placed successfully",
        data: {
          ...newOrder,
          _id: result.insertedId,
        },
      });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === 11000
      ) {
        return res.status(409).json({
          success: false,
          message: "You already have an active order for this item and date",
        });
      }

      console.error("Create order error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to place order",
      });
    }
  },
);

// Get customer's orders
app.get(
  "/api/customer/orders",
  verifyToken,
  authorizeRoles("customer"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDB();

      const orders = await db
        .collection("orders")
        .aggregate([
          {
            $match: {
              $or: [
                { customerId: req.user!.id },
                ...(ObjectId.isValid(req.user!.id)
                  ? [{ customerId: new ObjectId(req.user!.id) }]
                  : []),
              ],
            },
          },
          {
            $lookup: {
              from: "menuItems",
              localField: "itemId",
              foreignField: "_id",
              as: "item",
            },
          },
          {
            $unwind: {
              path: "$item",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $lookup: {
              from: "users",
              let: { vendorId: "$vendorId" },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $eq: [
                        { $ifNull: ["$id", { $toString: "$_id" }] },
                        "$$vendorId",
                      ],
                    },
                  },
                },
                {
                  $project: {
                    name: 1,
                    image: 1,
                    businessName: 1,
                    email: 1,
                  },
                },
              ],
              as: "vendor",
            },
          },
          {
            $unwind: {
              path: "$vendor",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $sort: {
              createdAt: -1,
            },
          },
        ])
        .toArray();

      res.status(200).json({
        success: true,
        data: orders,
      });
    } catch (error) {
      console.error("Customer orders error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch orders",
      });
    }
  },
);

// Get vendor's orders
app.get(
  "/api/vendor/orders",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDB();

      const orders = await db
        .collection("orders")
        .aggregate([
          {
            $match: {
              $or: [
                { vendorId: req.user!.id },
                ...(ObjectId.isValid(req.user!.id)
                  ? [{ vendorId: new ObjectId(req.user!.id) }]
                  : []),
              ],
            },
          },
          {
            $lookup: {
              from: "menuItems",
              localField: "itemId",
              foreignField: "_id",
              as: "item",
            },
          },
          {
            $unwind: {
              path: "$item",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $lookup: {
              from: "users",
              let: { customerId: "$customerId" },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $eq: [
                        { $ifNull: ["$id", { $toString: "$_id" }] },
                        "$$customerId",
                      ],
                    },
                  },
                },
                {
                  $project: {
                    name: 1,
                    email: 1,
                    image: 1,
                  },
                },
              ],
              as: "customer",
            },
          },
          {
            $unwind: {
              path: "$customer",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $sort: {
              createdAt: -1,
            },
          },
        ])
        .toArray();

      res.status(200).json({
        success: true,
        data: orders,
      });
    } catch (error) {
      console.error("Vendor orders error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch vendor orders",
      });
    }
  },
);

// Vendor: Update order status (accept/reject)
app.patch(
  "/api/vendor/orders/:id/status",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const id = req.params.id;
      const { status } = req.body;

      if (typeof id !== "string" || !ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order ID",
        });
      }

      if (!["accepted", "rejected"].includes(status)) {
        return res.status(400).json({
          success: false,
          message: "Status must be accepted or rejected",
        });
      }

      const db = getDB();

      const result = await db.collection("orders").updateOne(
        {
          _id: new ObjectId(id),
          $or: [
            { vendorId: req.user!.id },
            ...(ObjectId.isValid(req.user!.id)
              ? [{ vendorId: new ObjectId(req.user!.id) }]
              : []),
          ],
          status: "pending",
        },
        {
          $set: {
            status,
            updatedAt: new Date(),
          },
        },
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Pending order not found or you do not have permission",
        });
      }

      res.status(200).json({
        success: true,
        message: `Order ${status} successfully`,
      });
    } catch (error) {
      console.error("Update order status error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to update order status",
      });
    }
  },
);

// Customer: Cancel order
app.patch(
  "/api/customer/orders/:id/cancel",
  verifyToken,
  authorizeRoles("customer"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (typeof id !== "string" || !ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order ID",
        });
      }

      const db = getDB();

      const result = await db.collection("orders").updateOne(
        {
          _id: new ObjectId(id),
          $or: [
            { customerId: req.user!.id },
            ...(ObjectId.isValid(req.user!.id)
              ? [{ customerId: new ObjectId(req.user!.id) }]
              : []),
          ],
          status: "pending",
        },
        {
          $set: {
            status: "cancelled",
            updatedAt: new Date(),
          },
        },
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Pending order not found or cannot be cancelled",
        });
      }

      res.status(200).json({
        success: true,
        message: "Order cancelled successfully",
      });
    } catch (error) {
      console.error("Cancel order error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to cancel order",
      });
    }
  },
);

// Vendor: Create Stripe Checkout Session for Premium subscription
app.post(
  "/api/stripe/create-checkout-session",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const vendorId = req.user!.id;
      const db = getDB();

      // Check vendor account
      const vendorFilter = ObjectId.isValid(vendorId)
        ? {
            $or: [{ id: vendorId }, { _id: new ObjectId(vendorId) }],
          }
        : { id: vendorId };

      const vendor = await db.collection("users").findOne(vendorFilter);

      if (!vendor) {
        return res.status(404).json({
          success: false,
          message: "Vendor not found",
        });
      }

      // Prevent duplicate Premium subscription
      if (vendor.subscriptionPlan === "premium") {
        return res.status(400).json({
          success: false,
          message: "You already have a Premium subscription",
        });
      }

      const priceId = process.env.STRIPE_PRICE_ID;

      if (!priceId) {
        return res.status(500).json({
          success: false,
          message: "Stripe Price ID is missing",
        });
      }

      // Get price details
      const price = await stripe.prices.retrieve(priceId);

      // Create Stripe Checkout Session
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",

        line_items: [
          {
            price: priceId,
            quantity: 1,
          },
        ],

        client_reference_id: vendorId,

        metadata: {
          vendorId,
        },

        subscription_data: {
          metadata: {
            vendorId,
          },
        },

        success_url: `${process.env.CLIENT_URL}/vendor/subscription/success?session_id={CHECKOUT_SESSION_ID}`,

        cancel_url: `${process.env.CLIENT_URL}/vendor/subscription/cancel`,
      });

      // Save pending transaction
      await db.collection("transactions").insertOne({
        vendorId,
        plan: "premium",
        amount: (price.unit_amount || 0) / 100,
        currency: price.currency,
        stripeSessionId: session.id,
        stripeSubscriptionId: null,
        status: "pending",
        createdAt: new Date(),
      });

      return res.status(201).json({
        success: true,
        message: "Checkout session created successfully",
        data: {
          checkoutUrl: session.url,
          sessionId: session.id,
        },
      });
    } catch (error) {
      console.error("Stripe Checkout Error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to create checkout session",
      });
    }
  },
);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// Get all users (Admin)
app.get(
  "/api/admin/users",
  verifyToken,
  authorizeRoles("admin"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDB();

      const { role, search, page = "1", limit = "10" } = req.query;

      const currentPage = Math.max(1, Number(page) || 1);
      const perPage = Math.min(50, Math.max(1, Number(limit) || 10));

      const filter: any = {};

      if (role && ["admin", "vendor", "customer"].includes(String(role))) {
        filter.role = role;
      }

      if (search) {
        const searchRegex = escapeRegex(String(search));

        filter.$or = [
          { name: { $regex: searchRegex, $options: "i" } },
          { email: { $regex: searchRegex, $options: "i" } },
        ];
      }

      const [users, total] = await Promise.all([
        db
          .collection("users")
          .find(filter)
          .project({
            _id: 1,
            id: 1,
            name: 1,
            email: 1,
            role: 1,
            image: 1,
            isBlocked: 1,
            subscriptionPlan: 1,
            createdAt: 1,
          })
          .skip((currentPage - 1) * perPage)
          .limit(perPage)
          .toArray(),

        db.collection("users").countDocuments(filter),
      ]);

      return res.status(200).json({
        success: true,
        data: users,
        pagination: {
          total,
          page: currentPage,
          limit: perPage,
          totalPages: Math.ceil(total / perPage),
        },
      });
    } catch (error) {
      console.error("Get users error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to fetch users",
      });
    }
  },
);

// Block or Unblock User (Admin)
app.patch(
  "/api/admin/users/:id/block",
  verifyToken,
  authorizeRoles("admin"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const { isBlocked } = req.body;

      if (typeof id !== "string") {
        return res.status(400).json({
          success: false,
          message: "Invalid user ID",
        });
      }

      if (typeof isBlocked !== "boolean") {
        return res.status(400).json({
          success: false,
          message: "isBlocked must be true or false",
        });
      }

      const db = getDB();

      const result = await db.collection("users").updateOne(
        {
          $or: [
            { id },
            ...(ObjectId.isValid(id) ? [{ _id: new ObjectId(id) }] : []),
          ],
          role: { $in: ["vendor", "customer"] },
        },
        {
          $set: {
            isBlocked,
            updatedAt: new Date(),
          },
        },
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "User not found or cannot be modified",
        });
      }

      return res.status(200).json({
        success: true,
        message: isBlocked
          ? "User blocked successfully"
          : "User unblocked successfully",
      });
    } catch (error) {
      console.error("Block user error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to update user status",
      });
    }
  },
);

// Get all transactions (Admin)
app.get(
  "/api/admin/transactions",
  verifyToken,
  authorizeRoles("admin"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDB();

      const { status, vendorId, page = "1", limit = "10" } = req.query;

      const currentPage = Math.max(1, Number(page) || 1);
      const perPage = Math.min(50, Math.max(1, Number(limit) || 10));

      const filter: any = {};

      if (status) filter.status = String(status);
      if (vendorId) filter.vendorId = String(vendorId);

      const [transactions, total] = await Promise.all([
        db
          .collection("transactions")
          .find(filter)
          .sort({ createdAt: -1 })
          .skip((currentPage - 1) * perPage)
          .limit(perPage)
          .toArray(),

        db.collection("transactions").countDocuments(filter),
      ]);

      return res.status(200).json({
        success: true,
        data: transactions,
        pagination: {
          total,
          page: currentPage,
          limit: perPage,
          totalPages: Math.ceil(total / perPage),
        },
      });
    } catch (error) {
      console.error("Admin transactions error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to fetch transactions",
      });
    }
  },
);

// Get vendor's own transactions
app.get(
  "/api/vendor/transactions",
  verifyToken,
  authorizeRoles("vendor"),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDB();
      const vendorId = req.user!.id;

      const { page = "1", limit = "10" } = req.query;

      const currentPage = Math.max(1, Number(page) || 1);
      const perPage = Math.min(50, Math.max(1, Number(limit) || 10));

      const filter = { vendorId };

      const [transactions, total] = await Promise.all([
        db
          .collection("transactions")
          .find(filter)
          .sort({ createdAt: -1 })
          .skip((currentPage - 1) * perPage)
          .limit(perPage)
          .toArray(),

        db.collection("transactions").countDocuments(filter),
      ]);

      return res.status(200).json({
        success: true,
        data: transactions,
        pagination: {
          total,
          page: currentPage,
          limit: perPage,
          totalPages: Math.ceil(total / perPage),
        },
      });
    } catch (error) {
      console.error("Vendor transactions error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to fetch transaction history",
      });
    }
  },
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

// Global error handler
app.use((error: any, req: Request, res: Response, next: NextFunction) => {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        success: false,
        message: "Image size cannot exceed 5MB",
      });
    }

    if (error.code === "LIMIT_UNEXPECTED_FILE") {
      return res.status(400).json({
        success: false,
        message: "Maximum 5 images are allowed",
      });
    }

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }

  if (error.message === "Only image files are allowed") {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }

  console.error("Unhandled error:", error);

  return res.status(500).json({
    success: false,
    message: "Internal server error",
  });
});

startServer();
