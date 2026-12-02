import { Router } from "express";
import { deleteEmissionFactor, getEmissionFactorDashbaord, getEmissionFactorList, getEmissionFactorReferenceData, getEmissionFactorSetup, saveEmissionFactor } from "../../../controllers/modules/ef_factor/ef_factor.controller";
import { verifyJWT } from "../../../middlewares/jwt.middleware";
import { requireEfMasterView } from "../../../middlewares/ef-master/ef-master-setup-permissions.middleware";
import { requireEfMasterSave } from "../../../middlewares/ef-master/ef-master-save-permissions.middleware";
import { requireEfMasterWrite } from "../../../middlewares/ef-master/ef-master-deactivation.middleware";
import { requireEfMasterList } from "../../../middlewares/ef-master/ef-master-list-permissions.middleware";

const router = Router();

router.use(verifyJWT);

router.get("/reference", getEmissionFactorReferenceData);

router.get("/dashboard", getEmissionFactorDashbaord);

router.get("/list", requireEfMasterList, getEmissionFactorList);

router.get("/setup", requireEfMasterView, getEmissionFactorSetup);

router.post("/save", requireEfMasterSave, saveEmissionFactor);

router.delete("/delete/:id", requireEfMasterWrite, deleteEmissionFactor);

export default router;
