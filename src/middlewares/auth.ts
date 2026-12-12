
import type { Request, Response, NextFunction } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";

const getJWKS = () => {
  const jwksUrl = process.env.JWT_JWKS_URL;

  if (!jwksUrl) {
    throw new Error("JWT_JWKS_URL is missing");
  }

  return createRemoteJWKSet(new URL(jwksUrl));
};

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

export interface AuthUser {
  id: string;
  role: "admin" | "vendor" | "customer";
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export const verifyToken = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  // 1. Check Authorization Header
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized: Token is required",
    });
  }

  const token = authHeader.slice(7).trim();

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Invalid authorization header",
    });
  }

  // 2. Check JWT Configuration
  const issuer = process.env.JWT_ISSUER;
  const audience = process.env.JWT_AUDIENCE;

  if (!issuer || !audience || !process.env.JWT_JWKS_URL) {
    console.error("JWT environment configuration is missing");

    return res.status(500).json({
      success: false,
      message: "Authentication configuration error",
    });
  }

  // 3. Verify JWT
  let payload;

  try {
    if (!jwks) {
      jwks = getJWKS();
    }

    const result = await jwtVerify(token, jwks, {
      issuer,
      audience,
    });

    payload = result.payload;
  } catch (error) {
    console.error("JWT verification failed:", error);

    return res.status(401).json({
      success: false,
      message: "Unauthorized: Invalid or expired token",
    });
  }

  if (!payload.sub || typeof payload.sub !== "string") {
    return res.status(401).json({
      success: false,
      message: "Invalid token subject",
    });
  }

  // 4. Find User in Database
  try {
    const db = getDB();

    const userFilter = ObjectId.isValid(payload.sub)
      ? {
          $or: [
            { _id: new ObjectId(payload.sub) },
            { id: payload.sub },
          ],
        }
      : { id: payload.sub };

    const user = await db.collection("users").findOne(userFilter);

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "User not found",
      });
    }

    // 5. Check Blocked User
    if (user.isBlocked === true) {
      return res.status(403).json({
        success: false,
        message: "Your account has been blocked",
      });
    }

    // 6. Validate Role
    if (!["admin", "vendor", "customer"].includes(user.role)) {
      return res.status(403).json({
        success: false,
        message: "Invalid user role",
      });
    }

    // 7. Attach User to Request
    req.user = {
      id: payload.sub,
      role: user.role,
    };

    return next();
  } catch (error) {
    console.error("Database authentication error:", error);

    return res.status(500).json({
      success: false,
      message: "Internal authentication error",
    });
  }
};
