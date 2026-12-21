import { type PlatformRole } from '@prisma/client';
import { resolveCreatorUserId } from '../subscription-tier-config/seat-tier-enforcement.util.js';

// ─────────────────────────────────────────
//  WHO MAY BUY CREDITS (Ticket 14, Round 7; Round 7c)
//
//  The organisation's tenant admins, and its creator whatever their role
//  now (resolveCreatorUserId). Nobody without an organisation (a super
//  admin). The one rule: the purchase routes refuse with it
//  (creditPurchaseService's assertBuyer) and GET /api/credits answers
//  `canBuyCredits` with it, so the two can never disagree.
// ─────────────────────────────────────────

export interface CreditBuyerCandidate {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

export const canBuyCredits = async (user: CreditBuyerCandidate): Promise<boolean> => {
  if (!user.tenantId) return false;
  if (user.role === 'TENANT_ADMIN') return true;
  return (await resolveCreatorUserId(user.tenantId)) === user.id;
};
