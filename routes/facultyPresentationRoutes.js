
import express from "express";

import {
  createFacultyPresentation,
  getAllFacultyPresentations,
  markFacultyPresentationDownloaded,
} from "../controllers/facultyPresentation.controller.js";

import {
  uploadFacultyPresentation,
} from "../middlewares/facultyPresentationUploadMiddleware.js";

const router = express.Router();

// POST /api/faculty-presentations
router.post(
  "/",
  uploadFacultyPresentation,
  createFacultyPresentation
);

router.get("/", getAllFacultyPresentations);

// POST /api/faculty-presentations/:id/downloaded
router.post("/:id/downloaded", markFacultyPresentationDownloaded);

export default router;
