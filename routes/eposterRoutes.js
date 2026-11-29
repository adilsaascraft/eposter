
import express from "express";

import { createEposter, getAllEposters } from "../controllers/eposterController.js";
import { uploadEposter } from "../middlewares/uploadMiddleware.js";

const router = express.Router();

// POST /api/eposters
router.post("/", uploadEposter, createEposter);
router.get("/", getAllEposters);

export default router;

