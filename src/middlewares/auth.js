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
let jwks = null;
export const verifyToken = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Unauthorized: Token is required",
            });
        }
        const token = authHeader.split(" ")[1];
        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Invalid authorization header",
            });
        }
        const issuer = process.env.JWT_ISSUER;
        const audience = process.env.JWT_AUDIENCE;
        if (!issuer || !audience || !process.env.JWT_JWKS_URL) {
            throw new Error("JWT environment configuration is missing");
        }
        if (!jwks) {
            jwks = getJWKS();
        }
        const { payload } = await jwtVerify(token, jwks, {
            issuer,
            audience,
        });
        if (!payload.sub || typeof payload.sub !== "string") {
            return res.status(401).json({
                success: false,
                message: "Invalid token subject",
            });
        }
        const db = getDB();
        const userFilter = ObjectId.isValid(payload.sub)
            ? { $or: [{ _id: new ObjectId(payload.sub) }, { id: payload.sub }] }
            : { id: payload.sub };
        const user = await db.collection("users").findOne(userFilter);
        if (!user) {
            return res.status(401).json({
                success: false,
                message: "User not found",
            });
        }
        if (user.isBlocked === true) {
            return res.status(403).json({
                success: false,
                message: "Your account has been blocked",
            });
        }
        if (!["admin", "vendor", "customer"].includes(user.role)) {
            return res.status(403).json({
                success: false,
                message: "Invalid user role",
            });
        }
        req.user = {
            id: payload.sub,
            role: user.role,
        };
        next();
    }
    catch (error) {
        console.error("Authentication error:", error);
        return res.status(401).json({
            success: false,
            message: "Unauthorized: Invalid or expired token",
        });
    }
};
//# sourceMappingURL=auth.js.map