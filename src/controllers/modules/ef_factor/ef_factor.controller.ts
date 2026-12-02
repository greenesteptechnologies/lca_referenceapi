import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import {
  errorResponse,
  getErrorMeta,
  successResponse,
} from "../../../utils/response";
import sql, { getPool } from "../../../config/db";

interface EmissionFactorSaveDecision {
  IsProvisional?: boolean | null;
  SaveDecision?: string | null;
  MaterialID?: number | null;
  ResolutionNote?: string | null;
}

const resolveIsProvisional = (
  isProvisional: unknown,
  saveDecision: unknown,
): boolean | null => {
  if (isProvisional !== undefined && isProvisional !== null) {
    return typeof isProvisional === "boolean" ? isProvisional : null;
  }

  if (typeof saveDecision !== "string") {
    return null;
  }

  switch (saveDecision.trim().toUpperCase()) {
    case "APPROVE":
      return false;
    case "PROVISIONAL":
      return true;
    default:
      return null;
  }
};

export const getEmissionFactorReferenceData = asyncHandler(
  async (_req: Request, res: Response) => {
    const pool = await getPool();
    const result = await pool
      .request()
      .execute("lca_common.gs_GetEmissionFactorReferenceData");

    const recordsets = Array.isArray(result.recordsets)
      ? result.recordsets
      : [];

    // console.log("Recordsets:", recordsets);

    const categoryTypes = recordsets[0] ?? [];
    const categories = recordsets[1] ?? [];
    const sources = recordsets[2] ?? [];
    const scopeLevels = recordsets[3] ?? [];
    const mixComponents = recordsets[4] ?? [];

    res.json(
      successResponse(
        {
          categoryTypes,
          categories,
          sources,
          scopeLevels,
          mixComponents,
          // recordsets,
        },
        "Emission factor reference data fetched",
      ),
    );
  },
);

export const getEmissionFactorDashbaord = asyncHandler(
  async (_req: Request, res: Response) => {
    const pool = await getPool();

    const result = await pool
      .request()
      .execute("lca_common.gs_GetEmissionFactorDashboard");

    const recordsets = Array.isArray(result.recordsets)
      ? result.recordsets
      : [];

    const [
      summaryCards = [],
      scopeDistribution = [],
      typeDistribution = [],
      topSources = [],
      recentlyModified = [],
    ] = recordsets;

    // console.log("Recordsets:", recordsets);

    res.json(
      successResponse(
        {
          summary: summaryCards[0] ?? {},
          scopeDistribution,
          typeDistribution,
          topSources,
          recentlyModified,
        },
        "Emission factor dashboard data fetched",
      ),
    );
  },
);

export const getEmissionFactorList = asyncHandler(
  async (req: Request, res: Response) => {
    const isSuperAdmin = req.user?.Role === "SUPER_ADMIN";
    const {
      searchText,
      efType,
      scopeLevel,
      isActive,
      sourceId,
      pageNo = 1,
      pageSize = 20,
    } = req.query;

    const pool = await getPool();

    const request = pool.request();
    if (searchText !== undefined) request.input("SearchText", searchText);
    if (efType !== undefined) request.input("EFType", efType);
    if (scopeLevel !== undefined) request.input("ScopeLevel", scopeLevel);
    if (isActive !== undefined && isActive !== "") {
      request.input("IsActive", Number(isActive));
    }
    if (sourceId !== undefined && sourceId !== "") {
      request.input("SourceID", Number(sourceId));
    }

    if (!isSuperAdmin) {
      request
        .input("PageNo", Number(pageNo))
        .input("PageSize", Number(pageSize))
        .input("TenantID", sql.BigInt, req.user?.CompanyId);
    }

    const result = await request.execute(
      "lca_common.gs_GetEmissionFactorList",
    );

    const rows = result.recordset ?? [];

    const totalRecords = rows.length > 0 ? rows[0].TotalRecords : 0;
    const responsePageNo = isSuperAdmin ? 1 : Number(pageNo);
    const responsePageSize = isSuperAdmin ? rows.length : Number(pageSize);
    const totalPages = isSuperAdmin
      ? Number(totalRecords > 0)
      : Math.ceil(totalRecords / responsePageSize);

    res.json(
      successResponse(
        {
          items: rows,
          pagination: {
            pageNo: responsePageNo,
            pageSize: responsePageSize,
            totalRecords,
            totalPages,
          },
        },
        "Emission factor list fetched",
      ),
    );
  },
);

export const getEmissionFactorSetup = asyncHandler(
  async (req: Request, res: Response) => {
    const { mode, id } = req.query;

    const pool = await getPool();

    const result = await pool
      .request()
      .input("Mode", mode)
      .input("FactorID", id ? Number(id) : null)
      .execute("lca_common.gs_GetEmissionFactorSetup");

    const recordsets = Array.isArray(result.recordsets)
      ? result.recordsets
      : [];

    const [factorDetails = [], mixDetails = [], uiMeta = []] = recordsets;

    res.json(
      successResponse(
        {
          factor: factorDetails[0] ?? null,

          mixDetails,

          uiMeta: uiMeta[0] ?? {},
        },
        "Emission factor setup fetched",
      ),
    );
  },
);

export const saveEmissionFactor = asyncHandler(
  async (req: Request, res: Response) => {
    const body = req.body ?? {};
    if (Object.prototype.hasOwnProperty.call(body, "IsEnabledForCalculator")) {
      return res
        .status(400)
        .json(
          errorResponse(
            "IsEnabledForCalculator is managed by the backend and cannot be set in a save request",
            null,
            "LIFECYCLE_FIELD_MANAGED",
            "IsEnabledForCalculator",
          ),
        );
    }

    const { IsProvisional, SaveDecision } =
      body as EmissionFactorSaveDecision;
    const hasIsProvisional =
      IsProvisional !== undefined && IsProvisional !== null;
    const hasSaveDecision = SaveDecision !== undefined && SaveDecision !== null;
    const isSaveDecisionValid =
      typeof SaveDecision === "string" &&
      ["APPROVE", "PROVISIONAL"].includes(SaveDecision.trim().toUpperCase());

    if (
      (hasIsProvisional && typeof IsProvisional !== "boolean") ||
      (hasSaveDecision && !isSaveDecisionValid)
    ) {
      return res
        .status(400)
        .json(
          errorResponse(
            "IsProvisional must be a boolean or SaveDecision must be APPROVE or PROVISIONAL",
            null,
            "INVALID_SAVE_DECISION",
            "IsProvisional",
          ),
        );
    }

    if (
      hasIsProvisional &&
      hasSaveDecision &&
      ((SaveDecision.trim().toUpperCase() === "APPROVE" &&
        IsProvisional !== false) ||
        (SaveDecision.trim().toUpperCase() === "PROVISIONAL" &&
          IsProvisional !== true))
    ) {
      return res
        .status(400)
        .json(
          errorResponse(
            "IsProvisional and SaveDecision must specify the same action",
            null,
            "INVALID_SAVE_DECISION",
            "SaveDecision",
          ),
        );
    }

    const isProvisional = resolveIsProvisional(IsProvisional, SaveDecision);

    const pool = await getPool();

    const { Mix = [] } = req.body;

    // ----------------------------
    // TVP
    // ----------------------------
    const tvp = new sql.Table("lca_common.tt_EmissionFactorMix");

    tvp.columns.add("ComponentName", sql.NVarChar(150));
    tvp.columns.add("Percentage", sql.Decimal(9, 4));
    tvp.columns.add("SortOrder", sql.Int);

    if (Array.isArray(Mix)) {
      Mix.forEach((m: any) => {
        tvp.rows.add(
          m.ComponentName ?? null,
          Number(m.Percentage ?? 0),
          m.SortOrder ?? 0,
        );
      });
    }

    const request = pool.request();

    // ----------------------------
    // PARAMS
    // ----------------------------
    request.input("FactorID", req.body.FactorID ?? null);

    request.input("CategoryID", req.body.CategoryID);
    request.input("FactorName", req.body.FactorName);

    request.input("EF_Type", req.body.EF_Type);

    request.input("EF_CO2", req.body.EF_CO2 ?? null);
    request.input("EF_CH4", req.body.EF_CH4 ?? null);
    request.input("EF_N2O", req.body.EF_N2O ?? null);
    request.input("EF_CO2e", req.body.EF_CO2e ?? null);

    request.input("EF_UnitID", req.body.EF_UnitID ?? null);
    request.input("CurrencyCode", req.body.CurrencyCode ?? null);

    request.input("ScopeLevel", req.body.ScopeLevel);

    request.input("RegionID", req.body.RegionID ?? null);
    request.input("CountryID", req.body.CountryID ?? null);
    request.input("StateID", req.body.StateID ?? null);
    request.input("CityID", req.body.CityID ?? null);
    request.input("TenantID", req.body.TenantID ?? null);

    request.input("SourceID", req.body.SourceID ?? null);
    request.input("ProcessID", req.body.ProcessID ?? null);
    request.input("IndustryID", req.body.IndustryID ?? null);
    request.input("ProductID", req.body.ProductID ?? null);
    request.input("MaterialID", req.body.MaterialID ?? null);

    request.input("IsCompositeFactor", req.body.IsCompositeFactor ?? false);

    request.input("Note", req.body.Note ?? null);

    request.input("EffectiveFrom", req.body.EffectiveFrom);
    request.input("EffectiveTo", req.body.EffectiveTo ?? null);

    request.input("IsActive", req.body.IsActive ?? true);
    request.input("FactorKey", sql.VarChar(300), req.body.FactorKey ?? null);
    request.input(
      "RetainFactorKey",
      sql.Bit,
      req.body.RetainFactorKey ?? false,
    );
    request.input("IsProvisional", sql.Bit, isProvisional);
    request.input(
      "ResolutionNote",
      sql.NVarChar(1000),
      req.body.ResolutionNote ?? null,
    );

    // TVP
    request.input("Mix", tvp);

    // ----------------------------
    // EXECUTE
    // ----------------------------
    const result = await request.execute("lca_common.gs_UpsertEmissionFactor");

    const recordsets = Array.isArray(result.recordsets)
      ? result.recordsets
      : [];

    const [saveResult = [], auditLogs = []] = recordsets;

    const response = saveResult[0] ?? {};

    if (response?.Success === 0) {
      const errorCode = response?.ErrorCode ?? response?.Errorcode ?? null;
      const errorMessage = response?.ErrorMessage;
      const messageErrorMeta = getErrorMeta(errorMessage);
      const errorMeta = getErrorMeta(errorCode) ?? messageErrorMeta;
      const apiErrorCode = messageErrorMeta ? errorMessage : errorCode;
      const friendlyMessage =
        errorMeta?.message || errorMessage || "Save failed";

      return res
        .status(400)
        .json(
          errorResponse(
            friendlyMessage,
            { result: response, auditLogs },
            apiErrorCode ?? undefined,
            errorMeta?.field ?? null,
          ),
        );
    }

    return res.json(
      successResponse(
        { result: response, auditLogs },
        "Emission factor saved successfully",
      ),
    );
  },
);

export const deleteEmissionFactor = asyncHandler(
  async (req: Request, res: Response) => {
    const factorID = Number(req.params.id);

    if (!factorID) {
      throw new Error("FactorID is required");
    }

    const pool = await getPool();

    const result = await pool
      .request()
      .input("FactorID", factorID)
      .execute("lca_common.gs_DeleteEmissionFactor");

    const recordsets = Array.isArray(result.recordsets)
      ? result.recordsets
      : [];

    const deleteResult = recordsets[0] ?? [];
    const auditLogs = recordsets[1] ?? [];

    res.json(
      successResponse(
        {
          result: deleteResult[0] ?? {},
          auditLogs,
        },
        "Emission factor deactivated successfully",
      ),
    );
  },
);

