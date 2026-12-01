
import path from "node:path";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

import {
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";

import Oral from "../models/oral.model.js";
import s3 from "../config/s3.js";
import sendOralEmail from "../utils/sendEmail.js";
import { sendEposterWhatsApp } from "../utils/aisensyWhatsApp.js";

// ZeptoMail template key
const ZEPTO_ORAL_TEMPLATE_KEY = "2518b.554b0da719bc314.k1.8a730110-df4b-11f1-807d-525400c92439.1a1d46a43a1";

// ========================================
// Helpers
// ========================================

const createValidationError = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

const getPublicS3Url = (bucketName, region, key) => {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  return `https://${bucketName}.s3.${region}.amazonaws.com/${encodedKey}`;
};

const updateNotificationStatus = async (
  oralId,
  notificationType,
  status,
  error = null
) => {
  const update = {
    [`${notificationType}.status`]: status,
    [`${notificationType}.error`]: error,
    [`${notificationType}.sentAt`]:
      status === "SENT" ? new Date() : null,
  };

  try {
    await Oral.updateOne(
      { _id: oralId },
      { $set: update }
    );
  } catch (updateError) {
    console.error(
      `Failed to update ${notificationType} status:`,
      updateError
    );
  }
};

// ========================================
// POST: Create Oral Presentation Submission
// ========================================

export const createOral = async (req, res, next) => {
  let uploadedS3Key = null;
  let databaseCreated = false;

  try {
    const bucketName = process.env.AWS_BUCKET_NAME;
    const region =
      process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;

    if (!bucketName || !region) {
      throw new Error("AWS S3 bucket configuration is missing.");
    }

    if (!ZEPTO_ORAL_TEMPLATE_KEY) {
      throw new Error("ZeptoMail Oral Presentation template key is not configured.");
    }

    // ========================================
    // 1. Validate Form Fields
    // ========================================

    const {
      presenterName,
      email,
      mobile,
      coAuthor,
      abstractNumber,
      posterType,
      posterTitle,
    } = req.body;

    const requiredFields = {
      presenterName,
      email,
      mobile,
      abstractNumber,
      posterType,
      posterTitle,
    };

    for (const [field, value] of Object.entries(requiredFields)) {
      if (typeof value !== "string" || !value.trim()) {
        throw createValidationError(`${field} is required.`);
      }
    }

    const normalizedEmail = email.trim().toLowerCase();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!emailRegex.test(normalizedEmail)) {
      throw createValidationError(
        "Please provide a valid email address."
      );
    }

    if (!req.file?.buffer) {
      throw createValidationError("Please upload your Oral Presentation file.");
    }

    // ========================================
    // 2. Prepare S3 Upload
    // ========================================

    const extension = path.extname(req.file.originalname).toLowerCase();

    const safePresenterName = presenterName
  .trim()
  .replace(/[^a-zA-Z0-9]+/g, "_")
  .replace(/^_+|_+$/g, "")
  .slice(0, 80);

const fileKey = `oral-presentations/${safePresenterName}_${randomUUID()}${extension}`;

    const originalName = path
      .basename(req.file.originalname)
      .replace(/[^\w.\- ]/g, "_")
      .slice(0, 200);

    // Public S3 URL
    const uploadPosterUrl = getPublicS3Url(
      bucketName,
      region,
      fileKey
    );

    // ========================================
    // 3. Upload Poster to S3
    // ========================================

    await s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: fileKey,
        Body: req.file.buffer,
        ContentType: req.file.mimetype,
        ContentLength: req.file.size,
        ServerSideEncryption: "AES256",
      })
    );

    uploadedS3Key = fileKey;

    // ========================================
    // 4. Create MongoDB Record
    // ========================================

    const oral = await Oral.create({
      presenterName: presenterName.trim(),
      email: normalizedEmail,
      mobile: mobile.trim(),
      coAuthor: typeof coAuthor === "string" ? coAuthor.trim() : "",
      abstractNumber: abstractNumber.trim(),
      posterType: posterType.trim(),
      posterTitle: posterTitle.trim(),

      uploadPoster: {
        key: fileKey,
        originalName,
        mimeType: req.file.mimetype,
        size: req.file.size,
      },

      isActive: true,
      isPublished: true,
    });

    databaseCreated = true;

    // ========================================
    // 5. Send Confirmation Email
    // Presenter + 5 CC Members
    // ========================================

    try {
      await sendOralEmail({
        to: oral.email,
        name: oral.presenterName,
        posterTitle: oral.posterTitle,
        uploadPosterUrl,
        templateKey: ZEPTO_ORAL_TEMPLATE_KEY,
      });

      await updateNotificationStatus(
        oral._id,
        "emailNotification",
        "SENT"
      );
    } catch (emailError) {
      console.error("Oral Presentation confirmation email failed:", emailError);

      await updateNotificationStatus(
        oral._id,
        "emailNotification",
        "FAILED",
        String(emailError.message || "Email delivery failed").slice(
          0,
          1000
        )
      );
    }

    // ========================================
    // 6. Send WhatsApp Confirmation
    // ========================================

    try {
      await sendEposterWhatsApp({
        phone: oral.mobile,
        name: oral.presenterName,
      });

      await updateNotificationStatus(
        oral._id,
        "whatsappNotification",
        "SENT"
      );
    } catch (whatsappError) {
      console.error(
        "Oral Presentation WhatsApp notification failed:",
        whatsappError
      );

      await updateNotificationStatus(
        oral._id,
        "whatsappNotification",
        "FAILED",
        String(
          whatsappError.message || "WhatsApp delivery failed"
        ).slice(0, 1000)
      );
    }

    // ========================================
    // 7. Return Successful Response
    // ========================================

    const savedOral = await Oral.findById(oral._id)
      .select(
        "presenterName email mobile coAuthor abstractNumber posterType posterTitle uploadPoster isPublished emailNotification whatsappNotification createdAt"
      )
      .lean();

    if (!savedOral) {
      throw new Error("Unable to retrieve submitted Oral Presentation.");
    }

    return res.status(201).json({
      success: true,
      message: "Your Oral Presentation has been submitted successfully.",

      data: {
        ...savedOral,

        uploadPoster: {
          ...savedOral.uploadPoster,
          url: uploadPosterUrl,
        },
      },
    });
  } catch (error) {
    // ========================================
    // 8. Rollback S3 Only If DB Creation Failed
    // ========================================

    if (uploadedS3Key && !databaseCreated) {
      try {
        await s3.send(
          new DeleteObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: uploadedS3Key,
          })
        );
      } catch (deleteError) {
        console.error(
          "Failed to rollback uploaded Oral Presentation from S3:",
          deleteError
        );
      }
    }

    next(error);
  }
};





// ========================================
// GET: Fetch All Oral Presentations
// ========================================

export const getAllOrals = async (req, res, next) => {
  try {
    const { search = "", isActive, isPublished } = req.query;

    // ========================================
    // 1. Build Query
    // ========================================

    const filter = {};

    if (isActive !== undefined) {
      filter.isActive = isActive === "true";
    }

    if (isPublished !== undefined) {
      filter.isPublished = isPublished === "true";
    }

    if (search.trim()) {
      const searchRegex = new RegExp(
        search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "i"
      );

      filter.$or = [
        { presenterName: searchRegex },
        { email: searchRegex },
        { mobile: searchRegex },
        { coAuthor: searchRegex },
        { abstractNumber: searchRegex },
        { posterType: searchRegex },
        { posterTitle: searchRegex },
      ];
    }

    // ========================================
    // 2. Fetch All Oral Presentations
    // ========================================

    const orals = await Oral.find(filter)
      .select(
        "presenterName email mobile coAuthor abstractNumber posterType posterTitle uploadPoster emailNotification whatsappNotification isActive isPublished isDownloaded downloadedAt createdAt updatedAt"
      )
      .sort({ createdAt: -1 })
      .lean();

    // ========================================
    // 3. Generate S3 File URLs
    // ========================================

    const bucketName = process.env.AWS_BUCKET_NAME;
    const region =
      process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;

    const data = orals.map((oral) => {
      const uploadPosterUrl =
        bucketName && region && oral.uploadPoster?.key
          ? getPublicS3Url(
              bucketName,
              region,
              oral.uploadPoster.key
            )
          : null;

      return {
        ...oral,
        uploadPoster: {
          ...oral.uploadPoster,
          url: uploadPosterUrl,
        },
      };
    });

    // ========================================
    // 4. Return Response
    // ========================================

    return res.status(200).json({
      success: true,
      message: "Oral Presentations fetched successfully.",
      total: data.length,
      data,
    });
  } catch (error) {
    next(error);
  }
};


// ========================================
// POST: Mark Oral Presentation As Downloaded
// Sets isDownloaded = true and stamps downloadedAt.
// Safe to call again on re-download (timestamp = last download).
// ========================================

export const markOralDownloaded = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Oral Presentation id.",
      });
    }

    const updated = await Oral.findByIdAndUpdate(
      id,
      { $set: { isDownloaded: true, downloadedAt: new Date() } },
      { new: true }
    )
      .select("isDownloaded downloadedAt")
      .lean();

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: "Oral Presentation not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Oral Presentation marked as downloaded.",
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};
