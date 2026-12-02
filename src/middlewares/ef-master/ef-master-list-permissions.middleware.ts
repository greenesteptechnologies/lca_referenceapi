import { NextFunction, Request, Response } from "express";
import { getUserRole } from "../role.middleware";
import {
  deny,
  isEfViewRole,
  parsePositiveSafeInteger,
} from "./ef-master-setup-permissions.middleware";

export const requireEfMasterList = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const role = getUserRole(req);
  if (!isEfViewRole(role)) {
    return deny(res, "Your role is not allowed to view emission factors");
  }

  if (
    role !== "SUPER_ADMIN" &&
    parsePositiveSafeInteger(req.user?.CompanyId) === null
  ) {
    return deny(
      res,
      "A valid tenant is required to view emission factors",
      "TenantID",
    );
  }

  return next();
};