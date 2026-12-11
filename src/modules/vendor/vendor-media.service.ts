import type { Prisma, StoredFileKind } from "@prisma/client";
import prisma from "../../shared/prisma/prisma.client.js";
import { HttpError } from "../../shared/errors/http-error.js";
import {
  requireCloudinaryConfig,
  explicitResource,
} from "../../shared/cloudinary/cloudinary.client.js";
import {
  isCloudinaryDeliveryUrlFor,
  isSignedPublicIdInFolder,
  vendorMediaFolder,
} from "../upload/upload-folders.js";
import { VENDOR_MEDIA_MAX_BYTES } from "../upload/upload-constants.js";

const MAX_MEDIA = 8;
type VendorMediaPurpose = "VENDOR_SPACE" | "VENDOR_SERVICE" | "VENDOR_PRODUCT";
type Db = Prisma.TransactionClient | typeof prisma;

export interface VendorMediaInput {
  imageUrls?: unknown;
  imagePublicIds?: unknown;
  vendorDraftId?: unknown;
}

export interface VerifiedVendorMedia {
  imageUrls: string[];
  imagePublicIds: string[];
  assets: Array<{ publicId: string; bytes: number; format: string | null }>;
}

const invalid = (message: string): never => {
  throw new HttpError(422, message, "VENDOR_MEDIA_PUBLIC_ID_INVALID");
};

const publicIdFromDeliveryUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com")
      return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const uploadIndex = parts.indexOf("upload");
    if (uploadIndex < 0 || parts.length < uploadIndex + 2) return null;
    let tail = parts.slice(uploadIndex + 1);
    if (tail[0] && /^v\d+$/.test(tail[0])) tail = tail.slice(1);
    const last = tail.at(-1);
    if (!last || !/\.(?:jpg|jpeg|png|webp)$/i.test(last)) return null;
    tail[tail.length - 1] = last.replace(/\.(?:jpg|jpeg|png|webp)$/i, "");
    return tail.join("/") || null;
  } catch {
    return null;
  }
};

export const vendorMediaService = {
  validate: async (
    purpose: VendorMediaPurpose,
    tenantId: string,
    vendorSpaceId: string,
    vendorServiceId: string | null,
    vendorProductId: string | null,
    userId: string,
    payload: VendorMediaInput,
    vendorDraftId: string | null = null,
  ): Promise<VerifiedVendorMedia | null> => {
    if (payload.imageUrls === undefined && payload.imagePublicIds === undefined)
      return null;
    const allowUrlOnly = purpose === "VENDOR_PRODUCT";
    if (
      !Array.isArray(payload.imageUrls) ||
      (!Array.isArray(payload.imagePublicIds) && !allowUrlOnly)
    ) {
      invalid("imageUrls and imagePublicIds must both be arrays.");
    }
    const urls = payload.imageUrls as unknown[];
    const publicIds = Array.isArray(payload.imagePublicIds)
      ? (payload.imagePublicIds as unknown[])
      : urls.map(publicIdFromDeliveryUrl);
    if (urls.length > MAX_MEDIA || publicIds.length > MAX_MEDIA) {
      throw new HttpError(
        422,
        `A maximum of ${MAX_MEDIA} images is allowed.`,
        "VENDOR_MEDIA_TOO_MANY",
      );
    }
    if (
      urls.length !== publicIds.length ||
      urls.some((url) => typeof url !== "string") ||
      publicIds.some((id) => typeof id !== "string")
    ) {
      invalid("Each image URL must have one matching public ID.");
    }
    if (
      new Set(urls).size !== urls.length ||
      new Set(publicIds).size !== publicIds.length
    ) {
      invalid("Duplicate image URLs or public IDs are not allowed.");
    }
    const { cloudName } = requireCloudinaryConfig();
    const folders =
      purpose === "VENDOR_SPACE" && vendorDraftId
        ? [
            vendorMediaFolder(tenantId, vendorSpaceId, purpose),
            vendorMediaFolder(
              tenantId,
              null,
              purpose,
              undefined,
              undefined,
              vendorDraftId,
            ),
          ]
        : purpose === "VENDOR_SERVICE" && vendorDraftId
          ? [
              vendorMediaFolder(
                tenantId,
                vendorSpaceId,
                purpose,
                vendorServiceId ?? undefined,
              ),
              vendorMediaFolder(
                tenantId,
                vendorSpaceId,
                purpose,
                undefined,
                undefined,
                vendorDraftId,
              ),
            ]
          : purpose === "VENDOR_PRODUCT" && vendorDraftId
            ? [
                vendorMediaFolder(
                  tenantId,
                  vendorSpaceId,
                  purpose,
                  vendorServiceId ?? undefined,
                  undefined,
                  vendorDraftId,
                ),
                vendorMediaFolder(
                  tenantId,
                  vendorSpaceId,
                  purpose,
                  vendorServiceId ?? undefined,
                  vendorProductId ?? undefined,
                ),
              ]
            : purpose === "VENDOR_PRODUCT" && vendorProductId
              ? [
                  vendorMediaFolder(
                    tenantId,
                    vendorSpaceId,
                    purpose,
                    vendorServiceId ?? undefined,
                    vendorProductId,
                  ),
                  vendorMediaFolder(
                    tenantId,
                    vendorSpaceId,
                    purpose,
                    vendorServiceId ?? undefined,
                  ),
                ]
              : [
                  vendorMediaFolder(
                    tenantId,
                    vendorSpaceId,
                    purpose,
                    vendorServiceId ?? undefined,
                    vendorProductId ?? undefined,
                  ),
                ];
    const assets: VerifiedVendorMedia["assets"] = [];
    for (let index = 0; index < publicIds.length; index += 1) {
      const publicId = publicIds[index] as string;
      const url = urls[index] as string;
      const legacyFolderMatch = folders.some((folder) =>
        isSignedPublicIdInFolder(
          publicId,
          folder.replace(/^(.*?)\/t\//, "$1/tenants/"),
        ),
      );
      if (
        !legacyFolderMatch &&
        !folders.some((folder) => isSignedPublicIdInFolder(publicId, folder))
      )
        invalid(
          "A vendor media public ID is outside the expected tenant and purpose folder.",
        );
      if (
        !isCloudinaryDeliveryUrlFor(url, {
          cloudName,
          resourceType: "image",
          publicId,
          extensions: ["jpg", "jpeg", "png", "webp"],
        })
      ) {
        throw new HttpError(
          422,
          "Only HTTPS Cloudinary image delivery URLs from this upload are accepted.",
          "VENDOR_MEDIA_INVALID_FORMAT",
        );
      }
      const file = await prisma.storedFile.findUnique({ where: { publicId } });
      const ownerMatches =
        !!file &&
        (file.vendorSpaceId === vendorSpaceId ||
          (purpose === "VENDOR_SPACE" &&
            !!vendorDraftId &&
            file.vendorSpaceId === null &&
            file.vendorDraftId === vendorDraftId)) &&
        (file.vendorServiceId === (vendorServiceId ?? null) ||
          (purpose === "VENDOR_SERVICE" &&
            !!vendorDraftId &&
            file.vendorServiceId === null &&
            file.vendorDraftId === vendorDraftId)) &&
        (file.productId === (vendorProductId ?? null) ||
          (purpose === "VENDOR_PRODUCT" && file.productId === null));
      const isExistingAttachment =
        !!file &&
        file.status === "ATTACHED" &&
        ownerMatches &&
        (purpose === "VENDOR_SPACE" ||
          (purpose === "VENDOR_SERVICE" &&
            file.vendorServiceId === vendorServiceId) ||
          (purpose === "VENDOR_PRODUCT" && file.productId === vendorProductId));
      const isFreshUpload =
        !!file &&
        ["SIGNED", "UPLOADED"].includes(file.status) &&
        file.uploadedByUserId === userId &&
        ((purpose !== "VENDOR_SPACE" && purpose !== "VENDOR_SERVICE") ||
          !vendorDraftId ||
          file.vendorDraftId === vendorDraftId);
      if (
        !file ||
        file.kind !== purpose ||
        file.tenantId !== tenantId ||
        !ownerMatches ||
        (legacyFolderMatch && !isExistingAttachment) ||
        (!isExistingAttachment && !isFreshUpload) ||
        file.resourceType !== "IMAGE"
      ) {
        throw new HttpError(
          422,
          "This upload was not signed for this vendor entity or is no longer available.",
          "VENDOR_MEDIA_PUBLIC_ID_REUSED",
        );
      }
      const measured = await explicitResource(file.publicId, "image", "upload");
      if (!measured.ok || !measured.secureUrl) {
        if (measured.ok === false && measured.notFound)
          invalid("The uploaded image could not be found in Cloudinary.");
        throw new HttpError(
          503,
          "The uploaded image could not be verified right now.",
          "VENDOR_MEDIA_PUBLIC_ID_INVALID",
        );
      }
      if (measured.secureUrl !== url)
        invalid("The image URL does not match the signed Cloudinary asset.");
      if (measured.bytes > VENDOR_MEDIA_MAX_BYTES) {
        throw new HttpError(
          422,
          "Vendor images must be 5 MB or smaller.",
          "VENDOR_MEDIA_TOO_LARGE",
        );
      }
      if (
        !["jpg", "jpeg", "png", "webp"].includes(
          (measured.format ?? "").toLowerCase(),
        )
      ) {
        throw new HttpError(
          422,
          "Vendor images must be JPG, PNG, or WebP.",
          "VENDOR_MEDIA_INVALID_FORMAT",
        );
      }
      assets.push({ publicId, bytes: measured.bytes, format: measured.format });
    }
    return {
      imageUrls: urls as string[],
      imagePublicIds: publicIds as string[],
      assets,
    };
  },

  attach: async (
    db: Db,
    purpose: VendorMediaPurpose,
    tenantId: string,
    owner: {
      vendorSpaceId: string;
      vendorServiceId?: string | null;
      productId?: string | null;
    },
    userId: string,
    media: VerifiedVendorMedia,
  ): Promise<void> => {
    for (const asset of media.assets) {
      const existing = await db.storedFile.findUnique({
        where: { publicId: asset.publicId },
        select: {
          status: true,
          vendorSpaceId: true,
          vendorServiceId: true,
          productId: true,
        },
      });
      if (
        existing?.status === "ATTACHED" &&
        existing.vendorSpaceId === owner.vendorSpaceId &&
        existing.vendorServiceId === (owner.vendorServiceId ?? null) &&
        existing.productId === (owner.productId ?? null)
      )
        continue;
      const { count } = await db.storedFile.updateMany({
        where: {
          publicId: asset.publicId,
          tenantId,
          kind: purpose as StoredFileKind,
          uploadedByUserId: userId,
          status: { in: ["SIGNED", "UPLOADED"] },
        },
        data: {
          status: "ATTACHED",
          attachedAt: new Date(),
          vendorSpaceId: owner.vendorSpaceId,
          vendorServiceId: owner.vendorServiceId ?? null,
          productId: owner.productId ?? null,
          vendorDraftId: null,
          bytes: asset.bytes,
          format: asset.format,
        },
      });
      if (count !== 1)
        throw new HttpError(
          409,
          "This image has already been saved or released.",
          "VENDOR_MEDIA_PUBLIC_ID_REUSED",
        );
    }
  },

  attachDraft: async (
    db: Db,
    tenantId: string,
    vendorDraftId: string,
    userId: string,
    owner: { vendorSpaceId: string },
    media: VerifiedVendorMedia,
  ): Promise<void> => {
    for (const asset of media.assets) {
      const { count } = await db.storedFile.updateMany({
        where: {
          publicId: asset.publicId,
          tenantId,
          kind: "VENDOR_SPACE",
          vendorDraftId,
          vendorSpaceId: null,
          uploadedByUserId: userId,
          status: { in: ["SIGNED", "UPLOADED"] },
        },
        data: {
          status: "ATTACHED",
          attachedAt: new Date(),
          vendorSpaceId: owner.vendorSpaceId,
          vendorDraftId: null,
          bytes: asset.bytes,
          format: asset.format,
        },
      });
      if (count !== 1)
        throw new HttpError(
          409,
          "This listing image has already been saved or released.",
          "VENDOR_MEDIA_PUBLIC_ID_REUSED",
        );
    }
  },

  attachServiceDraft: async (
    db: Db,
    tenantId: string,
    vendorSpaceId: string,
    vendorDraftId: string,
    userId: string,
    owner: { vendorServiceId: string },
    media: VerifiedVendorMedia,
  ): Promise<void> => {
    for (const asset of media.assets) {
      const { count } = await db.storedFile.updateMany({
        where: {
          publicId: asset.publicId,
          tenantId,
          kind: "VENDOR_SERVICE",
          vendorSpaceId,
          vendorServiceId: null,
          vendorDraftId,
          uploadedByUserId: userId,
          status: { in: ["SIGNED", "UPLOADED"] },
        },
        data: {
          status: "ATTACHED",
          attachedAt: new Date(),
          vendorServiceId: owner.vendorServiceId,
          vendorDraftId: null,
          bytes: asset.bytes,
          format: asset.format,
        },
      });
      if (count !== 1)
        throw new HttpError(
          409,
          "This service image has already been saved or released.",
          "VENDOR_MEDIA_PUBLIC_ID_REUSED",
        );
    }
  },

  attachProductDraft: async (
    db: Db,
    tenantId: string,
    vendorSpaceId: string,
    vendorServiceId: string,
    vendorDraftId: string,
    userId: string,
    owner: { productId: string },
    media: VerifiedVendorMedia,
  ): Promise<void> => {
    for (const asset of media.assets) {
      const { count } = await db.storedFile.updateMany({
        where: {
          publicId: asset.publicId,
          tenantId,
          kind: "VENDOR_PRODUCT",
          vendorSpaceId,
          vendorServiceId,
          productId: null,
          vendorDraftId,
          uploadedByUserId: userId,
          status: { in: ["SIGNED", "UPLOADED"] },
        },
        data: {
          status: "ATTACHED",
          attachedAt: new Date(),
          productId: owner.productId,
          vendorDraftId: null,
          bytes: asset.bytes,
          format: asset.format,
        },
      });
      if (count !== 1)
        throw new HttpError(
          409,
          "This product image has already been saved or released.",
          "VENDOR_MEDIA_PUBLIC_ID_REUSED",
        );
    }
  },

  releaseRemoved: async (
    db: Db,
    previousIds: string[],
    keptIds: string[],
    owner: {
      vendorSpaceId: string;
      vendorServiceId?: string | null;
      productId?: string | null;
    },
  ): Promise<void> => {
    const removed = previousIds.filter((id) => !keptIds.includes(id));
    if (!removed.length) return;
    await db.storedFile.updateMany({
      where: {
        publicId: { in: removed },
        status: "ATTACHED",
        vendorSpaceId: owner.vendorSpaceId,
        ...(owner.vendorServiceId
          ? { vendorServiceId: owner.vendorServiceId }
          : {}),
        ...(owner.productId ? { productId: owner.productId } : {}),
      },
      data: {
        status: "DELETE_REQUESTED",
        deleteRequestedAt: new Date(),
        nextDeleteAttemptAt: null,
      },
    });
  },
};
