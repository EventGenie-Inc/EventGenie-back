import { userRepository } from './user.repository.js';

// The organiser's own address, as guests are given it (the invitations'
// Reply-To, a refund's contact): whoever created the event, while active and
// not archived, else the organisation's longest-serving active Tenant Admin.
export const organiserEmailOf = async (event: { tenantId: string; createdByUserId: string }): Promise<string | null> => {
  const creator = await userRepository.findById(event.createdByUserId);
  if (creator?.isActive && !creator.isArchived) return creator.email;
  return (await userRepository.findFirstActiveTenantAdmin(event.tenantId))?.email ?? null;
};
