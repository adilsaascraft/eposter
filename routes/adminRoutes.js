import express from "express";
import { timingSafeEqual, createHash } from "node:crypto";

const router = express.Router();

const sha256 = (value) =>
  createHash("sha256").update(String(value)).digest();

// POST /api/admin/login
// Body: { key: string }  — compared against process.env.ADMIN_KEY
router.post("/login", (req, res) => {
  const expected = process.env.ADMIN_KEY;

  if (!expected) {
    return res.status(500).json({
      success: false,
      message: "ADMIN_KEY is not configured on the server.",
    });
  }

  const provided = typeof req.body?.key === "string" ? req.body.key : "";

  // Hash both sides so timingSafeEqual always compares equal-length buffers.
  const valid =
    provided.length > 0 &&
    timingSafeEqual(sha256(provided), sha256(expected));

  if (!valid) {
    return res.status(401).json({
      success: false,
      message: "Invalid admin key.",
    });
  }

  return res.status(200).json({
    success: true,
    message: "Admin verified.",
  });
});

export default router;
