import { NextFunction, Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getUserRole } from "../role.middleware";
import {
  areVersionIdentityFieldsUnchanged,
  canApproveEmissionFactor,
  canCloneFromSource,
  canCloneIntoTenant,
  canCreateVersionFromSource,
  cloneRequiresNewFactorKey,
  isEfViewRole,
  isSharedScope,
  isTenantEfRole,
  normalizeOptionalId,
  normalizeOptionalString,
  parsePositiveSafeInteger,
  deny,
  EfFactorPermissionData,
  findFactorOrDeny,
  PermissionResult,
  preserveExistingFactorKey,
  requireFactorFields,
} from "./ef-master-setup-permissions.middleware";

type SaveBody = Record<string, unknown>;

const hasFactorID = (body: SaveBody): boolean =>
  body.FactorID !== undefined && body.FactorID !== null;

const hasSourceFactorID = (body: SaveBody): boolean =>
  body.SourceFactorID !== undefined && body.SourceFactorID !== null;

const isApprovalRequest = (body: SaveBody): boolean =>
  body.IsProvisional === false ||
  ((body.IsProvisional === undefined || body.IsProvisional === null) &&
    typeof body.SaveDecision === "string" &&
    body.SaveDecision.trim().toUpperCase() === "APPROVE");

// VERSION keeps source identity and FactorKey, creates a new row and date.
const authorizeVersionSave = (
  req: Request,
  res: Response,
  role: string,
  body: SaveBody,
  sourceFactor: EfFactorPermissionData,
): PermissionResult => {
  const sourceScope = String(sourceFactor.ScopeLevel ?? "")
    .trim()
    .toUpperCase();
  const sourceIsTenant = sourceScope === "TENANT";
  const sourceIsShared = isSharedScope(sourceScope);
  if (!sourceIsTenant && !sourceIsShared) {
    return deny(
      res,
      "The source emission factor has an unsupported scope",
      "SourceFactorID",
    );
  }

  if (
    !canCreateVersionFromSource(
      role,
      sourceScope,
      sourceFactor.TenantID,
      Number(req.user?.CompanyId),
    )
  ) {
    return deny(
      res,
      sourceIsShared
        ? "Only Super Admin users can create versions of shared-scope factors"
        : "You may only create versions for tenant factors assigned to you",
      "SourceFactorID",
    );
  }
  if (!areVersionIdentityFieldsUnchanged(sourceFactor, body)) {
    return deny(
      res,
      "A version must retain the source factor's scope and applicability",
      "ScopeLevel",
    );
  }

  const sourceFactorKey = String(sourceFactor.FactorKey ?? "");
  if (
    sourceFactorKey.trim() === "" ||
    body.FactorKey !== sourceFactorKey ||
    body.RetainFactorKey !== true
  ) {
    return deny(
      res,
      "A version must retain the source factor's FactorKey",
      "FactorKey",
    );
  }

  if (
    body.EffectiveFrom === undefined ||
    body.EffectiveFrom === null ||
    String(body.EffectiveFrom).trim() === "" ||
    !Number.isFinite(Date.parse(String(body.EffectiveFrom)))
  ) {
    return deny(
      res,
      "A valid EffectiveFrom is required for a new version",
      "EffectiveFrom",
    );
  }
  if (
    body.EffectiveTo !== undefined &&
    body.EffectiveTo !== null &&
    String(body.EffectiveTo).trim() !== ""
  ) {
    return deny(
      res,
      "EffectiveTo is managed by the backend for versions",
      "EffectiveTo",
    );
  }
  if (
    (role !== "SUPER_ADMIN" || sourceIsShared) &&
    body.IsProvisional !== true
  ) {
    return deny(
      res,
      "Tenant versions and shared-scope versions must remain provisional until separately approved",
      "IsProvisional",
    );
  }
  return undefined;
};

// CLONE creates a provisional tenant row and never updates the source.
const authorizeCloneSave = (
  req: Request,
  res: Response,
  role: string,
  body: SaveBody,
  sourceFactor: EfFactorPermissionData,
): PermissionResult => {
  if (String(body.ScopeLevel ?? "").trim().toUpperCase() !== "TENANT") {
    return deny(
      res,
      "Cloned factors must be saved with tenant scope",
      "ScopeLevel",
    );
  }

  const targetTenantID = parsePositiveSafeInteger(body.TenantID);
  if (targetTenantID === null) {
    return deny(res, "A valid target TenantID is required", "TenantID");
  }
  if (body.IsProvisional !== true) {
    return deny(
      res,
      "A cloned tenant factor must start as provisional",
      "IsProvisional",
    );
  }

  const companyID = Number(req.user?.CompanyId);
  if (!canCloneIntoTenant(role, targetTenantID, companyID)) {
    return deny(
      res,
      "You may only clone emission factors into your assigned tenant",
      "TenantID",
    );
  }

  const sourceScope = String(sourceFactor.ScopeLevel ?? "")
    .trim()
    .toUpperCase();
  if (sourceScope !== "TENANT" && !isSharedScope(sourceScope)) {
    return deny(
      res,
      "The source emission factor has an unsupported scope",
      "SourceFactorID",
    );
  }
  if (
    !canCloneFromSource(
      role,
      sourceScope,
      sourceFactor.TenantID,
      companyID,
    )
  ) {
    return deny(
      res,
      "You may only clone tenant emission factors assigned to your tenant",
      "SourceFactorID",
    );
  }

  requireFactorFields(
    sourceFactor,
    ["FactorKey"],
    "Emission factor setup data is missing FactorKey required for clone authorization",
  );

  if (
    cloneRequiresNewFactorKey(
      sourceFactor.IndustryID,
      body.IndustryID,
      sourceFactor.EF_UnitID,
      body.EF_UnitID,
    )
  ) {
    body.FactorKey = null;
    body.RetainFactorKey = false;
    return undefined;
  }

  const sourceFactorKey = String(sourceFactor.FactorKey ?? "");
  if (sourceFactorKey.trim() === "") {
    throw new Error(
      "The source emission factor is missing FactorKey required for this variant",
    );
  }
  body.FactorKey = sourceFactorKey;
  body.RetainFactorKey = true;
  return undefined;
};

// Source-based requests are versions when identity is unchanged, clones otherwise.
const authorizeSourceBasedSave = async (
  req: Request,
  res: Response,
  role: string,
  body: SaveBody,
): Promise<PermissionResult> => {
  if (!isEfViewRole(role)) {
    return deny(res, "Your role is not allowed to create EF versions or clones");
  }
  if (hasFactorID(body)) {
    return deny(
      res,
      "A version or clone must be saved without FactorID",
      "FactorID",
    );
  }

  const sourceFactorID = parsePositiveSafeInteger(body.SourceFactorID);
  if (sourceFactorID === null) {
    return deny(res, "A valid source FactorID is required", "SourceFactorID");
  }
  const lookup = await findFactorOrDeny(
    sourceFactorID,
    res,
    "The source emission factor was not found",
    "SourceFactorID",
  );
  if (lookup.kind === "denied") return lookup.response;

  const sourceFactor = lookup.factor;
  requireFactorFields(
    sourceFactor,
    ["FactorKey", "EffectiveFrom"],
    "Emission factor setup data is missing fields required for clone or version authorization",
  );

  if (areVersionIdentityFieldsUnchanged(sourceFactor, body)) {
    return authorizeVersionSave(req, res, role, body, sourceFactor);
  }
  return authorizeCloneSave(req, res, role, body, sourceFactor);
};

// APPROVE applies to provisional factors only and is role/scope constrained.
const authorizeApprovalSave = async (
  req: Request,
  res: Response,
  role: string,
  body: SaveBody,
): Promise<PermissionResult> => {
  if (role === "COMPANY_ADMIN") {
    return deny(res, "Company Admin users cannot approve emission factors");
  }
  if (role !== "SUPER_ADMIN" && role !== "EF_IMPLEMENTATION_USER") {
    return deny(res, "Your role is not allowed to approve emission factors");
  }

  let approvalScope: string;
  let approvalTenantID: number | null;
  if (hasFactorID(body)) {
    const factorID = parsePositiveSafeInteger(body.FactorID);
    if (factorID === null) {
      return deny(res, "A valid FactorID is required for approval", "FactorID");
    }

    const lookup = await findFactorOrDeny(
      factorID,
      res,
      "The emission factor to approve was not found",
    );
    if (lookup.kind === "denied") return lookup.response;

    const existingFactor = lookup.factor;
    requireFactorFields(
      existingFactor,
      [
        "TenantID",
        "ScopeLevel",
        "IsProvisional",
        "IndustryID",
        "EF_UnitID",
        "FactorKey",
      ],
      "Emission factor setup data is missing fields required for approval authorization",
    );
    if (Number(existingFactor.IsProvisional) !== 1) {
      return deny(
        res,
        "Only provisional emission factors can be approved",
        "FactorID",
      );
    }

    approvalScope = String(existingFactor.ScopeLevel ?? "")
      .trim()
      .toUpperCase();
    approvalTenantID = normalizeOptionalId(existingFactor.TenantID);

    if (
      Object.prototype.hasOwnProperty.call(body, "ScopeLevel") &&
      normalizeOptionalString(body.ScopeLevel) !== approvalScope
    ) {
      return deny(
        res,
        "Scope cannot be changed while approving an emission factor",
        "ScopeLevel",
      );
    }
    if (
      Object.prototype.hasOwnProperty.call(body, "TenantID") &&
      normalizeOptionalId(body.TenantID) !== approvalTenantID
    ) {
      return deny(
        res,
        "Tenant cannot be changed while approving an emission factor",
        "TenantID",
      );
    }
    if (
      normalizeOptionalId(existingFactor.IndustryID) !==
      normalizeOptionalId(body.IndustryID)
    ) {
      return deny(
        res,
        "Industry cannot be changed while approving an emission factor",
        "IndustryID",
      );
    }
    if (
      normalizeOptionalId(existingFactor.EF_UnitID) !==
      normalizeOptionalId(body.EF_UnitID)
    ) {
      return deny(
        res,
        "Unit cannot be changed while approving an emission factor",
        "EF_UnitID",
      );
    }

    const keyDenial = preserveExistingFactorKey(
      existingFactor,
      body,
      res,
      "FactorKey cannot be changed while approving an emission factor",
    );
    if (keyDenial) return keyDenial;
  } else {
    approvalScope = String(body.ScopeLevel ?? "").trim().toUpperCase();
    approvalTenantID = normalizeOptionalId(body.TenantID);
  }

  if (
    !canApproveEmissionFactor(
      role,
      approvalScope,
      approvalTenantID,
      Number(req.user?.CompanyId),
    )
  ) {
    if (isSharedScope(approvalScope)) {
      return deny(
        res,
        "Only Super Admin users can approve shared-scope emission factors",
        "ScopeLevel",
      );
    }
    if (approvalScope !== "TENANT") {
      return deny(
        res,
        "Only shared-scope or tenant emission factors can be approved",
        "ScopeLevel",
      );
    }
    if (
      approvalTenantID === null ||
      !Number.isSafeInteger(approvalTenantID) ||
      approvalTenantID <= 0
    ) {
      return deny(
        res,
        "A valid tenant is required to approve a tenant emission factor",
        "TenantID",
      );
    }
    return deny(
      res,
      "You may only approve emission factors assigned to your tenant",
      "TenantID",
    );
  }
  return undefined;
};

// Super Admin may edit any permitted factor, but approved factors use VERSION.
const authorizeSuperAdminSave = async (
  req: Request,
  res: Response,
  body: SaveBody,
): Promise<PermissionResult> => {
  if (!hasFactorID(body)) return undefined;

  const factorID = parsePositiveSafeInteger(body.FactorID);
  if (factorID === null) {
    return deny(
      res,
      "A valid FactorID is required to edit an emission factor",
      "FactorID",
    );
  }
  const lookup = await findFactorOrDeny(
    factorID,
    res,
    "The emission factor to edit was not found",
  );
  if (lookup.kind === "denied") return lookup.response;

  const existingFactor = lookup.factor;
  requireFactorFields(
    existingFactor,
    [
      "ScopeLevel",
      "IndustryID",
      "EF_UnitID",
      "IsProvisional",
      "IsUnresolved",
      "FactorKey",
    ],
    "Emission factor setup data is missing fields required for edit authorization",
  );

  const isUnresolved =
    existingFactor.IsUnresolved === true ||
    Number(existingFactor.IsUnresolved) === 1;
  if (Number(existingFactor.IsProvisional) !== 1 && !isUnresolved) {
    return deny(
      res,
      "Approved emission factors cannot be edited directly; create a new version",
      "FactorID",
    );
  }

  if (
    normalizeOptionalString(existingFactor.ScopeLevel) !==
    normalizeOptionalString(body.ScopeLevel)
  ) {
    return deny(
      res,
      "Scope cannot be changed when editing an emission factor; use Clone Variant",
      "ScopeLevel",
    );
  }
  if (
    normalizeOptionalId(existingFactor.IndustryID) !==
    normalizeOptionalId(body.IndustryID)
  ) {
    return deny(
      res,
      "Industry cannot be changed when editing an emission factor; use Clone Variant",
      "IndustryID",
    );
  }
  if (
    normalizeOptionalId(existingFactor.EF_UnitID) !==
    normalizeOptionalId(body.EF_UnitID)
  ) {
    return deny(
      res,
      "Unit cannot be changed when editing an emission factor; use Clone Variant",
      "EF_UnitID",
    );
  }

  return preserveExistingFactorKey(
    existingFactor,
    body,
    res,
    "FactorKey cannot be changed when editing an emission factor",
  );
};

// Company Admin and EF Implementation User create and edit within their tenant.
const authorizeTenantSave = async (
  req: Request,
  res: Response,
  role: string,
  body: SaveBody,
): Promise<PermissionResult> => {
  if (!isTenantEfRole(role)) {
    return deny(res, "Your role is not allowed to create emission factors");
  }

  const companyID = Number(req.user?.CompanyId);
  if (!Number.isFinite(companyID)) {
    return deny(
      res,
      "Your assigned tenant could not be verified",
      "TenantID",
    );
  }

  const isEdit = hasFactorID(body);
  if (String(body.ScopeLevel ?? "").trim().toUpperCase() !== "TENANT") {
    return deny(
      res,
      "Only tenant-scoped emission factors can be created by your role",
      "ScopeLevel",
    );
  }

  const tenantID = Number(body.TenantID);
  if (
    body.TenantID === undefined ||
    body.TenantID === null ||
    String(body.TenantID).trim() === "" ||
    !Number.isFinite(tenantID) ||
    companyID !== tenantID
  ) {
    return deny(
      res,
      "You may only create emission factors for your assigned tenant",
      "TenantID",
    );
  }

  if (!isEdit) {
    if (body.RetainFactorKey === true) {
      return deny(
        res,
        "SourceFactorID is required when retaining a FactorKey for a clone",
        "SourceFactorID",
      );
    }
    if (body.IsProvisional !== true) {
      return deny(
        res,
        "Tenant users can only create provisional emission factors",
        "IsProvisional",
      );
    }
    return undefined;
  }

  const factorID = parsePositiveSafeInteger(body.FactorID);
  if (factorID === null) {
    return deny(
      res,
      "A valid FactorID is required to edit an emission factor",
      "FactorID",
    );
  }
  const lookup = await findFactorOrDeny(
    factorID,
    res,
    "You may only edit emission factors assigned to your tenant",
  );
  if (lookup.kind === "denied") return lookup.response;

  const existingFactor = lookup.factor;
  requireFactorFields(
    existingFactor,
    [
      "TenantID",
      "ScopeLevel",
      "IndustryID",
      "EF_UnitID",
      "IsProvisional",
      "FactorKey",
    ],
    "Emission factor setup data is missing fields required for edit authorization",
  );

  const existingTenantID = Number(existingFactor.TenantID);
  const existingScope = String(existingFactor.ScopeLevel ?? "")
    .trim()
    .toUpperCase();
  if (existingScope !== String(body.ScopeLevel ?? "").trim().toUpperCase()) {
    return deny(
      res,
      "Scope cannot be changed when editing an emission factor; use Clone Variant",
      "ScopeLevel",
    );
  }
  if (
    existingFactor.TenantID === undefined ||
    existingFactor.TenantID === null ||
    !Number.isFinite(existingTenantID) ||
    existingTenantID !== companyID ||
    existingScope !== "TENANT" ||
    existingTenantID !== tenantID
  ) {
    return deny(
      res,
      "You may only edit tenant-scoped emission factors assigned to your tenant",
      "TenantID",
    );
  }
  if (
    normalizeOptionalId(existingFactor.IndustryID) !==
    normalizeOptionalId(body.IndustryID)
  ) {
    return deny(
      res,
      "Industry cannot be changed when editing an emission factor; use Clone Variant",
      "IndustryID",
    );
  }
  if (
    normalizeOptionalId(existingFactor.EF_UnitID) !==
    normalizeOptionalId(body.EF_UnitID)
  ) {
    return deny(
      res,
      "Unit cannot be changed when editing an emission factor; use Clone Variant",
      "EF_UnitID",
    );
  }
  if (Number(existingFactor.IsProvisional) !== 1) {
    return deny(
      res,
      "Approved emission factors cannot be edited directly; create a new version",
      "FactorID",
    );
  }
  if (body.IsProvisional !== true) {
    return deny(
      res,
      "Tenant users cannot approve emission factors",
      "IsProvisional",
    );
  }

  return preserveExistingFactorKey(
    existingFactor,
    body,
    res,
    "FactorKey cannot be changed when editing an emission factor",
  );
};

const authorizeEfSave = async (
  req: Request,
  res: Response,
): Promise<PermissionResult> => {
  const role = getUserRole(req);
  if (!role) return deny(res, "A verified user role is required");

  const body: SaveBody = req.body ?? {};

  // Source-based save is classified as a VERSION or a CLONE first.
  if (hasSourceFactorID(body)) {
    if (body.FactorID !== undefined && body.FactorID !== null) {
      return deny(
        res,
        "A version or clone must be saved without FactorID",
        "FactorID",
      );
    }
    return authorizeSourceBasedSave(req, res, role, body);
  }

  // Approval must be checked before regular create/edit permissions.
  if (isApprovalRequest(body)) {
    return authorizeApprovalSave(req, res, role, body);
  }
  if (role === "SUPER_ADMIN") {
    return authorizeSuperAdminSave(req, res, body);
  }
  return authorizeTenantSave(req, res, role, body);
};

export const requireEfMasterSave = asyncHandler(
  async (req: Request, res: Response, next: NextFunction) => {
    const denial = await authorizeEfSave(req, res);
    if (denial) return denial;
    return next();
  },
);
