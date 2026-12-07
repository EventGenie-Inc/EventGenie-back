import { randomUUID } from 'crypto';
import { type EventStatus } from '@prisma/client';
import request from 'supertest';
import app from '../../src/app.js';
import { createTenant, createActor, headersFor, prisma, type Actor } from '../helpers/team.js';

// ─────────────────────────────────────────
//  Events calendar fixtures: organisations, events with exactly the days a
//  test describes, and the calendar request. Everything is removed by the
//  test files (deleteTenantsDeep, deleteCustomTierFixtures).
// ─────────────────────────────────────────

export interface DaySpec {
  date: string; // YYYY-MM-DD
  start?: string; // HH:mm, the wall clock as the organiser entered it
  end?: string;
  online?: boolean;
  venue?: string;
  archived?: boolean;
}

export const createOrganisation = async (tenantIds: string[], tier: 'SPARK' | 'CELEBRATE' | 'ELEVATE' = 'ELEVATE') => {
  const tenant = await createTenant(`Calendar ${randomUUID().slice(0, 8)}`);
  tenantIds.push(tenant.id);
  if (tier !== 'ELEVATE') await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: tier } });
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  return { tenantId: tenant.id, admin };
};

// A literal UTC clock (STEERING "Dates"): what the app stores for "22:30".
const at = (date: string, time?: string): Date | null => (time ? new Date(`${date}T${time}:00.000Z`) : null);

export const createCalendarEvent = async (
  tenantId: string,
  userId: string,
  days: DaySpec[],
  opts: { name?: string; status?: EventStatus; archived?: boolean } = {}
) => {
  const event = await prisma.event.create({
    data: {
      tenantId,
      createdByUserId: userId,
      name: opts.name ?? `Calendar Event ${randomUUID().slice(0, 8)}`,
      status: opts.status ?? 'PUBLISHED',
      isArchived: opts.archived ?? false,
      createdBy: userId,
      updatedBy: userId,
    },
  });
  for (const [i, day] of days.entries()) {
    await prisma.eventDay.create({
      data: {
        eventId: event.id,
        label: `Day ${i + 1}`,
        date: new Date(`${day.date}T00:00:00.000Z`),
        startTime: at(day.date, day.start),
        endTime: at(day.date, day.end),
        locationType: day.online ? 'ONLINE' : 'VENUE',
        location: day.online ? null : day.venue ?? 'Test Hall',
        address: day.online ? null : '1 Test Road, Cape Town',
        onlineUrl: day.online ? 'https://meet.example.com/x' : null,
        isArchived: day.archived ?? false,
        createdBy: userId,
        updatedBy: userId,
      },
    });
  }
  return event;
};

export const calendar = (actor: Actor, from: string | undefined, to: string | undefined) => {
  const query = new URLSearchParams();
  if (from !== undefined) query.set('from', from);
  if (to !== undefined) query.set('to', to);
  return request(app).get(`/api/events/calendar?${query.toString()}`).set(headersFor(actor));
};

export { prisma };
