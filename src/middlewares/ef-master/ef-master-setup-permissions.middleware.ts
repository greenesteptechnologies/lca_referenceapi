import { NextFunction, Request, Response } from "express";
import { getPool } from "../../config/db";
import { asyncHandler } from "../../utils/asyncHandler";
import { errorResponse } from "../../utils/response";
import { getUserRole } from "../role.middleware";

export const viewEfRoles = [
  "SUPER_ADMIN",
  "COMPANY_ADMIN",
  "EF_IMPLEMENTATION_USER",
];
export const tenantEfRoles = ["COMPANY_ADMIN", "EF_IMPLEMENTATION_USER"];
export const sharedEfScopeLevels = ["GLOBAL", "REGION", "COUNTRY", "STATE", "CITY"];

const versionIdentityIdFields = [
  "CategoryID",
  "EF_UnitID",
  "RegionID",
  "CountryID",
  "StateID",
  "CityID",
  "TenantID",
  "SourceID",
  "ProcessID",
  "IndustryID",
  "ProductID",
  "MaterialID",
];
const versionIdentityStringFields = ["ScopeLevel", "EF_Type", "CurrencyCode"];
const versionIdentityFields = [
  ...versionIdentityIdFields,
  ...versionIdentityStringFields,
  "IsCompositeFactor",
];

export interface EfFactorPermissionData {
  [field: string]: unknown;
  TenantID?: unknown;
  ScopeLevel?: unknown;
  IndustryID?: unknown;
  EF_UnitID?: unknown;
  IsProvisional?: unknown;
  IsUnresolved?: unknown;
  FactorKey?: unknown;
  EffectiveFrom?: unknown;
}

export type PermissionResult = Response | undefined;

type FactorLookupResult =
  | { kind: "found"; factor: EfFactorPermissionData }
  | { kind: "denied"; response: Response };

export interface VersionIdentityData {
  [field: string]: unknown;
}

export const normalizeOptionalId = (value: unknown): number | null => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  const id = Number(value);
  return Number.isFinite(id) ? id : Number.NaN;
};

export const normalizeOptionalString = (value: unknown): string | null => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  return String(value).trim().toUpperCase();
};

export const parsePositiveSafeInteger = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

export const isEfViewRole = (role: string | null): boolean =>
  role !== null && viewEfRoles.includes(role);

export const isTenantEfRole = (role: string): boolean =>
  tenantEfRoles.includes(role);

export const isSharedScope = (scope: string): boolean =>
  sharedEfScopeLevels.includes(scope);

export const isFactorInTenant = (
  scope: unknown,
  factorTenantID: unknown,
  companyID: number,
): boolean =>
  normalizeOptionalString(scope) === "TENANT" &&
  normalizeOptionalId(factorTenantID) === companyID;

export const canCreateVersionFromSource = (
  role: string,
  sourceScope: string,
  sourceTenantID: unknown,
  companyID: number,
): boolean => {
  if (role === "SUPER_ADMIN") {
    return sourceScope === "TENANT" || isSharedScope(sourceScope);
  }
  return (
    sourceScope === "TENANT" &&
    Number.isFinite(companyID) &&
    normalizeOptionalId(sourceTenantID) === companyID
  );
};

export const canCloneFromSource = (
  role: string,
  sourceScope: string,
  sourceTenantID: unknown,
  companyID: number,
): boolean => {
  if (role === "SUPER_ADMIN") return true;
  if (!Number.isFinite(companyID)) return false;
  return (
    isSharedScope(sourceScope) ||
    (sourceScope === "TENANT" &&
      normalizeOptionalId(sourceTenantID) === companyID)
  );
};

export const canCloneIntoTenant = (
  role: string,
  targetTenantID: number,
  companyID: number,
): boolean =>
  role === "SUPER_ADMIN" ||
  (Number.isFinite(companyID) && targetTenantID === companyID);

export const canApproveEmissionFactor = (
  role: string,
  scope: string,
  tenantID: number | null,
  companyID: number,
): boolean => {
  if (isSharedScope(scope)) return role === "SUPER_ADMIN";
  if (
    scope !== "TENANT" ||
    tenantID === null ||
    !Number.isSafeInteger(tenantID) ||
    tenantID <= 0
  ) {
    return false;
  }
  if (role === "SUPER_ADMIN") return true;
  return (
    role === "EF_IMPLEMENTATION_USER" &&
    Number.isFinite(companyID) &&
    tenantID === companyID
  );
};

export const cloneRequiresNewFactorKey = (
  sourceIndustryID: unknown,
  targetIndustryID: unknown,
  sourceUnitID: unknown,
  targetUnitID: unknown,
): boolean =>
  normalizeOptionalId(sourceIndustryID) !==
    normalizeOptionalId(targetIndustryID) ||
  normalizeOptionalId(sourceUnitID) !== normalizeOptionalId(targetUnitID);

export const areVersionIdentityFieldsUnchanged = (
  sourceFactor: VersionIdentityData,
  body: Record<string, unknown>,
): boolean => {
  if (
    !versionIdentityFields.every((field) =>
      Object.prototype.hasOwnProperty.call(sourceFactor, field),
    )
  ) {
    return false;
  }

  const idsMatch = versionIdentityIdFields.every(
    (field) =>
      normalizeOptionalId(sourceFactor[field]) ===
      normalizeOptionalId(body[field]),
  );
  const stringsMatch = versionIdentityStringFields.every(
    (field) =>
      normalizeOptionalString(sourceFactor[field]) ===
      normalizeOptionalString(body[field]),
  );
  const sourceIsComposite =
    sourceFactor.IsCompositeFactor === true ||
    Number(sourceFactor.IsCompositeFactor) === 1;
  const requestIsComposite =
    body.IsCompositeFactor === true || Number(body.IsCompositeFactor) === 1;

  return idsMatch && stringsMatch && sourceIsComposite === requestIsComposite;
};

export const deny = (
  res: Response,
  message: string,
  field?: string,
): Response =>
  res
    .status(403)
    .json(errorResponse(message, null, "EF_MASTER_PERMISSION_DENIED", field));

export const hasFactorFields = (
  factor: EfFactorPermissionData,
  fields: string[],
): boolean =>
  fields.every((field) => Object.prototype.hasOwnProperty.call(factor, field));

export const requireFactorFields = (
  factor: EfFactorPermissionData,
  fields: string[],
  errorMessage: string,
): void => {
  if (!hasFactorFields(factor, fields)) {
    throw new Error(errorMessage);
  }
};

const getExistingEfFactor = async (
  factorID: number,
): Promise<EfFactorPermissionData | null> => {
  const pool = await getPool();
  const result = await pool
    .request()
    .input("Mode", "EDIT")
    .input("FactorID", factorID)
    .execute("lca_common.gs_GetEmissionFactorSetup");

  const recordsets = Array.isArray(result.recordsets) ? result.recordsets : [];
  return recordsets[0]?.[0] ?? null;
};

export const findFactorOrDeny = async (
  factorID: number,
  res: Response,
  notFoundMessage: string,
  field = "FactorID",
): Promise<FactorLookupResult> => {
  const factor = await getExistingEfFactor(factorID);
  if (!factor) {
    return {
      kind: "denied",
      response: deny(res, notFoundMessage, field),
    };
  }
  return { kind: "found", factor };
};

export const preserveExistingFactorKey = (
  existingFactor: EfFactorPermissionData,
  body: Record<string, unknown>,
  res: Response,
  errorMessage: string,
): PermissionResult => {
  const keyValue = existingFactor.FactorKey;
  const existingKey =
    keyValue === undefined || keyValue === null || String(keyValue).trim() === ""
      ? null
      : String(keyValue);
  const requestedKey =
    body.FactorKey === undefined ||
    body.FactorKey === null ||
    String(body.FactorKey).trim() === ""
      ? null
      : String(body.FactorKey);

  if (body.FactorKey !== undefined && requestedKey !== existingKey) {
    return deny(res, errorMessage, "FactorKey");
  }

  body.FactorKey = existingKey;
  body.RetainFactorKey = existingKey !== null;
  return undefined;
};

const authorizeViewMode = (
  role: string | null,
  res: Response,
): PermissionResult => {
  if (!isEfViewRole(role)) {
    return deny(res, "Your role is not allowed to view this emission factor");
  }
  return undefined;
};

const authorizeNewMode = (
  role: string | null,
  res: Response,
): PermissionResult => {
  if (!isEfViewRole(role)) {
    return deny(res, "Your role is not allowed to create emission factors");
  }
  return undefined;
};

const authorizeVersionView = async (
  req: Request,
  res: Response,
  role: string | null,
): Promise<PermissionResult> => {
  if (!isEfViewRole(role)) {
    return deny(res, "Your role is not allowed to create EF versions");
  }

  const factorID = parsePositiveSafeInteger(req.query.id);
  if (factorID === null) {
    return deny(res, "A valid source FactorID is required", "FactorID");
  }

  const lookup = await findFactorOrDeny(
    factorID,
    res,
    "The source emission factor was not found",
  );
  if (lookup.kind === "denied") return lookup.response;
  if (role === "SUPER_ADMIN") return undefined;

  if (
    !isFactorInTenant(
      lookup.factor.ScopeLevel,
      lookup.factor.TenantID,
      Number(req.user?.CompanyId),
    )
  ) {
    return deny(
      res,
      "You may only create versions for tenant factors assigned to you",
      "FactorID",
    );
  }
  return undefined;
};

const authorizeCloneView = async (
  req: Request,
  res: Response,
  role: string | null,
): Promise<PermissionResult> => {
  if (!isEfViewRole(role)) {
    return deny(res, "Your role is not allowed to clone emission factors");
  }

  const factorID = parsePositiveSafeInteger(req.query.id);
  if (factorID === null) {
    return deny(res, "A valid source FactorID is required", "FactorID");
  }

  const lookup = await findFactorOrDeny(
    factorID,
    res,
    "The source emission factor was not found",
  );
  if (lookup.kind === "denied") return lookup.response;
  if (role === "SUPER_ADMIN") return undefined;

  const canCloneSource = canCloneFromSource(
    role ?? "",
    String(lookup.factor.ScopeLevel ?? "").trim().toUpperCase(),
    lookup.factor.TenantID,
    Number(req.user?.CompanyId),
  );
  if (!canCloneSource) {
    return deny(
      res,
      "You may clone shared factors or factors assigned to your tenant",
      "FactorID",
    );
  }
  return undefined;
};

const isTenantEditableFactor = (
  factor: Record<string, unknown>,
  companyID: number,
): boolean =>
  hasFactorFields(factor, ["TenantID", "ScopeLevel", "IsProvisional"]) &&
  isFactorInTenant(factor.ScopeLevel, factor.TenantID, companyID) &&
  Number(factor.IsProvisional) === 1;

const authorizeEditView = async (
  req: Request,
  res: Response,
  role: string | null,
): Promise<PermissionResult> => {
  if (role === "SUPER_ADMIN") return undefined;
  if (!isTenantEfRole(role ?? "")) {
    return deny(res, "Your role is not allowed to edit emission factors");
  }

  const companyID = Number(req.user?.CompanyId);
  const factorID = parsePositiveSafeInteger(req.query.id);
  if (!Number.isFinite(companyID) || factorID === null) {
    return deny(
      res,
      "A valid tenant and FactorID are required to edit an emission factor",
      "FactorID",
    );
  }

  const lookup = await findFactorOrDeny(
    factorID,
    res,
    "You may only edit provisional emission factors assigned to your tenant",
  );
  if (lookup.kind === "denied") return lookup.response;
  if (!isTenantEditableFactor(lookup.factor, companyID)) {
    return deny(
      res,
      "You may only edit provisional emission factors assigned to your tenant",
      "FactorID",
    );
  }
  return undefined;
};

const authorizeSetupAccess = async (
  req: Request,
  res: Response,
): Promise<PermissionResult> => {
  const role = getUserRole(req);
  const mode = String(req.query.mode ?? "").trim().toUpperCase();

  if (mode === "VIEW") return authorizeViewMode(role, res);
  if (mode === "NEW") return authorizeNewMode(role, res);
  if (mode === "VERSION") return authorizeVersionView(req, res, role);
  if (mode === "CLONE") return authorizeCloneView(req, res, role);
  if (mode === "EDIT") return authorizeEditView(req, res, role);

  return undefined;
};

export const requireEfMasterView = asyncHandler(
  async (req: Request, res: Response, next: NextFunction) => {
    const denial = await authorizeSetupAccess(req, res);
    if (denial) return denial;
    return next();
  },
);
