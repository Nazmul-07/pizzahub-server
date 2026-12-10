import type { Request, Response, NextFunction } from "express";
export interface AuthUser {
    id: string;
    role: "admin" | "vendor" | "customer";
}
export interface AuthenticatedRequest extends Request {
    user?: AuthUser;
}
export declare const verifyToken: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<Response<any, Record<string, any>> | undefined>;
//# sourceMappingURL=auth.d.ts.map