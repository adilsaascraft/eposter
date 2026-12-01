
import path from "node:path";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

import {
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";

import Eposter from "../models/eposter.model.js";
import s3 from "../config/s3.js";
import sendEposterEmail from "../utils/sendEmail.js";
import { sendEposterWhatsApp } from "../utils/aisensyWhatsApp.js";

// ZeptoMail template key
const ZEPTO_EPOSTER_TEMPLATE_KEY =
  "2518b.554b0da719bc314.k1.0dd1d000-ddb1-11f1-99e7-d2cf08f4ca8c.1a1c9e81900";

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
  eposterId,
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
    await Eposter.updateOne(
      { _id: eposterId },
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
// POST: Create EPoster Submission
// ========================================

export const createEposter = async (req, res, next) => {
  let uploadedS3Key = null;
  let databaseCreated = false;

  try {
    const bucketName = process.env.AWS_BUCKET_NAME;
    const region =
      process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;

    if (!bucketName || !region) {
      throw new Error("AWS S3 bucket configuration is missing.");
    }

    if (!ZEPTO_EPOSTER_TEMPLATE_KEY) {
      throw new Error("ZeptoMail EPoster template key is not configured.");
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
      throw createValidationError("Please upload your E-Poster.");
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

const fileKey = `eposters/${safePresenterName}_${randomUUID()}${extension}`;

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

    const eposter = await Eposter.create({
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
      await sendEposterEmail({
        to: eposter.email,
        name: eposter.presenterName,
        posterTitle: eposter.posterTitle,
        uploadPosterUrl,
        templateKey: ZEPTO_EPOSTER_TEMPLATE_KEY,
      });

      await updateNotificationStatus(
        eposter._id,
        "emailNotification",
        "SENT"
      );
    } catch (emailError) {
      console.error("EPoster confirmation email failed:", emailError);

      await updateNotificationStatus(
        eposter._id,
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
        phone: eposter.mobile,
        name: eposter.presenterName,
      });

      await updateNotificationStatus(
        eposter._id,
        "whatsappNotification",
        "SENT"
      );
    } catch (whatsappError) {
      console.error(
        "EPoster WhatsApp notification failed:",
        whatsappError
      );

      await updateNotificationStatus(
        eposter._id,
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

    const savedEposter = await Eposter.findById(eposter._id)
      .select(
        "presenterName email mobile coAuthor abstractNumber posterType posterTitle uploadPoster isPublished emailNotification whatsappNotification createdAt"
      )
      .lean();

    if (!savedEposter) {
      throw new Error("Unable to retrieve submitted E-Poster.");
    }

    return res.status(201).json({
      success: true,
      message: "Your E-Poster has been submitted successfully.",

      data: {
        ...savedEposter,

        uploadPoster: {
          ...savedEposter.uploadPoster,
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
          "Failed to rollback uploaded EPoster from S3:",
          deleteError
        );
      }
    }

    next(error);
  }
};






// ========================================
// GET: Fetch All EPoster Submissions
// ========================================

export const getAllEposters = async (req, res, next) => {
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
    // 2. Fetch All Submissions
    // ========================================

    const eposters = await Eposter.find(filter)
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

    const data = eposters.map((eposter) => {
      const uploadPosterUrl =
        bucketName && region && eposter.uploadPoster?.key
          ? getPublicS3Url(
              bucketName,
              region,
              eposter.uploadPoster.key
            )
          : null;

      return {
        ...eposter,
        uploadPoster: {
          ...eposter.uploadPoster,
          url: uploadPosterUrl,
        },
      };
    });

    // ========================================
    // 4. Return Response
    // ========================================

    return res.status(200).json({
      success: true,
      message: "E-Poster submissions fetched successfully.",
      total: data.length,
      data,
    });
  } catch (error) {
    next(error);
  }
};


// ========================================
// POST: Mark E-Poster As Downloaded
// Sets isDownloaded = true and stamps downloadedAt.
// Safe to call again on re-download (timestamp = last download).
// ========================================

export const markEposterDownloaded = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid E-Poster id.",
      });
    }

    const updated = await Eposter.findByIdAndUpdate(
      id,
      { $set: { isDownloaded: true, downloadedAt: new Date() } },
      { new: true }
    )
      .select("isDownloaded downloadedAt")
      .lean();

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: "E-Poster not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "E-Poster marked as downloaded.",
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};
