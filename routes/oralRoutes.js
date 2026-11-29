
import express from "express";

import { createOral, getAllOrals } from "../controllers/oralController.js";
import { uploadOral } from "../middlewares/oralUploadMiddleware.js";

const router = express.Router();

// POST /api/orals
router.post("/", uploadOral, createOral);
router.get("/", getAllOrals);

export default router;




