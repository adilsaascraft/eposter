
import express from "express";

import {
  createOral,
  getAllOrals,
  markOralDownloaded,
} from "../controllers/oralController.js";
import { uploadOral } from "../middlewares/oralUploadMiddleware.js";

const router = express.Router();

// POST /api/orals
router.post("/", uploadOral, createOral);
router.get("/", getAllOrals);

// POST /api/orals/:id/downloaded
router.post("/:id/downloaded", markOralDownloaded);

export default router;




