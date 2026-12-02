import { NextFunction, Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getUserRole } from "../role.middleware";
import {
  isFactorInTenant,
  isTenantEfRole,
  parsePositiveSafeInteger,
  deny,
  findFactorOrDeny,
  requireFactorFields,
} from "./ef-master-setup-permissions.middleware";

// Super Admin may deactivate any factor; tenant roles are restricted to their tenant.
export const requireEfMasterWrite = asyncHandler(
  async (req: Request, res: Response, next: NextFunction) => {
    const role = getUserRole(req);
    if (!role) return deny(res, "A verified user role is required");
    if (role !== "SUPER_ADMIN" && !isTenantEfRole(role)) {
      return deny(
        res,
        "Your role is not allowed to deactivate emission factors",
      );
    }

    const factorID = parsePositiveSafeInteger(req.params.id);
    if (factorID === null) {
      return deny(res, "A valid FactorID is required", "FactorID");
    }

    const lookup = await findFactorOrDeny(
      factorID,
      res,
      "The emission factor to deactivate was not found",
    );
    if (lookup.kind === "denied") return lookup.response;
    if (role === "SUPER_ADMIN") return next();

    const factor = lookup.factor;
    requireFactorFields(
      factor,
      ["TenantID", "ScopeLevel"],
      "Emission factor setup data is missing fields required for deactivation authorization",
    );

    const companyID = Number(req.user?.CompanyId);
    if (
      !Number.isSafeInteger(companyID) ||
      companyID <= 0 ||
      !isFactorInTenant(factor.ScopeLevel, factor.TenantID, companyID)
    ) {
      return deny(
        res,
        "You can only deactivate emission factors assigned to your tenant",
        "FactorID",
      );
    }
    return next();
  },
);
