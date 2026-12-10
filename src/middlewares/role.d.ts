import { type Response, type NextFunction } from "express";
import type { AuthenticatedRequest } from "./auth.js";
type UserRole = "admin" | "vendor" | "customer";
export declare const authorizeRoles: (...roles: UserRole[]) => (req: AuthenticatedRequest, res: Response, next: NextFunction) => Response<any, Record<string, any>> | undefined;
export {};
//# sourceMappingURL=role.d.ts.map