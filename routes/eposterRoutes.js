
import express from "express";

import {
  createEposter,
  getAllEposters,
  markEposterDownloaded,
} from "../controllers/eposterController.js";
import { uploadEposter } from "../middlewares/uploadMiddleware.js";

const router = express.Router();

// POST /api/eposters
router.post("/", uploadEposter, createEposter);
router.get("/", getAllEposters);

// POST /api/eposters/:id/downloaded
router.post("/:id/downloaded", markEposterDownloaded);

export default router;

