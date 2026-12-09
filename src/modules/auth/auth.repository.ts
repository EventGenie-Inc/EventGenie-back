import prisma from '../../shared/prisma/prisma.client.js';
import { type RegisterDto } from './auth.types.js';

// How long an emailed sign-in code is valid. The email states it too
// (auth-email.util.ts), from this same constant.
export const OTP_TTL_MINUTES = 10;

export const authRepository = {

  // ─────────────────────────────────────────
  //  Find user by Firebase UID
  //  Used on every auth check
  // ─────────────────────────────────────────
  findUserByFirebaseUid: (firebaseUid: string) =>
    prisma.user.findUnique({
      where: { firebaseUid },
      include: { tenant: true },
    }),

  findUserByEmail: (email: string) =>
    prisma.user.findUnique({
      where: { email },
      include: { tenant: true },
    }),

  // Which of these addresses a tenant already has, archived tenants
  // included (Tenant.slug is unique across all of them).
  findTakenSlugs: async (slugs: string[]): Promise<Set<string>> => {
    const rows = await prisma.tenant.findMany({ where: { slug: { in: slugs } }, select: { slug: true } });
    return new Set(rows.map((row) => row.slug));
  },

  // ─────────────────────────────────────────
  //  Register — creates Tenant + User in one
  //  atomic transaction. If either fails,
  //  both are rolled back.
  // ─────────────────────────────────────────
  registerTenantAndAdmin: async (
    firebaseUid: string,
    email: string,
    data: RegisterDto,
    slug: string
  ) =>
    prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: data.tenantName,
          slug,
          email,
          subscriptionTier: 'SPARK',
          subscriptionStatus: 'ACTIVE',
          isArchived: false,
        },
      });

      const user = await tx.user.create({
        data: {
          firebaseUid,
          email,
          username: data.username,
          role: 'TENANT_ADMIN',
          tenantId: tenant.id,
          isActive: true,
          isArchived: false,
        },
      });

      // Ticket 14: the person signing up is the account's creator, and the
      // organisation's credit periods count from today (credit-period.util.ts).
      const withCreator = await tx.tenant.update({
        where: { id: tenant.id },
        data: { creatorUserId: user.id, creditPeriodAnchorAt: tenant.createdAt },
      });

      return { user, tenant: withCreator };
    }),

  // ─────────────────────────────────────────
  //  OTP management
  // ─────────────────────────────────────────

  // Invalidate any existing unused OTPs for
  // this user before creating a new one.
  // Prevents OTP accumulation in the table.
  invalidatePreviousOtps: (userId: string) =>
    prisma.otpRecord.updateMany({
      where: {
        userId,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: {
        expiresAt: new Date(), // expire immediately
      },
    }),

  createOtp: (userId: string, otp: string) =>
    prisma.otpRecord.create({
      data: {
        userId,
        otp,
        expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000),
      },
    }),

  findValidOtp: (userId: string, otp: string) =>
    prisma.otpRecord.findFirst({
      where: {
        userId,
        otp,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    }),

  markOtpAsUsed: (otpId: string) =>
    prisma.otpRecord.update({
      where: { id: otpId },
      data: { usedAt: new Date() },
    }),
};